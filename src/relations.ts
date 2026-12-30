import { create } from "@bufbuild/protobuf";
import { relationCommon } from "./relation-output.js";
import {
  AggregateFunctionSchema,
  AggregationPhase,
  AggregateRel_GroupingSchema,
  AggregateRel_MeasureSchema,
  AggregateRelSchema,
  CrossRelSchema,
  FetchRelSchema,
  FilterRelSchema,
  FunctionArgumentSchema,
  JoinRel_JoinType,
  JoinRelSchema,
  ProjectRelSchema,
  ReadRelSchema,
  RelCommonSchema,
  RelCommon_EmitSchema,
  RelSchema,
  SetRel_SetOp,
  SetRelSchema,
  SortField_SortDirection,
  SortFieldSchema,
  SortRelSchema,
  type AggregateFunction as ProtoAggregateFunction,
  type AggregateRel_Grouping,
  type AggregateRel_Measure,
  type AdvancedExtension,
  type Rel as ProtoRel,
  type RelCommon as ProtoRelCommon,
  type SortField as ProtoSortField,
} from "./proto/index.js";
import {
  expressionFromProto,
  expressionToProto,
  type Expression,
} from "./expressions.js";
import {
  namedStructFromProto,
  namedStructToProto,
  typeToProto,
  type NamedStructNode,
  type SubstraitType,
} from "./types.js";

export type JoinType =
  | "unspecified"
  | "inner"
  | "outer"
  | "left"
  | "right"
  | "left-semi"
  | "left-anti"
  | "left-single"
  | "right-semi"
  | "right-anti"
  | "right-single"
  | "left-mark"
  | "right-mark";

export type SetOperation =
  | "minus-primary"
  | "minus-primary-all"
  | "minus-multiset"
  | "intersection-primary"
  | "intersection-multiset"
  | "intersection-multiset-all"
  | "union-distinct"
  | "union-all";

export type SortDirection =
  | "unspecified"
  | "ascending-null-first"
  | "ascending-null-last"
  | "descending-null-first"
  | "descending-null-last"
  | "clustered";

export interface RelationOptions {
  common?: ProtoRelCommon;
  advancedExtension?: AdvancedExtension;
}

export interface NamedTableRead extends RelationOptions {
  kind: "read";
  tableNames: readonly string[];
  schema: NamedStructNode;
  tableAdvancedExtension?: AdvancedExtension;
}

export interface NamedTableReadOptions extends RelationOptions {
  tableAdvancedExtension?: AdvancedExtension;
  /** Evaluated against the full table schema, before projection and emit. */
  filter?: Expression;
  bestEffortFilter?: Expression;
  /** Top-level base field ordinals in the desired output order. */
  projection?: readonly number[];
}

export interface FilterRelation extends RelationOptions {
  kind: "filter";
  input: RelationNode;
  condition: Expression;
}

export interface ProjectRelation extends RelationOptions {
  kind: "project";
  input: RelationNode;
  expressions: readonly Expression[];
}

export interface FetchRelation extends RelationOptions {
  kind: "fetch";
  input: RelationNode;
  offset?: Expression;
  count?: Expression;
}

export interface JoinRelation extends RelationOptions {
  kind: "join";
  left: RelationNode;
  right: RelationNode;
  condition: Expression;
  joinType?: JoinType;
  postJoinFilter?: Expression;
}

export interface CrossRelation extends RelationOptions {
  kind: "cross";
  left: RelationNode;
  right: RelationNode;
}

export interface SortFieldNode {
  expression: Expression;
  direction: SortDirection;
}

export interface OpaqueSortField {
  kind: "proto";
  value: ProtoSortField;
}

export interface SortRelation extends RelationOptions {
  kind: "sort";
  input: RelationNode;
  sorts: readonly (SortFieldNode | OpaqueSortField)[];
}

export interface AggregateMeasureNode {
  function: ProtoAggregateFunction;
  filter?: Expression;
}

export interface AggregateRelation extends RelationOptions {
  kind: "aggregate";
  input: RelationNode;
  groupings: readonly (readonly number[])[];
  groupingExpressions: readonly Expression[];
  legacyGroupingExpressions?: readonly (readonly Expression[])[];
  measures: readonly AggregateMeasureNode[];
}

export interface SetRelation extends RelationOptions {
  kind: "set";
  inputs: readonly RelationNode[];
  operation: SetOperation;
}

export interface OpaqueRelation {
  kind: "proto";
  value: ProtoRel;
}

export type RelationWireCase = Exclude<ProtoRel["relType"], { case: undefined }>;

/**
 * A typed representation for every relation variant in the pinned schema.
 * Common logical operations have dedicated nodes; this union covers the rest
 * while retaining each schema payload and its discriminant.
 */
export type WireRelationVariant = {
  [Variant in RelationWireCase as `wire:${Variant["case"]}`]: {
    kind: `wire:${Variant["case"]}`;
    value: Variant["value"];
  }
}[`wire:${RelationWireCase["case"]}`];

export type RelationNode =
  | NamedTableRead
  | FilterRelation
  | ProjectRelation
  | FetchRelation
  | JoinRelation
  | CrossRelation
  | SortRelation
  | AggregateRelation
  | SetRelation
  | WireRelationVariant
  | OpaqueRelation;

function isWireRelation(relation: RelationNode): relation is WireRelationVariant {
  return relation.kind.startsWith("wire:");
}

export function wireRelation<C extends RelationWireCase["case"]>(
  caseName: C,
  value: Extract<RelationWireCase, { case: C }>["value"],
): Extract<WireRelationVariant, { kind: `wire:${C}` }> {
  return { kind: `wire:${caseName}`, value } as Extract<WireRelationVariant, { kind: `wire:${C}` }>;
}

const joinTypeToProto: Record<JoinType, JoinRel_JoinType> = {
  unspecified: JoinRel_JoinType.UNSPECIFIED,
  inner: JoinRel_JoinType.INNER,
  outer: JoinRel_JoinType.OUTER,
  left: JoinRel_JoinType.LEFT,
  right: JoinRel_JoinType.RIGHT,
  "left-semi": JoinRel_JoinType.LEFT_SEMI,
  "left-anti": JoinRel_JoinType.LEFT_ANTI,
  "left-single": JoinRel_JoinType.LEFT_SINGLE,
  "right-semi": JoinRel_JoinType.RIGHT_SEMI,
  "right-anti": JoinRel_JoinType.RIGHT_ANTI,
  "right-single": JoinRel_JoinType.RIGHT_SINGLE,
  "left-mark": JoinRel_JoinType.LEFT_MARK,
  "right-mark": JoinRel_JoinType.RIGHT_MARK,
};

const joinTypeFromProto: Record<number, JoinType | undefined> = {
  [JoinRel_JoinType.UNSPECIFIED]: "unspecified",
  [JoinRel_JoinType.INNER]: "inner",
  [JoinRel_JoinType.OUTER]: "outer",
  [JoinRel_JoinType.LEFT]: "left",
  [JoinRel_JoinType.RIGHT]: "right",
  [JoinRel_JoinType.LEFT_SEMI]: "left-semi",
  [JoinRel_JoinType.LEFT_ANTI]: "left-anti",
  [JoinRel_JoinType.LEFT_SINGLE]: "left-single",
  [JoinRel_JoinType.RIGHT_SEMI]: "right-semi",
  [JoinRel_JoinType.RIGHT_ANTI]: "right-anti",
  [JoinRel_JoinType.RIGHT_SINGLE]: "right-single",
  [JoinRel_JoinType.LEFT_MARK]: "left-mark",
  [JoinRel_JoinType.RIGHT_MARK]: "right-mark",
};

const setOperationToProto: Record<SetOperation, SetRel_SetOp> = {
  "minus-primary": SetRel_SetOp.MINUS_PRIMARY,
  "minus-primary-all": SetRel_SetOp.MINUS_PRIMARY_ALL,
  "minus-multiset": SetRel_SetOp.MINUS_MULTISET,
  "intersection-primary": SetRel_SetOp.INTERSECTION_PRIMARY,
  "intersection-multiset": SetRel_SetOp.INTERSECTION_MULTISET,
  "intersection-multiset-all": SetRel_SetOp.INTERSECTION_MULTISET_ALL,
  "union-distinct": SetRel_SetOp.UNION_DISTINCT,
  "union-all": SetRel_SetOp.UNION_ALL,
};

const setOperationFromProto: Record<number, SetOperation | undefined> = {
  [SetRel_SetOp.MINUS_PRIMARY]: "minus-primary",
  [SetRel_SetOp.MINUS_PRIMARY_ALL]: "minus-primary-all",
  [SetRel_SetOp.MINUS_MULTISET]: "minus-multiset",
  [SetRel_SetOp.INTERSECTION_PRIMARY]: "intersection-primary",
  [SetRel_SetOp.INTERSECTION_MULTISET]: "intersection-multiset",
  [SetRel_SetOp.INTERSECTION_MULTISET_ALL]: "intersection-multiset-all",
  [SetRel_SetOp.UNION_DISTINCT]: "union-distinct",
  [SetRel_SetOp.UNION_ALL]: "union-all",
};

const sortDirectionToProto: Record<SortDirection, SortField_SortDirection> = {
  unspecified: SortField_SortDirection.UNSPECIFIED,
  "ascending-null-first": SortField_SortDirection.ASC_NULLS_FIRST,
  "ascending-null-last": SortField_SortDirection.ASC_NULLS_LAST,
  "descending-null-first": SortField_SortDirection.DESC_NULLS_FIRST,
  "descending-null-last": SortField_SortDirection.DESC_NULLS_LAST,
  clustered: SortField_SortDirection.CLUSTERED,
};

const sortDirectionFromProto: Record<number, SortDirection | undefined> = {
  [SortField_SortDirection.UNSPECIFIED]: "unspecified",
  [SortField_SortDirection.ASC_NULLS_FIRST]: "ascending-null-first",
  [SortField_SortDirection.ASC_NULLS_LAST]: "ascending-null-last",
  [SortField_SortDirection.DESC_NULLS_FIRST]: "descending-null-first",
  [SortField_SortDirection.DESC_NULLS_LAST]: "descending-null-last",
  [SortField_SortDirection.CLUSTERED]: "clustered",
};

function mapEnumValue<T extends string>(
  value: number,
  map: Record<number, T | undefined>,
): T | undefined {
  return map[value];
}

export function sortField(
  expression: Expression,
  direction: SortDirection = "ascending-null-first",
): SortFieldNode {
  return { expression, direction };
}

function isOpaqueSortField(sort: SortFieldNode | OpaqueSortField): sort is OpaqueSortField {
  return (sort as OpaqueSortField).kind === "proto";
}

function sortFieldToProto(sort: SortFieldNode | OpaqueSortField): ProtoSortField {
  if (isOpaqueSortField(sort)) return sort.value;
  return create(SortFieldSchema, {
    expr: expressionToProto(sort.expression),
    sortKind: { case: "direction", value: sortDirectionToProto[sort.direction] },
  });
}

function sortFieldFromProto(sort: ProtoSortField): SortFieldNode | OpaqueSortField {
  if (sort.sortKind.case !== "direction" || !sort.expr) return { kind: "proto", value: sort };
  const direction = mapEnumValue(sort.sortKind.value, sortDirectionFromProto);
  if (direction === undefined) return { kind: "proto", value: sort };
  return { expression: expressionFromProto(sort.expr!), direction };
}

function namedReadToProto(tableNames: readonly string[], schema: NamedStructNode, options: NamedTableReadOptions) {
  const { common, advancedExtension, tableAdvancedExtension, filter, bestEffortFilter, projection } = options;
  return create(ReadRelSchema, {
    common,
    baseSchema: namedStructToProto(schema),
    advancedExtension,
    readType: {
      case: "namedTable",
      value: { names: [...tableNames], advancedExtension: tableAdvancedExtension },
    },
    filter: filter && expressionToProto(filter),
    bestEffortFilter: bestEffortFilter && expressionToProto(bestEffortFilter),
    projection: projection && {
      maintainSingularStruct: true,
      select: { structItems: projection.map(field => ({ field })) },
    },
  });
}

export function relationToProto(relation: RelationNode): ProtoRel {
  if (relation.kind === "proto") return relation.value;
  if (isWireRelation(relation)) {
    const caseName = relation.kind.slice("wire:".length) as RelationWireCase["case"];
    if (!RelSchema.fields.some((field) => field.localName === caseName)) {
      throw new TypeError(`Unknown Substrait relation: ${relation.kind}`);
    }
    return create(RelSchema, {
      relType: { case: caseName, value: relation.value } as never,
    });
  }
  const common = relation.common;
  const advancedExtension = relation.advancedExtension;
  const kind = relation.kind;
  switch (kind) {
    case "read":
      return create(RelSchema, {
        relType: {
          case: "read",
          value: namedReadToProto(relation.tableNames, relation.schema, relation),
        },
      });
    case "filter":
      return create(RelSchema, {
        relType: {
          case: "filter",
          value: create(FilterRelSchema, {
            common,
            advancedExtension,
            input: relationToProto(relation.input),
            condition: expressionToProto(relation.condition),
          }),
        },
      });
    case "project":
      return create(RelSchema, {
        relType: {
          case: "project",
          value: create(ProjectRelSchema, {
            common,
            advancedExtension,
            input: relationToProto(relation.input),
            expressions: relation.expressions.map(expressionToProto),
          }),
        },
      });
    case "fetch":
      return create(RelSchema, {
        relType: {
          case: "fetch",
          value: create(FetchRelSchema, {
            common,
            advancedExtension,
            input: relationToProto(relation.input),
            offsetExpr: relation.offset ? expressionToProto(relation.offset) : undefined,
            countExpr: relation.count ? expressionToProto(relation.count) : undefined,
          }),
        },
      });
    case "join":
      return create(RelSchema, {
        relType: {
          case: "join",
          value: create(JoinRelSchema, {
            common,
            advancedExtension,
            left: relationToProto(relation.left),
            right: relationToProto(relation.right),
            expression: expressionToProto(relation.condition),
            postJoinFilter: relation.postJoinFilter
              ? expressionToProto(relation.postJoinFilter)
              : undefined,
            type: joinTypeToProto[relation.joinType ?? "inner"],
          }),
        },
      });
    case "cross":
      return create(RelSchema, {
        relType: {
          case: "cross",
          value: create(CrossRelSchema, {
            common,
            advancedExtension,
            left: relationToProto(relation.left),
            right: relationToProto(relation.right),
          }),
        },
      });
    case "sort":
      return create(RelSchema, {
        relType: {
          case: "sort",
          value: create(SortRelSchema, {
            common,
            advancedExtension,
            input: relationToProto(relation.input),
            sorts: relation.sorts.map(sortFieldToProto),
          }),
        },
      });
    case "aggregate":
      return create(RelSchema, {
        relType: {
          case: "aggregate",
          value: create(AggregateRelSchema, {
            common,
            advancedExtension,
            input: relationToProto(relation.input),
            groupings: relation.groupings.map((references, index) =>
              create(AggregateRel_GroupingSchema, {
                expressionReferences: [...references],
                groupingExpressions: relation.legacyGroupingExpressions?.[index]?.map(expressionToProto) ?? [],
              }),
            ),
            groupingExpressions: relation.groupingExpressions.map(expressionToProto),
            measures: relation.measures.map((measure) =>
              create(AggregateRel_MeasureSchema, {
                measure: measure.function,
                filter: measure.filter ? expressionToProto(measure.filter) : undefined,
              }),
            ),
          }),
        },
      });
    case "set":
      return create(RelSchema, {
        relType: {
          case: "set",
          value: create(SetRelSchema, {
            common,
            advancedExtension,
            inputs: relation.inputs.map(relationToProto),
            op: setOperationToProto[relation.operation],
          }),
        },
      });
  }
  throw new TypeError(`Unknown Substrait relation: ${kind}`);
}

function opaqueRelation(value: ProtoRel): OpaqueRelation {
  return { kind: "proto", value };
}

export function relationFromProto(relation: ProtoRel): RelationNode {
  const rel = relation.relType;
  if (rel.case === "read") {
    const read = rel.value;
    if (
      read.readType.case !== "namedTable" ||
      !read.baseSchema ||
      read.filter ||
      read.bestEffortFilter ||
      read.projection
    ) return wireRelation("read", read);
    return {
      kind: "read",
      tableNames: [...read.readType.value.names],
      schema: namedStructFromProto(read.baseSchema),
      common: read.common,
      advancedExtension: read.advancedExtension,
      tableAdvancedExtension: read.readType.value.advancedExtension,
    };
  }
  if (rel.case === "filter" && rel.value.input && rel.value.condition) {
    return {
      kind: "filter",
      input: relationFromProto(rel.value.input),
      condition: expressionFromProto(rel.value.condition),
      common: rel.value.common,
      advancedExtension: rel.value.advancedExtension,
    };
  }
  if (rel.case === "project" && rel.value.input) {
    return {
      kind: "project",
      input: relationFromProto(rel.value.input),
      expressions: rel.value.expressions.map(expressionFromProto),
      common: rel.value.common,
      advancedExtension: rel.value.advancedExtension,
    };
  }
  if (rel.case === "fetch" && rel.value.input) {
    return {
      kind: "fetch",
      input: relationFromProto(rel.value.input),
      offset: rel.value.offsetExpr ? expressionFromProto(rel.value.offsetExpr) : undefined,
      count: rel.value.countExpr ? expressionFromProto(rel.value.countExpr) : undefined,
      common: rel.value.common,
      advancedExtension: rel.value.advancedExtension,
    };
  }
  if (rel.case === "join" && rel.value.left && rel.value.right && rel.value.expression) {
    const joinType = mapEnumValue(rel.value.type, joinTypeFromProto);
    if (joinType === undefined) return wireRelation("join", rel.value);
    return {
      kind: "join",
      left: relationFromProto(rel.value.left),
      right: relationFromProto(rel.value.right),
      condition: expressionFromProto(rel.value.expression),
      postJoinFilter: rel.value.postJoinFilter
        ? expressionFromProto(rel.value.postJoinFilter)
        : undefined,
      joinType,
      common: rel.value.common,
      advancedExtension: rel.value.advancedExtension,
    };
  }
  if (rel.case === "cross" && rel.value.left && rel.value.right) {
    return {
      kind: "cross",
      left: relationFromProto(rel.value.left),
      right: relationFromProto(rel.value.right),
      common: rel.value.common,
      advancedExtension: rel.value.advancedExtension,
    };
  }
  if (rel.case === "sort" && rel.value.input) {
    return {
      kind: "sort",
      input: relationFromProto(rel.value.input),
      sorts: rel.value.sorts.map(sortFieldFromProto),
      common: rel.value.common,
      advancedExtension: rel.value.advancedExtension,
    };
  }
  if (rel.case === "aggregate" && rel.value.input) {
    if (rel.value.measures.some((measure) => !measure.measure)) return wireRelation("aggregate", rel.value);
    const groupingExpressions = rel.value.groupingExpressions.map(expressionFromProto);
    const legacyGroupingExpressions = rel.value.groupings.map((grouping) =>
      grouping.groupingExpressions.map(expressionFromProto),
    );
    const groupings = rel.value.groupings.map((grouping, index) => {
      if (grouping.expressionReferences.length || !legacyGroupingExpressions[index]?.length) {
        return [...grouping.expressionReferences];
      }
      return legacyGroupingExpressions[index]!.map((expression) => {
        const reference = groupingExpressions.length;
        groupingExpressions.push(expression);
        return reference;
      });
    });
    return {
      kind: "aggregate",
      input: relationFromProto(rel.value.input),
      groupings,
      groupingExpressions,
      ...(legacyGroupingExpressions.some((grouping) => grouping.length) && { legacyGroupingExpressions }),
      measures: rel.value.measures.map((measure) => ({
        function: measure.measure!,
        filter: measure.filter ? expressionFromProto(measure.filter) : undefined,
      })),
      common: rel.value.common,
      advancedExtension: rel.value.advancedExtension,
    };
  }
  if (rel.case === "set") {
    const operation = mapEnumValue(rel.value.op, setOperationFromProto);
    if (operation === undefined) return wireRelation("set", rel.value);
    return {
      kind: "set",
      inputs: rel.value.inputs.map(relationFromProto),
      operation,
      common: rel.value.common,
      advancedExtension: rel.value.advancedExtension,
    };
  }
  if (rel.case !== undefined) return wireRelation(rel.case, rel.value as never);
  return opaqueRelation(relation);
}

export function namedTableRead(
  tableNames: readonly string[],
  schema: NamedStructNode,
  options: NamedTableReadOptions = {},
): RelationNode {
  if (options.filter || options.bestEffortFilter || options.projection) {
    if (options.projection?.some(field => !Number.isInteger(field) || field < 0 || field > 0x7fff_ffff)) {
      throw new RangeError("Read projection must contain non-negative INT32 ordinals.");
    }
    return wireRelation("read", namedReadToProto(tableNames, schema, options));
  }
  return { kind: "read", tableNames: [...tableNames], schema, ...options };
}

export function filter(input: RelationNode, condition: Expression, options: RelationOptions = {}): RelationNode {
  return { kind: "filter", input, condition, ...options };
}

/** Select relation output fields and their order with Substrait RelCommon.emit. */
export function emitFields(outputMapping: readonly number[]): ProtoRelCommon {
  if (outputMapping.some((index) => !Number.isSafeInteger(index) || index < 0 || index > 0x7fff_ffff)) {
    throw new RangeError("Substrait emit output mapping must contain non-negative INT32 ordinals.");
  }
  return create(RelCommonSchema, {
    emitKind: {
      case: "emit",
      value: create(RelCommon_EmitSchema, { outputMapping: [...outputMapping] }),
    },
  });
}

export function project(input: RelationNode, expressions: readonly Expression[], options: RelationOptions = {}): RelationNode {
  return { kind: "project", input, expressions: [...expressions], ...options };
}

function projectedWidth(input: RelationNode): number {
  const emit = relationCommon(input)?.emitKind;
  if (emit?.case === "emit") return emit.value.outputMapping.length;
  switch (input.kind) {
    case "read": return input.schema.fields.length;
    case "wire:read": {
      const { projection, baseSchema } = input.value;
      const width = projection ? projection.select?.structItems.length : baseSchema?.struct?.types.length;
      if (width !== undefined) return width;
      break;
    }
    case "filter":
    case "sort":
    case "fetch": return projectedWidth(input.input);
    case "project": return projectedWidth(input.input) + input.expressions.length;
    case "join":
      if (!input.joinType || input.joinType === "inner" || input.joinType === "left")
        return projectedWidth(input.left) + projectedWidth(input.right);
      break;
    case "aggregate":
      return input.groupingExpressions.length + input.measures.length + (input.groupings.length > 1 ? 1 : 0);
  }
  throw new TypeError("Provide inputWidth for this relation or use project with an explicit emit mapping.");
}

/** Build a plan root selecting just the named expressions, in order, from a flat output. */
export function projectNamed(
  input: RelationNode,
  columns: readonly { name: string; expression: Expression }[],
  options: { inputWidth?: number } = {},
): { input: ProjectRelation; names: string[] } {
  const width = options.inputWidth ?? projectedWidth(input);
  if (!Number.isSafeInteger(width) || width < 0 || width > 0x7fff_ffff) {
    throw new RangeError("inputWidth must be a non-negative INT32");
  }
  const common = emitFields(columns.map((_, index) => width + index));
  return {
    input: { kind: "project", input, expressions: columns.map(column => column.expression), common },
    names: columns.map(column => column.name),
  };
}

export function fetch(
  input: RelationNode,
  options: { count?: Expression; offset?: Expression } & RelationOptions = {},
): RelationNode {
  return {
    kind: "fetch",
    input,
    count: options.count,
    offset: options.offset,
    common: options.common,
    advancedExtension: options.advancedExtension,
  };
}

export function join(
  left: RelationNode,
  right: RelationNode,
  condition: Expression,
  joinType: JoinType = "inner",
  options: RelationOptions & { postJoinFilter?: Expression } = {},
): RelationNode {
  return {
    kind: "join",
    left,
    right,
    condition,
    joinType,
    postJoinFilter: options.postJoinFilter,
    common: options.common,
    advancedExtension: options.advancedExtension,
  };
}

export function cross(left: RelationNode, right: RelationNode, options: RelationOptions = {}): RelationNode {
  return { kind: "cross", left, right, ...options };
}

export function sort(input: RelationNode, sorts: readonly (SortFieldNode | OpaqueSortField)[], options: RelationOptions = {}): RelationNode {
  return { kind: "sort", input, sorts: [...sorts], ...options };
}

export function aggregate(
  input: RelationNode,
  options: {
    groupings?: readonly (readonly number[])[];
    groupingExpressions?: readonly Expression[];
    measures?: readonly AggregateMeasureNode[];
  } & RelationOptions = {},
): RelationNode {
  return {
    kind: "aggregate",
    input,
    groupings: options.groupings?.map((grouping) => [...grouping]) ?? [],
    groupingExpressions: [...(options.groupingExpressions ?? [])],
    measures: [...(options.measures ?? [])],
    common: options.common,
    advancedExtension: options.advancedExtension,
  };
}

export function setOperation(
  inputs: readonly RelationNode[],
  operation: SetOperation,
  options: RelationOptions = {},
): RelationNode {
  return { kind: "set", inputs: [...inputs], operation, ...options };
}

/** Construct a complete initial-to-result measure from ordinary value expressions. */
export function aggregateCall(
  functionReference: number,
  arguments_: readonly Expression[],
  outputType: SubstraitType,
): AggregateMeasureNode {
  if (!Number.isInteger(functionReference) || functionReference < 0 || functionReference > 0xffff_ffff)
    throw new RangeError("Function reference must fit uint32.");
  return aggregateMeasure(create(AggregateFunctionSchema, {
    functionReference,
    phase: AggregationPhase.INITIAL_TO_RESULT,
    arguments: arguments_.map(argument =>
      create(FunctionArgumentSchema, { argType: { case: "value", value: expressionToProto(argument) } })),
    outputType: typeToProto(outputType),
  }));
}

export function aggregateMeasure(
  fn: ProtoAggregateFunction,
  filterExpression?: Expression,
): AggregateMeasureNode {
  return { function: fn, filter: filterExpression };
}

export function emptyRelCommon(): ProtoRelCommon {
  return create(RelCommonSchema);
}

export { JoinRel_JoinType, SetRel_SetOp, SortField_SortDirection };
export type AggregateFunctionProto = ProtoAggregateFunction;
export type { AggregateRel_Grouping, AggregateRel_Measure };
