import { expressionToProto, type Expression } from "./expressions.js";
import type { PlanDocument, PlanRelation } from "./plan.js";
import { relationToProto, type RelationNode } from "./relations.js";
import type { NamedStructNode, SubstraitType } from "./types.js";
import { ExecutionBehavior_VariableEvaluationMode } from "./proto/index.js";

export interface PlanValidationIssue {
  code: string;
  path: string;
  message: string;
}

function isUint32(value: number): boolean {
  return Number.isInteger(value) && value >= 0 && value <= 4_294_967_295;
}

function isInt32(value: number): boolean {
  return Number.isInteger(value) && value >= -2_147_483_648 && value <= 2_147_483_647;
}

function validI8(value: number): boolean {
  return Number.isInteger(value) && value >= -128 && value <= 127;
}

function validI16(value: number): boolean {
  return Number.isInteger(value) && value >= -32_768 && value <= 32_767;
}

function nestedNamedFieldCount(
  type: SubstraitType | undefined,
  activeTypes = new WeakSet<object>(),
): number {
  if (!type || typeof type !== "object" || activeTypes.has(type)) return 0;
  activeTypes.add(type);
  let count = 0;
  if (type.kind === "struct" && Array.isArray(type.types)) {
    count = type.types.reduce((total, child) => total + 1 + nestedNamedFieldCount(child, activeTypes), 0);
  } else if (type.kind === "list") {
    count = nestedNamedFieldCount(type.valueType, activeTypes);
  } else if (type.kind === "map") {
    count = nestedNamedFieldCount(type.keyType, activeTypes)
      + nestedNamedFieldCount(type.valueType, activeTypes);
  }
  activeTypes.delete(type);
  return count;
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
  "substrait.CrossRel": ["left", "right"],
  "substrait.DynamicParameterBinding": ["value"],
  "substrait.Expression.ScalarFunction": ["outputType"],
  "substrait.FilterRel": ["input", "condition"],
  "substrait.JoinRel": ["left", "right", "expression"],
  "substrait.NamedLambda": ["lambda"],
  "substrait.NamedStruct": ["struct"],
  "substrait.Plan": ["version", "executionBehavior"],
  "substrait.ProjectRel": ["input"],
  "substrait.ReadRel": ["baseSchema"],
  "substrait.RelRoot": ["input"],
  "substrait.SortField": ["expr"],
  "substrait.Type.List": ["type"],
  "substrait.Type.Map": ["key", "value"],
};

function validateProtoTree(
  value: unknown,
  path: string,
  issues: PlanValidationIssue[],
  visited: WeakSet<object>,
): void {
  if (Array.isArray(value)) {
    value.forEach((item, index) => validateProtoTree(item, `${path}[${index}]`, issues, visited));
    return;
  }
  if (typeof value !== "object" || value === null || visited.has(value)) return;
  visited.add(value);
  const record = value as Record<string, unknown>;
  const typeName = typeof record.$typeName === "string" ? record.$typeName : "";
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
  for (const [key, child] of Object.entries(record)) {
    if (key !== "$typeName") validateProtoTree(child, `${path}.${key}`, issues, visited);
  }
}

export function validatePlan(plan: PlanDocument): PlanValidationIssue[] {
  const issues: PlanValidationIssue[] = [];
  const add = (code: string, path: string, message: string) =>
    issues.push({ code, path, message });

  if (!Array.isArray(plan.relations) || plan.relations.length === 0) {
    add("missing-relations", "relations", "Plan requires at least one relation tree.");
  }
  if (!plan.version) {
    add("missing-version", "version", "Plan requires a Substrait version.");
  } else {
    for (const [key, value] of Object.entries({
      major: plan.version.major,
      minor: plan.version.minor,
      patch: plan.version.patch,
    })) {
      if (!isUint32(value)) add("invalid-version", `version.${key}`, "Version components must be uint32 values.");
    }
    if (plan.version.gitHash !== undefined && !/^[0-9a-f]{40}$/.test(plan.version.gitHash)) {
      add("invalid-version-git-hash", "version.gitHash", "Version git hash must be 40 lowercase hexadecimal characters.");
    }
  }
  if (!plan.executionBehavior) {
    add("missing-execution-behavior", "executionBehavior", "Plan requires execution behavior.");
  } else if (plan.executionBehavior.variableEvalMode === ExecutionBehavior_VariableEvaluationMode.UNSPECIFIED) {
    add("unspecified-variable-evaluation-mode", "executionBehavior.variableEvalMode", "Plan execution behavior must select a variable evaluation mode.");
  } else if (
    plan.executionBehavior.variableEvalMode !== ExecutionBehavior_VariableEvaluationMode.PER_PLAN &&
    plan.executionBehavior.variableEvalMode !== ExecutionBehavior_VariableEvaluationMode.PER_RECORD
  ) {
    add("invalid-variable-evaluation-mode", "executionBehavior.variableEvalMode", "Plan execution behavior uses an unknown variable evaluation mode.");
  }

  const activeRelations = new WeakSet<object>();
  const activeExpressions = new WeakSet<object>();
  const activeTypes = new WeakSet<object>();
  const visitedWire = new WeakSet<object>();

  const visitType = (type: SubstraitType, path: string): void => {
    if (!type || typeof type !== "object") {
      add("missing-type", path, "Type value is required.");
      return;
    }
    if (activeTypes.has(type)) {
      add("cyclic-type", path, "Type definitions cannot contain a cycle.");
      return;
    }
    activeTypes.add(type);
    if (type.kind === "proto") validateProtoTree(type.value, path, issues, visitedWire);
    if ("typeVariationReference" in type && type.typeVariationReference !== undefined && !isUint32(type.typeVariationReference)) {
      add("invalid-type-variation", `${path}.typeVariationReference`, "Type variation reference must be a uint32 value.");
    }
    if (type.kind === "struct") {
      type.types.forEach((child, index) => visitType(child, `${path}.types[${index}]`));
    } else if (type.kind === "list") {
      visitType(type.valueType, `${path}.valueType`);
    } else if (type.kind === "map") {
      visitType(type.keyType, `${path}.keyType`);
      visitType(type.valueType, `${path}.valueType`);
    } else if (type.kind === "func") {
      type.parameterTypes.forEach((parameter, index) => visitType(parameter, `${path}.parameterTypes[${index}]`));
      visitType(type.returnType, `${path}.returnType`);
    } else if (type.kind === "userDefined") {
      type.typeParameters.forEach((parameter, index) => {
        if (parameter.kind === "dataType") visitType(parameter.value, `${path}.typeParameters[${index}].value`);
        else if (parameter.kind === "proto") validateProtoTree(parameter.value, `${path}.typeParameters[${index}]`, issues, visitedWire);
      });
      if (!isUint32(type.typeReference)) add("invalid-type-reference", `${path}.typeReference`, "Type reference must be a uint32 value.");
    } else if (type.kind === "alias" && !isUint32(type.typeAliasReference)) {
      add("invalid-type-alias-reference", `${path}.typeAliasReference`, "Type alias reference must be a uint32 value.");
    }
    activeTypes.delete(type);
  };

  const visitExpression = (expression: Expression, path: string): void => {
    if (!expression || typeof expression !== "object") {
      add("missing-expression", path, "Expression value is required.");
      return;
    }
    if (activeExpressions.has(expression)) {
      add("cyclic-expression", path, "Expression trees cannot contain a cycle.");
      return;
    }
    activeExpressions.add(expression);
    if (expression.kind === "proto") validateProtoTree(expression.value, path, issues, visitedWire);
    else if (expression.kind.startsWith("wire:")) validateProtoTree(expressionToProto(expression), path, issues, visitedWire);
    if (expression.kind === "field") {
      if (!isInt32(expression.index) || expression.index < 0) {
        add("invalid-field-index", `${path}.index`, "Field index must be a non-negative int32 value.");
      }
    } else if (expression.kind === "literal") {
      if (expression.literalType !== "null" && expression.typeVariationReference !== undefined && !isUint32(expression.typeVariationReference)) {
        add("invalid-literal-type-variation", `${path}.typeVariationReference`, "Literal type variation reference must be a uint32 value.");
      }
      if (expression.literalType === "i8" && !validI8(expression.value)) add("invalid-i8-literal", `${path}.value`, "I8 literal is outside its signed range.");
      if (expression.literalType === "i16" && !validI16(expression.value)) add("invalid-i16-literal", `${path}.value`, "I16 literal is outside its signed range.");
      if (expression.literalType === "i32" && !isInt32(expression.value)) add("invalid-i32-literal", `${path}.value`, "I32 literal is outside its signed range.");
      if (expression.literalType === "i64" && (typeof expression.value !== "bigint" || expression.value < -(1n << 63n) || expression.value > (1n << 63n) - 1n)) {
        add("invalid-i64-literal", `${path}.value`, "I64 literal is outside its signed range.");
      }
      if (expression.literalType === "null") visitType(expression.type, `${path}.type`);
    } else if (expression.kind === "scalar-function") {
      if (!isUint32(expression.functionReference)) {
        add("invalid-function-reference", `${path}.functionReference`, "Function reference must be a uint32 value.");
      }
      expression.arguments.forEach((argument, index) => visitExpression(argument, `${path}.arguments[${index}]`));
      visitType(expression.outputType, `${path}.outputType`);
    } else if (expression.kind !== "proto" && !expression.kind.startsWith("wire:")) {
      add("unknown-expression", path, "Expression variant is not recognized.");
    }
    activeExpressions.delete(expression);
  };

  const visitSchema = (schema: NamedStructNode, path: string): void => {
    if (schema.structPresent === false) {
      add("missing-schema-struct", `${path}.struct`, "Named schemas require a struct definition.");
    }
    schema.fields.forEach((field, index) => {
      if (!field.name) add("empty-field-name", `${path}.fields[${index}].name`, "Named schema fields require a name.");
      visitType(field.type, `${path}.fields[${index}].type`);
    });
    const expectedNameCount = schema.fields.reduce(
      (count, field) => count + 1 + nestedNamedFieldCount(field.type),
      0,
    );
    const names = schema.names ?? schema.fields.map((field) => field.name);
    if (names.length !== expectedNameCount) {
      add(
        "schema-name-count",
        `${path}.names`,
        `The flattened name list must contain exactly ${expectedNameCount} names in depth-first order.`,
      );
    }
    if (schema.names) {
      schema.fields.forEach((field, index) => {
        if (schema.names?.[index] !== field.name) {
          add(
            "schema-top-level-name-mismatch",
            `${path}.names[${index}]`,
            "Top-level flattened names must match their named fields.",
          );
        }
      });
    }
  };

  const visitRelation = (relation: RelationNode, path: string): void => {
    if (!relation || typeof relation !== "object") {
      add("missing-relation", path, "Relation value is required.");
      return;
    }
    if (activeRelations.has(relation)) {
      add("cyclic-relation", path, "Relation trees cannot contain a cycle.");
      return;
    }
    activeRelations.add(relation);
    switch (relation.kind) {
      case "proto":
        validateProtoTree(relation.value, path, issues, visitedWire);
        break;
      case "read":
        if (relation.tableNames.length === 0 || relation.tableNames.some((name) => name.length === 0)) {
          add("invalid-table-name", `${path}.tableNames`, "Named table reads require at least one non-empty name.");
        }
        visitSchema(relation.schema, `${path}.schema`);
        break;
      case "filter":
        visitRelation(relation.input, `${path}.input`);
        visitExpression(relation.condition, `${path}.condition`);
        break;
      case "project":
        visitRelation(relation.input, `${path}.input`);
        relation.expressions.forEach((expression, index) => visitExpression(expression, `${path}.expressions[${index}]`));
        break;
      case "fetch":
        visitRelation(relation.input, `${path}.input`);
        if (relation.offset) visitExpression(relation.offset, `${path}.offset`);
        if (relation.count) visitExpression(relation.count, `${path}.count`);
        break;
      case "join":
        visitRelation(relation.left, `${path}.left`);
        visitRelation(relation.right, `${path}.right`);
        visitExpression(relation.condition, `${path}.condition`);
        if (relation.postJoinFilter) visitExpression(relation.postJoinFilter, `${path}.postJoinFilter`);
        break;
      case "cross":
        visitRelation(relation.left, `${path}.left`);
        visitRelation(relation.right, `${path}.right`);
        break;
      case "sort":
        visitRelation(relation.input, `${path}.input`);
        relation.sorts.forEach((sort, index) => {
          if ("kind" in sort && sort.kind === "proto") {
            validateProtoTree(sort.value, `${path}.sorts[${index}]`, issues, visitedWire);
            return;
          }
          visitExpression((sort as { expression: Expression }).expression, `${path}.sorts[${index}].expression`);
        });
        break;
      case "aggregate":
        visitRelation(relation.input, `${path}.input`);
        relation.groupingExpressions.forEach((expression, index) => visitExpression(expression, `${path}.groupingExpressions[${index}]`));
        relation.groupings.forEach((grouping, groupingIndex) => {
          grouping.forEach((reference, index) => {
            if (!Number.isInteger(reference) || reference < 0 || reference >= relation.groupingExpressions.length) {
              add("invalid-grouping-reference", `${path}.groupings[${groupingIndex}][${index}]`, "Grouping reference must point to a grouping expression.");
            }
          });
        });
        relation.measures.forEach((measure, index) => {
          if (!measure.function) add("missing-aggregate-function", `${path}.measures[${index}].function`, "Aggregate measure requires a function.");
          if (measure.filter) visitExpression(measure.filter, `${path}.measures[${index}].filter`);
        });
        if (relation.groupings.length === 0 && relation.measures.length === 0) {
          add("empty-aggregate", path, "Aggregate requires at least one grouping set or measure.");
        }
        break;
      case "set":
        if (relation.inputs.length < 2) add("set-input-count", `${path}.inputs`, "Set relation requires at least two inputs.");
        relation.inputs.forEach((input, index) => visitRelation(input, `${path}.inputs[${index}]`));
        break;
      default:
        if (relation.kind.startsWith("wire:")) validateProtoTree(relationToProto(relation), path, issues, visitedWire);
        else add("unknown-relation", path, "Relation variant is not recognized.");
    }
    activeRelations.delete(relation);
  };

  const visitPlanRelation = (relation: PlanRelation, index: number): void => {
    const path = `relations[${index}]`;
    if (relation.kind === "proto") {
      validateProtoTree(relation.value, path, issues, visitedWire);
      return;
    }
    visitRelation(relation.input, `${path}.input`);
    relation.detachedExpressions?.forEach((expression, i) => visitExpression(expression, `${path}.detachedExpressions[${i}]`));
    relation.detachedRels?.forEach((item, i) => visitRelation(item, `${path}.detachedRels[${i}]`));
  };

  if (Array.isArray(plan.relations)) plan.relations.forEach(visitPlanRelation);
  return issues;
}

export class PlanValidationError extends Error {
  readonly issues: readonly PlanValidationIssue[];

  constructor(issues: readonly PlanValidationIssue[]) {
    super(issues.map((issue) => `${issue.path}: ${issue.message}`).join("\n"));
    this.name = "PlanValidationError";
    this.issues = issues;
  }
}

export function assertValidPlan(plan: PlanDocument): void {
  const issues = validatePlan(plan);
  if (issues.length > 0) throw new PlanValidationError(issues);
}
