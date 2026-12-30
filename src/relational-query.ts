import { expressionFromProto, type Expression } from "./expressions.js";
import {
  bindSelect, kindOf, prepareQuery, unsupported,
  type NamedTableQuery, type QueryContext, type QueryExpression, type QueryType,
} from "./named-table-query.js";
import type { PlanDocument } from "./plan.js";
import { AggregateFunction_AggregationInvocation as Invocation, AggregationPhase } from "./proto/index.js";
import type { AggregateMeasureNode, AggregateRelation, JoinRelation, RelationNode } from "./relations.js";
import { typeFromProto } from "./types.js";

/** Names are unique within the relation. Input positions refer to this ordered list. */
export interface QueryField {
  readonly name: string;
  readonly type: QueryType;
  readonly nullable: boolean;
}

export interface QueryScan {
  readonly kind: "scan";
  readonly table: readonly string[];
  readonly fields: readonly QueryField[];
}

/** Apply filters, order and page limits to the input, then evaluate the projection. */
export interface QuerySelect {
  readonly kind: "select";
  readonly input: RelationalQuery;
  readonly fields: readonly QueryField[];
  readonly filters: readonly QueryExpression[];
  readonly projection: readonly QueryExpression[];
  readonly orderBy: NamedTableQuery["orderBy"];
  readonly fetch?: NamedTableQuery["fetch"];
}

/** Equality keys index their respective inputs. Results contain all left fields followed by all right fields. */
export interface QueryJoin {
  readonly kind: "join";
  readonly left: RelationalQuery;
  readonly right: RelationalQuery;
  readonly joinType: "inner" | "left";
  readonly keys: readonly { readonly left: number; readonly right: number }[];
  readonly fields: readonly QueryField[];
}

export type QueryMeasure =
  | { readonly name: "count"; readonly index?: number }
  | { readonly name: "sum" | "min" | "max"; readonly index: number };

/** Grouping columns appear first, followed by measures. An empty groupBy gives one global group. */
export interface QueryAggregate {
  readonly kind: "aggregate";
  readonly input: RelationalQuery;
  readonly groupBy: readonly number[];
  readonly measures: readonly QueryMeasure[];
  readonly fields: readonly QueryField[];
}

/** A bound query tree. The root select carries the public result names. */
export type RelationalQuery = QueryScan | QuerySelect | QueryJoin | QueryAggregate;

function column(expr: Expression): number {
  if (expr.kind !== "field") return unsupported("expected a direct aggregate field");
  return expr.index;
}

function measure(
  context: QueryContext, node: AggregateMeasureNode, input: RelationalQuery,
): { measure: QueryMeasure; type: QueryType } {
  const fn = node.function;
  if (node.filter || fn.sorts.length || fn.options.length || fn.phase !== AggregationPhase.INITIAL_TO_RESULT ||
      (fn.invocation !== Invocation.ALL && fn.invocation !== Invocation.UNSPECIFIED))
    unsupported("aggregate mode, options, ordering or filter");
  const declaration = context.declared.get(fn.functionReference);
  if (!declaration) return unsupported("undeclared aggregate function");
  const { name, signature, urn } = declaration;
  const family = name === "count" ? "aggregate_generic" : "arithmetic";
  if (urn !== "extension:io.substrait:functions_" + family ||
      (name !== "sum" && name !== "count" && name !== "min" && name !== "max"))
    unsupported("aggregate function " + name);
  const args = fn.arguments;
  if (args.length > 1 || (args.length === 0 && name !== "count")) unsupported("aggregate arity");
  if (!fn.outputType) return unsupported("missing aggregate result type");
  const type = kindOf(typeFromProto(fn.outputType));
  if (!args.length) {
    if (signature || type !== "i64") unsupported("count(*) signature or result type");
    return { measure: { name: "count" }, type };
  }
  const arg = args[0].argType;
  if (arg.case !== "value") return unsupported("aggregate argument");
  const index = column(expressionFromProto(arg.value));
  const source = input.fields[index].type;
  if (signature !== undefined && signature !== "any" && signature !== source)
    unsupported("aggregate signature " + name + ":" + signature);
  if (name !== "count" && (source === "bool" || source === "string"))
    unsupported("expected a signed integer for " + name);
  if (type !== (name === "min" || name === "max" ? source : "i64"))
    unsupported("aggregate result type for " + name);
  return { measure: { name, index }, type };
}

function group(context: QueryContext, node: AggregateRelation, input: RelationalQuery): QueryAggregate {
  if (node.groupings.length > 1) unsupported("multiple grouping sets");
  // The direct output is in grouping expression order. Set references describe membership.
  const groupBy = node.groupingExpressions.map(column);
  if (new Set(groupBy).size !== groupBy.length || (node.groupings[0]?.length ?? 0) !== groupBy.length)
    unsupported("duplicate grouping key");
  const bound = node.measures.map(item => measure(context, item, input));
  const fields = groupBy.map((index, i) => ({ ...input.fields[index], name: "c" + i }));
  for (const { measure, type } of bound)
    fields.push({ name: "c" + fields.length, type, nullable: measure.name !== "count" });
  return { kind: "aggregate", input, groupBy, measures: bound.map(item => item.measure), fields };
}

function link(context: QueryContext, node: JoinRelation, left: RelationalQuery, right: RelationalQuery): QueryJoin {
  const joinType = node.joinType ?? "inner";
  if (joinType !== "inner" && joinType !== "left") unsupported("join type " + joinType);
  if (node.postJoinFilter) unsupported("post-join filter");
  const width = left.fields.length;
  const fields = [...left.fields, ...right.fields].map(({ type, nullable }, i) => ({
    name: "c" + i, type, nullable: nullable || (i >= width && joinType === "left"),
  }));
  const keys: { left: number; right: number }[] = [];
  const leftKeys = new Map<number, number>();
  const rightKeys = new Set<number>();
  function collect(expr: QueryExpression): void {
    if (expr.kind === "call" && expr.name === "and" && expr.args.length) {
      expr.args.forEach(collect);
      return;
    }
    if (expr.kind !== "call" || expr.name !== "equal") unsupported("expected a conjunction of equality keys");
    const [a, b] = expr.args;
    if (a.kind !== "field" || b.kind !== "field") return unsupported("expected direct join keys");
    const l = Math.min(a.index, b.index), r = Math.max(a.index, b.index) - width;
    if (l >= width || r < 0) unsupported("expected one key from each join input");
    if (leftKeys.get(l) === r) return;
    if (leftKeys.has(l) || rightKeys.has(r)) unsupported("overlapping join keys");
    leftKeys.set(l, r);
    rightKeys.add(r);
    keys.push({ left: l, right: r });
  }
  collect(context.bind(node.condition, fields.map(({ type }, index) => ({ kind: "field", index, type }))));
  return { kind: "join", joinType, left, right, keys, fields };
}

/**
 * Compile a validated query including inner and left equijoins and grouped or global measures.
 * Each operator binds its input by ordinal, so aliases and repeated source names stay independent.
 */
export function compileRelationalQuery(source: PlanDocument | Uint8Array): QuerySelect {
  const context = prepareQuery(source);
  function child(node: RelationNode): RelationalQuery {
    const block = bindSelect(context, node, undefined, resolve);
    if (!block.filters.length && !block.orderBy.length && !block.fetch &&
        block.projection.length === block.input.fields.length &&
        block.projection.every((expr, i) => expr.kind === "field" && expr.index === i))
      return block.input;
    return block;
  }
  function resolve(node: RelationNode): RelationalQuery {
    if (node.kind === "aggregate") return group(context, node, child(node.input));
    if (node.kind === "join") return link(context, node, child(node.left), child(node.right));
    return unsupported("relation " + node.kind);
  }
  return bindSelect(context, context.root.input, context.root.names, resolve);
}
