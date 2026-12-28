import { expressionFromProto, type Expression } from "./expressions.js";
import type { PlanDocument } from "./plan.js";
import { relationCommon } from "./relation-output.js";
import type { RelationNode } from "./relations.js";
import { namedStructFromProto, type NamedStructNode, type SubstraitType } from "./types.js";
import { assertValidPlan } from "./validation.js";

export interface PlanSqlOptions {
  /** ANSI uses double-quoted identifiers. Spark uses backticks and backslash escapes. */
  dialect?: "ansi" | "spark";
}

const types = { bool: "BOOLEAN", i8: "TINYINT", i16: "SMALLINT", i32: "INTEGER", i64: "BIGINT", string: "VARCHAR" };
type Kind = keyof typeof types;
interface Column { sql: string; kind: Kind }
const directions = {
  "ascending-null-first": "ASC NULLS FIRST",
  "ascending-null-last": "ASC NULLS LAST",
  "descending-null-first": "DESC NULLS FIRST",
  "descending-null-last": "DESC NULLS LAST",
};
const comparisons = new Map([
  ["equal", "="], ["not_equal", "<>"], ["gt", ">"], ["gte", ">="], ["lt", "<"], ["lte", "<="],
]);

function unsupported(feature: string): never {
  throw new TypeError("Unsupported Substrait SQL feature: " + feature);
}

function kindOf(type: SubstraitType): Kind {
  if ("typeVariationReference" in type && type.typeVariationReference) unsupported("type variation");
  if (!Object.hasOwn(types, type.kind)) unsupported("type " + type.kind);
  return type.kind as Kind;
}

function bound(expression: Expression): string {
  if (expression.kind !== "literal" ||
      (expression.literalType !== "i32" && expression.literalType !== "i64") ||
      expression.typeVariationReference || expression.value < 0 ||
      !Number.isSafeInteger(Number(expression.value))) {
    unsupported("fetch requires nonnegative, safe i32 or i64 literals");
  }
  return String(expression.value);
}

function functions(plan: PlanDocument) {
  const urns = new Map<number, string>();
  for (const { extensionUrnAnchor: anchor, urn } of plan.extensionUrns ?? []) {
    if (urns.has(anchor)) unsupported("duplicate extension URN anchor");
    urns.set(anchor, urn);
  }
  const declarations = new Map<number, { urn: string; name: string; signature?: string }>();
  for (const { mappingType } of plan.extensions ?? []) {
    if (mappingType.case !== "extensionFunction") unsupported("non-function extension");
    const { functionAnchor, extensionUrnReference, name } = mappingType.value;
    const urn = urns.get(extensionUrnReference);
    if (!urn) unsupported("missing function URN for " + name);
    const split = name.indexOf(":");
    declarations.set(functionAnchor, {
      urn, name: split < 0 ? name : name.slice(0, split),
      signature: split < 0 ? undefined : name.slice(split + 1),
    });
  }
  return declarations;
}

function predicate(fn: { urn: string; name: string; signature?: string }, args: Column[]): Column {
  const { urn, name, signature } = fn;
  if (signature !== undefined) {
    const parts = signature.split("_");
    if (parts.length !== args.length || parts.some((part, i) => part !== "any" && part !== args[i].kind))
      unsupported("signature " + name + ":" + signature);
  }
  const [a, b] = args;
  if (urn === "extension:io.substrait:functions_comparison") {
    const op = comparisons.get(name);
    if (op && args.length === 2 && a.kind === b.kind)
      return { sql: "(" + a.sql + " " + op + " " + b.sql + ")", kind: "bool" };
    if ((name === "is_null" || name === "is_not_null") && args.length === 1)
      return { sql: "(" + a.sql + (name === "is_null" ? " IS NULL)" : " IS NOT NULL)"), kind: "bool" };
  }
  if (urn === "extension:io.substrait:functions_boolean" && args.every(arg => arg.kind === "bool")) {
    if (name === "not" && args.length === 1) return { sql: "(NOT " + a.sql + ")", kind: "bool" };
    if (name === "and" || name === "or") {
      const sql = args.length ? "(" + args.map(arg => arg.sql).join(name === "and" ? " AND " : " OR ") + ")"
        : name === "and" ? "TRUE" : "FALSE";
      return { sql, kind: "bool" };
    }
  }
  return unsupported("function or arguments for " + urn + " " + name);
}

/** Compile one flat, typed named-table plan. Validation precedes SQL generation. */
export function planToSql(plan: PlanDocument, { dialect = "ansi" }: PlanSqlOptions = {}): string {
  assertValidPlan(plan);
  if (dialect !== "ansi" && dialect !== "spark") unsupported("SQL dialect");
  const root = plan.relations[0];
  if (plan.relations.length !== 1 || root.kind !== "root") unsupported("expected one root");
  if (root.detachedExpressions?.length || root.detachedRels?.length || plan.parameterBindings?.length ||
      plan.namedLambdas?.length || plan.typeAliases?.length || plan.advancedExtensions)
    unsupported("detached trees, parameters or advanced extensions");
  const declared = functions(plan);
  const quote = dialect === "ansi" ? '"' : "`";
  function identifier(name: string): string {
    if (typeof name !== "string" || !name || name.includes("\0")) unsupported("invalid identifier");
    return quote + name.replaceAll(quote, quote + quote) + quote;
  }

  function render(expr: Expression, input: Column[]): Column {
    if (expr.kind === "field") return input[expr.index];
    if (expr.kind === "scalar-function") {
      if (kindOf(expr.outputType) !== "bool") unsupported("non-boolean function result");
      return predicate(declared.get(expr.functionReference)!, expr.arguments.map(arg => render(arg, input)));
    }
    if (expr.kind !== "literal") return unsupported("expression " + expr.kind);
    if (expr.literalType === "null") {
      const kind = kindOf(expr.type);
      return { kind, sql: "CAST(NULL AS " + types[kind] + ")" };
    }
    if (expr.typeVariationReference) unsupported("literal type variation");
    if (expr.literalType === "boolean") return { kind: "bool", sql: expr.value ? "TRUE" : "FALSE" };
    if (expr.literalType === "string") {
      if (expr.value.includes("\0")) unsupported("NUL in string literal");
      const text = dialect === "spark" ? expr.value.replaceAll("\\", "\\\\") : expr.value;
      return { kind: "string", sql: "'" + text.replaceAll("'", "''") + "'" };
    }
    if (expr.literalType !== "i8" && expr.literalType !== "i16" &&
        expr.literalType !== "i32" && expr.literalType !== "i64") unsupported("literal " + expr.literalType);
    const kind = expr.literalType;
    return { kind, sql: "CAST(" + expr.value + " AS " + types[kind] + ")" };
  }

  // Inline projections against the original scan. Keep ordering on the outer SELECT,
  // even when an emit mapping hides or reorders the sort keys.
  let from = "";
  const where: string[] = [];
  let order: string[] = [];
  let limit = "";

  function scan(tableNames: readonly string[], schema: NamedStructNode): Column[] {
    from = tableNames.map(identifier).join(".") + " AS src";
    const names = schema.fields.map(field => field.name.toLowerCase());
    if (new Set(names).size !== names.length) unsupported("ambiguous input fields");
    return schema.fields.map(({ name, type }) => ({ sql: "src." + identifier(name), kind: kindOf(type) }));
  }

  function visit(node: RelationNode): Column[] {
    const common = relationCommon(node);
    if (("advancedExtension" in node && node.advancedExtension) || common?.advancedExtension)
      unsupported("relation extension");
    let result: Column[];
    switch (node.kind) {
      case "read": {
        if (node.tableAdvancedExtension) unsupported("table extension");
        result = scan(node.tableNames, node.schema);
        break;
      }
      case "wire:read": {
        const read = node.value;
        if (read.readType.case !== "namedTable" || !read.baseSchema) unsupported("expected a named table");
        if (read.advancedExtension || read.readType.value.advancedExtension) unsupported("read extension");
        const fields = scan(read.readType.value.names, namedStructFromProto(read.baseSchema));
        for (const condition of [read.filter, read.bestEffortFilter]) {
          if (condition) where.push(render(expressionFromProto(condition), fields).sql);
        }
        result = read.projection ? read.projection.select!.structItems.map(({ field, child }) => {
          if (child) unsupported("nested read projection");
          return fields[field];
        }) : fields;
        break;
      }
      case "project": {
        const input = visit(node.input);
        result = [...input, ...node.expressions.map(expr => render(expr, input))];
        break;
      }
      case "filter":
        result = visit(node.input);
        if (limit) unsupported("filter after fetch");
        where.push(render(node.condition, result).sql);
        break;
      case "sort":
        result = visit(node.input);
        if (limit || order.length || !node.sorts.length) unsupported("sort placement");
        order = node.sorts.map(sort => {
          if ("kind" in sort || !Object.hasOwn(directions, sort.direction) ||
              sort.direction === "clustered" || sort.direction === "unspecified")
            return unsupported("sort direction");
          return render(sort.expression, result).sql + " " + directions[sort.direction];
        });
        break;
      case "fetch":
        result = visit(node.input);
        if (limit || !node.count) unsupported("expected one bounded fetch");
        limit = " LIMIT " + bound(node.count) + (node.offset ? " OFFSET " + bound(node.offset) : "");
        break;
      default:
        return unsupported("relation " + node.kind);
    }
    const emit = common?.emitKind;
    return emit?.case === "emit" ? emit.value.outputMapping.map(index => result[index]) : result;
  }
  const fields = visit(root.input);
  if (!fields.length) unsupported("empty root projection");
  const select = fields.map((field, i) => field.sql + " AS " + identifier(root.names[i]));
  return "SELECT " + select.join(", ") + " FROM " + from +
    (where.length ? " WHERE " + where.join(" AND ") : "") +
    (order.length ? " ORDER BY " + order.join(", ") : "") + limit;
}
