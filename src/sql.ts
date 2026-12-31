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

type Call = Extract<QueryExpression, { kind: "call" }>;
type Render = (expr: QueryExpression) => string;

// A projected value ANDed or ORed with itself is unchanged, including NULL.
function operands({ name, args }: Call) {
  if ((name === "and" || name === "or") && args.length > 1 && args.every(arg => arg === args[0])) {
    return [args[0]];
  }
  return args;
}

// Binding preserves the identity of earlier projections. Visit each call once
// and put dependencies before their consumers, even across SELECT/WHERE/ORDER BY.
function projectionLevels(node: QuerySelect) {
  const calls = new Map<Call, { shared: boolean; level: number }>();
  function visit(expr: QueryExpression) {
    if (expr.kind !== "call") {
      return;
    }
    const known = calls.get(expr);
    if (known) {
      known.shared = true;
      return;
    }
    operands(expr).forEach(visit);
    calls.set(expr, { shared: false, level: 0 });
  }
  node.projection.forEach(visit);
  node.filters.forEach(visit);
  node.orderBy.forEach(key => visit(key.expression));

  // Only repeated calls need an alias. Independent calls can share a SELECT.
  let depth = 0;
  for (const [expr, info] of calls) {
    for (const arg of expr.args) {
      if (arg.kind === "call") {
        info.level = Math.max(info.level, calls.get(arg)!.level);
      }
    }
    if (info.shared) {
      info.level++;
      depth = Math.max(depth, info.level);
    }
  }
  return { calls, depth };
}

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

  function render(expr: QueryExpression, ref: (index: number) => string, child: Render): string {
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
    const { name } = expr;
    const args = operands(expr);
    switch (name) {
      case "is_null": return "(" + child(args[0]) + " IS NULL)";
      case "is_not_null": return "(" + child(args[0]) + " IS NOT NULL)";
      case "not": return "(NOT " + child(args[0]) + ")";
      case "and": case "or":
        if (!args.length) {
          return name === "and" ? "TRUE" : "FALSE";
        }
        if (args.length === 1) {
          return child(args[0]);
        }
        return "(" + args.map(child).join(name === "and" ? " AND " : " OR ") + ")";
      default: return "(" + child(args[0]) + " " + comparisons.get(name) + " " + child(args[1]) + ")";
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
    const { calls, depth } = projectionLevels(node);
    const { projection, filters, orderBy, fetch } = node;
    function layer(level: number, outputs?: Map<QueryExpression, string>): string {
      // Request only columns used by this layer. All input ordinals, including
      // equally named join keys, get fresh aliases before crossing a boundary.
      const inputs = new Map<QueryExpression, string>();
      function expression(expr: QueryExpression): string {
        const info = expr.kind === "call" ? calls.get(expr) : undefined;
        if (level && (expr.kind === "field" || (info?.shared && info.level <= level))) {
          let alias = inputs.get(expr);
          if (!alias) {
            alias = identifier("c" + inputs.size);
            inputs.set(expr, alias);
          }
          return "src." + alias;
        }
        return render(expr, ref, expression);
      }

      const columns = outputs
        ? "SELECT " + Array.from(outputs, ([expr, alias]) => expression(expr) + " AS " + alias).join(", ") + " FROM "
        : select(projection.map(expression));
      const where = !outputs && filters.length ? " WHERE " + filters.map(expression).join(" AND ") : "";
      const order = outputs ? [] : orderBy.map(key => expression(key.expression) + " " + directions[key.direction]);
      const input = level ? "(" + layer(level - 1, inputs) + ") AS src" : sql;
      return columns + input + where + (order.length ? " ORDER BY " + order.join(", ") : "");
    }
    return layer(depth) +
      (fetch ? " LIMIT " + fetch.count + (fetch.offset !== undefined ? " OFFSET " + fetch.offset : "") : "");
  }

  return block(query);
}
