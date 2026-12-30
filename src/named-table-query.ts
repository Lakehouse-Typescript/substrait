import { expressionFromProto, type Expression } from "./expressions.js";
import { decodePlan, type PlanDocument } from "./plan.js";
import { relationCommon } from "./relation-output.js";
import type { QuerySelect, RelationalQuery } from "./relational-query.js";
import type { RelationNode } from "./relations.js";
import { namedStructFromProto, type NamedStructNode, type SubstraitType } from "./types.js";
import { assertValidPlan } from "./validation.js";

export type QueryType = "bool" | "i8" | "i16" | "i32" | "i64" | "string";
export type QueryFunction = "equal" | "not_equal" | "gt" | "gte" | "lt" | "lte" | "is_null" | "is_not_null" | "and" | "or" | "not";
export type QueryExpression =
  | { readonly kind: "field"; readonly type: QueryType; readonly index: number }
  | { readonly kind: "literal"; readonly type: QueryType; readonly value: boolean | string | number | bigint | null }
  | { readonly kind: "call"; readonly type: "bool"; readonly name: QueryFunction; readonly args: readonly QueryExpression[] };
export interface NamedTableQuery {
  readonly table: readonly string[];
  readonly fields: readonly { readonly name: string; readonly type: QueryType; readonly nullable: boolean }[];
  readonly filters: readonly QueryExpression[];
  readonly projection: readonly { readonly name: string; readonly expression: QueryExpression }[];
  readonly orderBy: readonly {
    readonly expression: QueryExpression;
    readonly direction: "ascending-null-first" | "ascending-null-last" | "descending-null-first" | "descending-null-last";
  }[];
  readonly fetch?: { readonly count: number; readonly offset?: number };
}

const types = new Set<string>(["bool", "i8", "i16", "i32", "i64", "string"]);
const directions = new Set<string>([
  "ascending-null-first", "ascending-null-last", "descending-null-first", "descending-null-last",
]);

/** @internal Preserve the SQL renderer's public errors for unsupported features. */
export class UnsupportedQueryFeature extends TypeError {
  constructor(readonly feature: string) {
    super("Unsupported Substrait named table feature: " + feature);
  }
}

export function unsupported(feature: string): never {
  throw new UnsupportedQueryFeature(feature);
}

export function kindOf(type: SubstraitType): QueryType {
  if ("typeVariationReference" in type && type.typeVariationReference) unsupported("type variation");
  if (!types.has(type.kind)) unsupported("type " + type.kind);
  return type.kind as QueryType;
}

function bound(expression: Expression): number {
  if (expression.kind !== "literal" ||
      (expression.literalType !== "i32" && expression.literalType !== "i64") ||
      expression.typeVariationReference || expression.value < 0 ||
      !Number.isSafeInteger(Number(expression.value))) {
    unsupported("fetch requires nonnegative, safe i32 or i64 literals");
  }
  return Number(expression.value);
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

function predicate(fn: { urn: string; name: string; signature?: string }, args: QueryExpression[]): QueryExpression {
  const { urn, name, signature } = fn;
  if (signature !== undefined) {
    const parts = signature.split("_");
    if (parts.length !== args.length || parts.some((part, i) => part !== "any" && part !== args[i].type))
      unsupported("signature " + name + ":" + signature);
  }

  if (urn === "extension:io.substrait:functions_comparison") {
    if (args.length === 2 && args[0].type === args[1].type &&
        (name === "equal" || name === "not_equal" || name === "lt" || name === "lte" || name === "gt" || name === "gte"))
      return { kind: "call", type: "bool", name, args };
    if ((name === "is_null" || name === "is_not_null") && args.length === 1)
      return { kind: "call", type: "bool", name, args };
  }
  if (urn === "extension:io.substrait:functions_boolean" && args.every(arg => arg.type === "bool") &&
      ((name === "not" && args.length === 1) || name === "and" || name === "or"))
    return { kind: "call", type: "bool", name, args };
  return unsupported("function or arguments for " + urn + " " + name);
}

function identifier(name: string): string {
  if (typeof name !== "string" || !name || name.includes("\0")) unsupported("invalid identifier");
  return name;
}

/**
 * Bind a validated flat query to the original named table. Every field index
 * refers to fields on that table, including keys hidden by a later projection.
 * Engines can translate the result directly, without parsing rendered SQL.
 */
export function compileNamedTableQuery(source: PlanDocument | Uint8Array): NamedTableQuery {
  const context = prepareQuery(source);
  const { input, filters, projection, orderBy, fetch, fields } = bindSelect(context, context.root.input, context.root.names);
  if (input.kind !== "scan") return unsupported("expected one named table");
  return {
    table: input.table, fields: input.fields, filters, orderBy,
    projection: projection.map((expression, i) => ({ name: fields[i].name, expression })),
    ...(fetch && { fetch }),
  };
}

/** Decode and validate once for all blocks, including both sides of each join. */
export function prepareQuery(source: PlanDocument | Uint8Array) {
  const plan = source instanceof Uint8Array ? decodePlan(source) : source;
  assertValidPlan(plan);
  const root = plan.relations[0];
  if (plan.relations.length !== 1 || root.kind !== "root") unsupported("expected one root");
  if (root.detachedExpressions?.length || root.detachedRels?.length || plan.parameterBindings?.length ||
      plan.namedLambdas?.length || plan.typeAliases?.length || plan.advancedExtensions)
    unsupported("detached trees, parameters or advanced extensions");
  const declared = functions(plan);

  function bind(expr: Expression, input: QueryExpression[]): QueryExpression {
    if (expr.kind === "field") return input[expr.index];
    if (expr.kind === "scalar-function") {
      if (kindOf(expr.outputType) !== "bool") unsupported("non-boolean function result");
      return predicate(declared.get(expr.functionReference)!, expr.arguments.map(arg => bind(arg, input)));
    }
    if (expr.kind !== "literal") return unsupported("expression " + expr.kind);
    if (expr.literalType === "null") return { kind: "literal", type: kindOf(expr.type), value: null };
    if (expr.typeVariationReference) unsupported("literal type variation");
    if (expr.literalType === "string" && expr.value.includes("\0")) unsupported("NUL in string literal");
    switch (expr.literalType) {
      case "boolean": return { kind: "literal", type: "bool", value: expr.value };
      case "string": case "i8": case "i16": case "i32": case "i64":
        return { kind: "literal", type: expr.literalType, value: expr.value };
      default: return unsupported("literal " + expr.literalType);
    }
  }

  return { root, declared, bind };
}

export type QueryContext = ReturnType<typeof prepareQuery>;

/** Bind a chain of unary operators to one input. Join and aggregation start new ordinal scopes. */
export function bindSelect(
  { bind }: QueryContext, relation: RelationNode, aliases?: readonly string[],
  resolve?: (node: RelationNode) => RelationalQuery,
): QuerySelect {
  let source!: RelationalQuery;
  const filters: QueryExpression[] = [];
  let orderBy: NamedTableQuery["orderBy"] = [];
  let fetch: NamedTableQuery["fetch"];

  function scan(tableNames: readonly string[], schema: NamedStructNode): QueryExpression[] {
    const table = tableNames.map(identifier);
    const names = schema.fields.map(field => identifier(field.name).toLowerCase());
    if (new Set(names).size !== names.length) unsupported("ambiguous input fields");
    const fields = schema.fields.map(({ name, type }) => ({
      name, type: kindOf(type), nullable: !("nullability" in type) || type.nullability !== "required",
    }));
    source = { kind: "scan", table, fields };
    return fields.map(({ type }, index) => ({ kind: "field", type, index }));
  }

  function visit(node: RelationNode): QueryExpression[] {
    const common = relationCommon(node);
    if (("advancedExtension" in node && node.advancedExtension) || common?.advancedExtension)
      unsupported("relation extension");
    let result: QueryExpression[];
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
          if (condition) filters.push(bind(expressionFromProto(condition), fields));
        }
        result = read.projection ? read.projection.select!.structItems.map(({ field, child }) => {
          if (child) unsupported("nested read projection");
          return fields[field];
        }) : fields;
        break;
      }
      case "project": {
        const input = visit(node.input);
        result = [...input, ...node.expressions.map(expr => bind(expr, input))];
        break;
      }
      case "filter":
        result = visit(node.input);
        if (fetch) unsupported("filter after fetch");
        filters.push(bind(node.condition, result));
        break;
      case "sort":
        result = visit(node.input);
        if (fetch || orderBy.length || !node.sorts.length) unsupported("sort placement");
        orderBy = node.sorts.map(sort => {
          if ("kind" in sort || !directions.has(sort.direction) ||
              sort.direction === "clustered" || sort.direction === "unspecified")
            return unsupported("sort direction");
          return { expression: bind(sort.expression, result), direction: sort.direction };
        });
        break;
      case "fetch":
        result = visit(node.input);
        if (fetch || !node.count) unsupported("expected one bounded fetch");
        fetch = { count: bound(node.count), ...(node.offset && { offset: bound(node.offset) }) };
        break;
      default:
        if (!resolve) return unsupported("relation " + node.kind);
        source = resolve(node);
        result = source.fields.map(({ type }, index) => ({ kind: "field", type, index }));
    }
    const emit = common?.emitKind;
    return emit?.case === "emit" ? emit.value.outputMapping.map(index => result[index]) : result;
  }
  // Output expressions can reference the same earlier projection many times.
  // A shared boolean subexpression needs one nullability check per block.
  const nulls = new Map<QueryExpression, boolean>();
  function nullable(expr: QueryExpression): boolean {
    if (expr.kind === "field") return source.fields[expr.index].nullable;
    if (expr.kind === "literal") return expr.value === null;
    if (expr.name === "is_null" || expr.name === "is_not_null") return false;
    const known = nulls.get(expr);
    if (known !== undefined) return known;
    const value = expr.args.some(nullable);
    nulls.set(expr, value);
    return value;
  }

  const projection = visit(relation);
  if (!projection.length) unsupported(aliases ? "empty root projection" : "empty input projection");
  const names = new Set<string>();
  const fields = projection.map((expression, i) => {
    const name = aliases ? identifier(aliases[i]) : "c" + i;
    if (names.has(name)) unsupported("duplicate output name " + name);
    names.add(name);
    return { name, type: expression.type, nullable: nullable(expression) };
  });
  return { kind: "select", input: source, fields, filters, projection, orderBy, ...(fetch && { fetch }) };
}
