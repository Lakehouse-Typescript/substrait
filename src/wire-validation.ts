import type { AggregateRel_Grouping, Expression as ProtoExpression } from "./proto/index.js";

/** Machine-readable reasons returned by validatePlan. */
export type PlanValidationCode =
  | "condition-not-boolean"
  | "cyclic-expression"
  | "cyclic-relation"
  | "cyclic-type"
  | "duplicate-function-anchor"
  | "empty-aggregate"
  | "empty-field-name"
  | "empty-root-name"
  | "expression-depth"
  | "field-out-of-range"
  | "invalid-emit-index"
  | "invalid-fetch-type"
  | "invalid-field-index"
  | "invalid-function-anchor"
  | "invalid-function-reference"
  | "invalid-grouping-reference"
  | "invalid-i16-literal"
  | "invalid-i32-literal"
  | "invalid-i64-literal"
  | "invalid-i8-literal"
  | "invalid-literal-type-variation"
  | "invalid-table-name"
  | "invalid-type-alias-reference"
  | "invalid-type-reference"
  | "invalid-type-variation"
  | "invalid-variable-evaluation-mode"
  | "invalid-version"
  | "invalid-version-git-hash"
  | "missing-aggregate-function"
  | "missing-execution-behavior"
  | "missing-expression"
  | "missing-relation"
  | "missing-relations"
  | "missing-schema-struct"
  | "missing-type"
  | "missing-version"
  | "negative-fetch-bound"
  | "plan-depth"
  | "root-name-count"
  | "schema-name-count"
  | "schema-top-level-name-mismatch"
  | "set-field-count"
  | "set-input-count"
  | "type-depth"
  | "undeclared-function"
  | "unknown-expression"
  | "unknown-relation"
  | "unspecified-variable-evaluation-mode"
  | "unused-grouping-expression"
  | "wire-missing-field"
  | "wire-missing-oneof"
  | "wire-set-input-count";

export interface PlanValidationIssue {
  code: PlanValidationCode;
  path: string;
  message: string;
}

// FetchRel assigns special meanings to null. Check only statically known values
// and types, leaving evaluation of parameters and functions to the consumer.
export function checkFetchBound(kind: string | undefined, value: unknown, path: string, issues: PlanValidationIssue[]): void {
  if (!kind || ["null", "proto", "unbound", "alias", "userDefined"].includes(kind)) return;
  if (!["i8", "i16", "i32", "i64"].includes(kind)) {
    issues.push({ code: "invalid-fetch-type", path, message: "Fetch bounds must evaluate to an integer or null." });
  } else if ((typeof value === "number" || typeof value === "bigint") && value < 0) {
    issues.push({ code: "negative-fetch-bound", path, message: "Fetch bounds must be non-negative." });
  }
}

export function checkWireBound(expr: ProtoExpression, path: string, issues: PlanValidationIssue[]): void {
  const rex = expr.rexType;
  if (rex?.case === "literal") {
    const literal = rex.value.literalType;
    if (literal) checkFetchBound(literal.case, literal.value, path, issues);
  } else if (rex?.case === "cast" || rex?.case === "dynamicParameter") {
    checkFetchBound(rex.value.type?.kind?.case, undefined, path, issues);
  } else if (rex?.case === "scalarFunction" || rex?.case === "windowFunction") {
    checkFetchBound(rex.value.outputType?.kind?.case, undefined, path, issues);
  }
}

export function checkGroupings(
  count: number,
  groupings: readonly (readonly number[] | AggregateRel_Grouping)[],
  measureCount: number,
  path: string,
  issues: PlanValidationIssue[],
): void {
  // A second grouping set adds a grouping-set ID to the direct output.
  const first = groupings[0];
  const legacy = first && "groupingExpressions" in first && first.groupingExpressions.length > 0;
  const hasGroupOutput = count > 0 || groupings.length > 1 || legacy;
  if (!measureCount && (!groupings.length || !hasGroupOutput)) {
    issues.push({ code: "empty-aggregate", path, message: "Aggregate requires a grouping set or measure and at least one output column." });
  }
  const referenced = new Set<number>();
  groupings.forEach((grouping, groupIndex) => {
    const wire = "expressionReferences" in grouping;
    const refs = wire ? grouping.expressionReferences : grouping;
    const groupPath = path + ".groupings[" + groupIndex + "]" + (wire ? ".expressionReferences" : "");
    refs.forEach((reference, index) => {
      if (!Number.isInteger(reference) || reference < 0 || reference >= count) {
        issues.push({
          code: "invalid-grouping-reference", path: groupPath + "[" + index + "]",
          message: "Grouping reference must point to a grouping expression.",
        });
      } else referenced.add(reference);
    });
  });
  for (let index = 0; index < count; index++) {
    if (!referenced.has(index)) {
      issues.push({
        code: "unused-grouping-expression", path: path + ".groupingExpressions[" + index + "]",
        message: "Each grouping expression must appear in a grouping set.",
      });
    }
  }
}

const wireOneofs: Record<string, readonly string[]> = {
  "substrait.Expression": ["rexType"],
  "substrait.Expression.FieldReference": ["referenceType", "rootType"],
  "substrait.Expression.Literal": ["literalType"],
  "substrait.Expression.ReferenceSegment": ["referenceType"],
  "substrait.PlanRel": ["relType"],
  "substrait.ReadRel": ["readType"],
  "substrait.Rel": ["relType"],
  "substrait.SortField": ["sortKind"],
  "substrait.Type": ["kind"],
};

const wireRequiredFields: Record<string, readonly string[]> = {
  "substrait.AggregateFunction": ["outputType"],
  "substrait.AggregateRel": ["input"],
  "substrait.CrossRel": ["left", "right"],
  "substrait.DynamicParameterBinding": ["value"],
  "substrait.Expression.MaskExpression": ["select"],
  "substrait.Expression.ScalarFunction": ["outputType"],
  "substrait.FetchRel": ["input"],
  "substrait.FilterRel": ["input", "condition"],
  "substrait.JoinRel": ["left", "right", "expression"],
  "substrait.NamedLambda": ["lambda"],
  "substrait.NamedStruct": ["struct"],
  "substrait.Plan": ["version"],
  "substrait.ProjectRel": ["input"],
  "substrait.ReadRel": ["baseSchema"],
  "substrait.RelRoot": ["input"],
  "substrait.SortField": ["expr"],
  "substrait.Type.List": ["type"],
  "substrait.Type.Map": ["key", "value"],
};

export function validateProtoTree(
  value: unknown,
  path: string,
  issues: PlanValidationIssue[],
  visited: WeakSet<object>,
  functionAnchors: ReadonlySet<number>,
  booleanOutputDefaults: ReadonlySet<number>,
  depth = 0,
): void {
  if (depth > 1024) {
    issues.push({ code: "plan-depth", path, message: "Protobuf tree exceeds the validation depth limit." });
    return;
  }
  if (typeof value !== "object" || value === null || visited.has(value)) return;
  visited.add(value);
  if (Array.isArray(value)) {
    value.forEach((item, index) => validateProtoTree(item, `${path}[${index}]`, issues, visited, functionAnchors, booleanOutputDefaults, depth + 1));
    return;
  }
  const record = value as Record<string, unknown>;
  const typeName = typeof record.$typeName === "string" ? record.$typeName : "";
  if (["substrait.Expression.ScalarFunction", "substrait.AggregateFunction", "substrait.Expression.WindowFunction", "substrait.TableFunction"].includes(typeName)
    && typeof record.functionReference === "number" && !functionAnchors.has(record.functionReference)) {
    issues.push({ code: "undeclared-function", path: `${path}.functionReference`, message: "Function reference must have a plan extension declaration." });
  }
  for (const oneofName of wireOneofs[typeName] ?? []) {
    const oneof = record[oneofName] as { case?: string } | undefined;
    if (!oneof || oneof.case === undefined) {
      issues.push({
        code: "wire-missing-oneof",
        path: `${path}.${oneofName}`,
        message: `${typeName} requires a ${oneofName} value.`,
      });
    }
  }
  for (const fieldName of wireRequiredFields[typeName] ?? []) {
    // DataFusion 0.85 omits the result type for NOT over subqueries.
    if (typeName === "substrait.Expression.ScalarFunction" && fieldName === "outputType" &&
        typeof record.functionReference === "number" && booleanOutputDefaults.has(record.functionReference)) continue;
    if (record[fieldName] === undefined || record[fieldName] === null) {
      issues.push({
        code: "wire-missing-field",
        path: `${path}.${fieldName}`,
        message: `${typeName} requires a ${fieldName} value.`,
      });
    }
  }
  if (typeName === "substrait.SetRel" && Array.isArray(record.inputs) && record.inputs.length < 2) {
    issues.push({
      code: "wire-set-input-count",
      path: `${path}.inputs`,
      message: "Set relation requires at least two inputs.",
    });
  }
  if (typeName === "substrait.FetchRel") {
    for (const field of ["offsetExpr", "countExpr"]) {
      if (record[field]) checkWireBound(record[field] as ProtoExpression, path + "." + field, issues);
    }
  }
  if (typeName === "substrait.AggregateRel" && Array.isArray(record.groupings) &&
      Array.isArray(record.groupingExpressions) && Array.isArray(record.measures)) {
    checkGroupings(record.groupingExpressions.length, record.groupings, record.measures.length, path, issues);
  }
  for (const [key, child] of Object.entries(record)) {
    if (key !== "$typeName") validateProtoTree(child, `${path}.${key}`, issues, visited, functionAnchors, booleanOutputDefaults, depth + 1);
  }
}
