import type { PlanDocument } from "./plan.js";
import {
  compileNamedTableQuery, UnsupportedQueryFeature, type NamedTableQuery, type QueryExpression,
} from "./named-table-query.js";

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

/** Render a flat named-table plan with the same field bindings used by native engines. */
export function planToSql(plan: PlanDocument | Uint8Array, { dialect = "ansi" }: PlanSqlOptions = {}): string {
  let query: NamedTableQuery;
  try {
    query = compileNamedTableQuery(plan);
  } catch (error) {
    if (error instanceof UnsupportedQueryFeature)
      throw new TypeError("Unsupported Substrait SQL feature: " + error.feature);
    throw error;
  }
  if (dialect !== "ansi" && dialect !== "spark") throw new TypeError("Unsupported Substrait SQL feature: SQL dialect");
  const quote = dialect === "ansi" ? '"' : "`";
  const identifier = (name: string) => quote + name.replaceAll(quote, quote + quote) + quote;

  function render(expr: QueryExpression): string {
    if (expr.kind === "field") return "src." + identifier(query.fields[expr.index].name);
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
      case "is_null": return "(" + render(args[0]) + " IS NULL)";
      case "is_not_null": return "(" + render(args[0]) + " IS NOT NULL)";
      case "not": return "(NOT " + render(args[0]) + ")";
      case "and": case "or":
        if (!args.length) return name === "and" ? "TRUE" : "FALSE";
        return "(" + args.map(render).join(name === "and" ? " AND " : " OR ") + ")";
      default: return "(" + render(args[0]) + " " + comparisons.get(name) + " " + render(args[1]) + ")";
    }
  }

  const select = query.projection.map(({ name, expression }) => render(expression) + " AS " + identifier(name));
  const order = query.orderBy.map(({ expression, direction }) => render(expression) + " " + directions[direction]);
  const { filters, fetch } = query;
  return "SELECT " + select.join(", ") + " FROM " + query.table.map(identifier).join(".") + " AS src" +
    (filters.length ? " WHERE " + filters.map(render).join(" AND ") : "") +
    (order.length ? " ORDER BY " + order.join(", ") : "") +
    (fetch ? " LIMIT " + fetch.count + (fetch.offset !== undefined ? " OFFSET " + fetch.offset : "") : "");
}
