import type { PlanDocument } from "./plan.js";
import { UnsupportedQueryFeature, type QueryExpression } from "./named-table-query.js";
import { compileRelationalQuery, type QueryField, type RelationalQuery, type QuerySelect } from "./relational-query.js";

export interface PlanSqlOptions {
  /** ANSI uses double-quoted identifiers. Spark uses backticks and backslash escapes. */
  dialect?: "ansi" | "spark";
}

const types = { bool: "BOOLEAN", i8: "TINYINT", i16: "SMALLINT", i32: "INTEGER", i64: "BIGINT", string: "VARCHAR" };
const directions = {
  "ascending-null-first": "ASC NULLS FIRST",
  "ascending-null-last": "ASC NULLS LAST",
  "descending-null-first": "DESC NULLS FIRST",
  "descending-null-last": "DESC NULLS LAST",
};
const comparisons = new Map([
  ["equal", "="], ["not_equal", "<>"], ["gt", ">"], ["gte", ">="], ["lt", "<"], ["lte", "<="],
]);

/** Render a bound relational plan with the same field bindings used by native engines. */
export function planToSql(plan: PlanDocument | Uint8Array, { dialect = "ansi" }: PlanSqlOptions = {}): string {
  let query: QuerySelect;
  try {
    query = compileRelationalQuery(plan);
  } catch (error) {
    if (error instanceof UnsupportedQueryFeature)
      throw new TypeError("Unsupported Substrait SQL feature: " + error.feature);
    throw error;
  }
  if (dialect !== "ansi" && dialect !== "spark") throw new TypeError("Unsupported Substrait SQL feature: SQL dialect");
  const quote = dialect === "ansi" ? '"' : "`";
  const identifier = (name: string) => quote + name.replaceAll(quote, quote + quote) + quote;

  function render(expr: QueryExpression, ref: (index: number) => string): string {
    if (expr.kind === "field") return ref(expr.index);
    if (expr.kind === "literal") {
      if (expr.value === null) return "CAST(NULL AS " + types[expr.type] + ")";
      if (typeof expr.value === "boolean") return expr.value ? "TRUE" : "FALSE";
      if (typeof expr.value === "string") {
        const text = dialect === "spark" ? expr.value.replaceAll("\\", "\\\\") : expr.value;
        return "'" + text.replaceAll("'", "''") + "'";
      }
      return "CAST(" + expr.value + " AS " + types[expr.type] + ")";
    }
    const { name, args } = expr;
    switch (name) {
      case "is_null": return "(" + render(args[0], ref) + " IS NULL)";
      case "is_not_null": return "(" + render(args[0], ref) + " IS NOT NULL)";
      case "not": return "(NOT " + render(args[0], ref) + ")";
      case "and": case "or":
        if (!args.length) return name === "and" ? "TRUE" : "FALSE";
        return "(" + args.map(arg => render(arg, ref)).join(name === "and" ? " AND " : " OR ") + ")";
      default: return "(" + render(args[0], ref) + " " + comparisons.get(name) + " " + render(args[1], ref) + ")";
    }
  }

  const column = (source: string, field: QueryField) => source + "." + identifier(field.name);
  function from(node: RelationalQuery, alias: string): string {
    const table = node.kind === "scan" ? node.table.map(identifier).join(".") : "(" + block(node) + ")";
    return table + " AS " + alias;
  }

  // Bind a join directly in the consuming SELECT. Ordinals distinguish equally
  // named inputs and let the engine skip columns discarded by later operators.
  function source(node: RelationalQuery) {
    if (node.kind !== "join")
      return { sql: from(node, "src"), ref: (index: number) => column("src", node.fields[index]) };
    const left = node.left.fields.map(field => column("lhs", field));
    const right = node.right.fields.map(field => column("rhs", field));
    const condition = node.keys.map(key => left[key.left] + " = " + right[key.right]).join(" AND ");
    const sql = from(node.left, "lhs") + (node.joinType === "left" ? " LEFT JOIN " : " INNER JOIN ") +
      from(node.right, "rhs") + " ON " + condition;
    return { sql, ref: (index: number) => index < left.length ? left[index] : right[index - left.length] };
  }

  function block(node: Exclude<RelationalQuery, { kind: "scan" }>): string {
    const select = (columns: string[]) => "SELECT " + columns.map((text, index) =>
      text + " AS " + identifier(node.fields[index].name)).join(", ") + " FROM ";
    if (node.kind === "join") {
      const { sql, ref } = source(node);
      return select(node.fields.map((_, i) => ref(i))) + sql;
    }
    const { sql, ref } = source(node.input);
    if (node.kind === "aggregate") {
      const groups = node.groupBy.map(ref);
      const measures = node.measures.map(({ name, index }) => {
        const call = name.toUpperCase() + "(" + (index === undefined ? "*" : ref(index)) + ")";
        return name === "sum" ? "CAST(" + call + " AS BIGINT)" : call;
      });
      return select([...groups, ...measures]) + sql + (groups.length ? " GROUP BY " + groups.join(", ") : "");
    }
    const { filters, fetch } = node;
    const expression = (expr: QueryExpression) => render(expr, ref);
    const order = node.orderBy.map(({ expression: expr, direction }) => expression(expr) + " " + directions[direction]);
    return select(node.projection.map(expression)) + sql +
      (filters.length ? " WHERE " + filters.map(expression).join(" AND ") : "") +
      (order.length ? " ORDER BY " + order.join(", ") : "") +
      (fetch ? " LIMIT " + fetch.count + (fetch.offset !== undefined ? " OFFSET " + fetch.offset : "") : "");
  }

  return block(query);
}
