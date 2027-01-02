import { expressionFromProto, expressionToProto, type Expression } from "./expressions.js";
import type { PlanDocument, PlanRelation } from "./plan.js";
import { relationCommon, retainedJoinInput } from "./relation-output.js";
import { relationToProto, type RelationNode } from "./relations.js";
import { namedStructFromProto, typeFromProto, type NamedStructNode, type SubstraitType } from "./types.js";
import { ExecutionBehavior_VariableEvaluationMode } from "./proto/index.js";
import {
  type PlanValidationCode,
  type PlanValidationIssue,
  checkFetchBound,
  checkWireBound,
  checkGroupings,
  validateProtoTree,
} from "./wire-validation.js";
export type { PlanValidationCode, PlanValidationIssue } from "./wire-validation.js";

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
  depth = 0,
): number {
  if (depth > 512 || !type || typeof type !== "object" || activeTypes.has(type)) return 0;
  activeTypes.add(type);
  let count = 0;
  if (type.kind === "struct" && Array.isArray(type.types)) {
    count = type.types.reduce((total, child) => total + 1 + nestedNamedFieldCount(child, activeTypes, depth + 1), 0);
  } else if (type.kind === "list") {
    count = nestedNamedFieldCount(type.valueType, activeTypes, depth + 1);
  } else if (type.kind === "map") {
    count = nestedNamedFieldCount(type.keyType, activeTypes, depth + 1)
      + nestedNamedFieldCount(type.valueType, activeTypes, depth + 1);
  }
  activeTypes.delete(type);
  return count;
}

export function validatePlan(plan: PlanDocument): PlanValidationIssue[] {
  const issues: PlanValidationIssue[] = [];
  const add = (code: PlanValidationCode, path: string, message: string) =>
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
    // Execution behavior was introduced in Substrait 0.87.
    if (!plan.version || plan.version.major !== 0 || plan.version.minor >= 87) {
      add("missing-execution-behavior", "executionBehavior", "Plan requires execution behavior.");
    }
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
  const functionAnchors = new Set<number>();
  const booleanOutputDefaults = new Set<number>();
  for (const [index, extension] of (plan.extensions ?? []).entries()) {
    if (extension.mappingType?.case !== "extensionFunction") continue;
    const anchor = extension.mappingType.value.functionAnchor;
    if (plan.version?.producer === "datafusion" && plan.version.major === 0 &&
        plan.version.minor === 85 && extension.mappingType.value.name === "not") {
      booleanOutputDefaults.add(anchor);
    }
    if (!isUint32(anchor)) add("invalid-function-anchor", `extensions[${index}]`, "Function anchor must be a uint32 value.");
    else if (functionAnchors.has(anchor)) add("duplicate-function-anchor", `extensions[${index}]`, "Function anchors must be unique.");
    functionAnchors.add(anchor);
  }
  const validateWire = (value: unknown, path: string) => validateProtoTree(value, path, issues, visitedWire, functionAnchors, booleanOutputDefaults);

  const visitType = (type: SubstraitType, path: string, depth = 0): void => {
    if (depth > 512) {
      add("type-depth", path, "Type tree exceeds the validation depth limit.");
      return;
    }
    if (!type || typeof type !== "object") {
      add("missing-type", path, "Type value is required.");
      return;
    }
    if (activeTypes.has(type)) {
      add("cyclic-type", path, "Type definitions cannot contain a cycle.");
      return;
    }
    activeTypes.add(type);
    if (type.kind === "proto") validateWire(type.value, path);
    if ("typeVariationReference" in type && type.typeVariationReference !== undefined && !isUint32(type.typeVariationReference)) {
      add("invalid-type-variation", `${path}.typeVariationReference`, "Type variation reference must be a uint32 value.");
    }
    if (type.kind === "struct") {
      type.types.forEach((child, index) => visitType(child, `${path}.types[${index}]`, depth + 1));
    } else if (type.kind === "list") {
      visitType(type.valueType, `${path}.valueType`, depth + 1);
    } else if (type.kind === "map") {
      visitType(type.keyType, `${path}.keyType`, depth + 1);
      visitType(type.valueType, `${path}.valueType`, depth + 1);
    } else if (type.kind === "func") {
      type.parameterTypes.forEach((parameter, index) => visitType(parameter, `${path}.parameterTypes[${index}]`, depth + 1));
      visitType(type.returnType, `${path}.returnType`, depth + 1);
    } else if (type.kind === "userDefined") {
      type.typeParameters.forEach((parameter, index) => {
        if (parameter.kind === "dataType") visitType(parameter.value, `${path}.typeParameters[${index}].value`, depth + 1);
        else if (parameter.kind === "proto") validateWire(parameter.value, `${path}.typeParameters[${index}]`);
      });
      if (!isUint32(type.typeReference)) add("invalid-type-reference", `${path}.typeReference`, "Type reference must be a uint32 value.");
    } else if (type.kind === "alias" && !isUint32(type.typeAliasReference)) {
      add("invalid-type-alias-reference", `${path}.typeAliasReference`, "Type alias reference must be a uint32 value.");
    }
    activeTypes.delete(type);
  };

  type OutputTypes = readonly (SubstraitType | undefined)[];
  const checkFunction = (reference: number, path: string) => {
    if (!isUint32(reference)) add("invalid-function-reference", path, "Function reference must be a uint32 value.");
    else if (!functionAnchors.has(reference)) add("undeclared-function", path, "Function reference must have a plan extension declaration.");
  };
  const visitExpression = (expression: Expression, path: string, input?: OutputTypes, depth = 0): SubstraitType | undefined => {
    if (depth > 512) {
      add("expression-depth", path, "Expression tree exceeds the validation depth limit.");
      return;
    }
    if (!expression || typeof expression !== "object") {
      add("missing-expression", path, "Expression value is required.");
      return;
    }
    if (activeExpressions.has(expression)) {
      add("cyclic-expression", path, "Expression trees cannot contain a cycle.");
      return;
    }
    activeExpressions.add(expression);
    let result: SubstraitType | undefined;
    if (expression.kind === "proto") validateWire(expression.value, path);
    else if (expression.kind.startsWith("wire:")) validateWire(expressionToProto(expression), path);
    if (expression.kind === "field") {
      if (!isInt32(expression.index) || expression.index < 0) {
        add("invalid-field-index", `${path}.index`, "Field index must be a non-negative int32 value.");
      } else if (input && expression.index >= input.length) {
        add("field-out-of-range", `${path}.index`, `Field index ${expression.index} is outside the ${input.length}-field input.`);
      } else {
        result = input?.[expression.index];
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
      if (expression.literalType === "null") {
        visitType(expression.type, `${path}.type`);
        result = expression.type;
      } else {
        result = { kind: expression.literalType === "boolean" ? "bool" : expression.literalType };
      }
    } else if (expression.kind === "scalar-function") {
      checkFunction(expression.functionReference, `${path}.functionReference`);
      expression.arguments.forEach((argument, index) => visitExpression(argument, `${path}.arguments[${index}]`, input, depth + 1));
      visitType(expression.outputType, `${path}.outputType`);
      result = expression.outputType;
    } else if (expression.kind !== "proto" && !expression.kind.startsWith("wire:")) {
      add("unknown-expression", path, "Expression variant is not recognized.");
    }
    activeExpressions.delete(expression);
    return result;
  };

  const visitCondition = (expression: Expression, path: string, input?: OutputTypes) => {
    const type = visitExpression(expression, path, input);
    if (type && !["bool", "proto", "unbound", "alias", "userDefined"].includes(type.kind)) {
      add("condition-not-boolean", path, "A condition must return a boolean value.");
    }
  };

  const visitFetchBound = (expression: Expression, path: string, input?: OutputTypes) => {
    const type = visitExpression(expression, path, input);
    if (expression.kind === "literal") {
      checkFetchBound(expression.literalType, expression.literalType === "null" ? null : expression.value, path, issues);
    } else if (expression.kind === "proto" || expression.kind.startsWith("wire:")) {
      checkWireBound(expressionToProto(expression), path, issues);
    } else {
      checkFetchBound(type?.kind, undefined, path, issues);
    }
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
      let nameIndex = 0;
      schema.fields.forEach((field) => {
        if (schema.names?.[nameIndex] !== field.name) {
          add(
            "schema-top-level-name-mismatch",
            `${path}.names[${nameIndex}]`,
            "Top-level flattened names must match their named fields.",
          );
        }
        nameIndex += 1 + nestedNamedFieldCount(field.type);
      });
    }
    if (schema.names?.some((name) => !name)) add("empty-field-name", `${path}.names`, "Named schema fields require a name.");
  };

  const applyEmit = (relation: RelationNode, types: OutputTypes | undefined, path: string): OutputTypes | undefined => {
    const common = relationCommon(relation);
    if (common?.emitKind.case !== "emit") return types;
    return common.emitKind.value.outputMapping.map((index, position) => {
      if (!Number.isInteger(index) || index < 0 || (types && index >= types.length)) {
        add("invalid-emit-index", path + ".common.emit[" + position + "]", "Emit index must reference a direct output field.");
        return undefined;
      }
      return types?.[index];
    });
  };

  const checkTableName = (names: readonly string[], path: string) => {
    if (!names.length || names.some(name => !name)) {
      add("invalid-table-name", path + ".tableNames", "Named table reads require at least one non-empty name.");
    }
  };

  const visitRelation = (relation: RelationNode, path: string, depth = 0): OutputTypes | undefined => {
    if (!relation || typeof relation !== "object") {
      add("missing-relation", path, "Relation value is required.");
      return;
    }
    if (depth > 512) {
      add("plan-depth", path, "Relation tree exceeds the validation depth limit.");
      return;
    }
    if (activeRelations.has(relation)) {
      add("cyclic-relation", path, "Relation trees cannot contain a cycle.");
      return;
    }
    activeRelations.add(relation);
    const child = (value: RelationNode, name: string) => visitRelation(value, path + "." + name, depth + 1);
    let output: OutputTypes | undefined;
    switch (relation.kind) {
      case "proto":
        validateWire(relation.value, path);
        break;
      case "read":
        checkTableName(relation.tableNames, path);
        visitSchema(relation.schema, path + ".schema");
        output = relation.schema.fields.map((field) => field.type);
        break;
      case "wire:read": {
        validateWire(relationToProto(relation), path);
        const read = relation.value;
        if (read.readType.case === "namedTable") checkTableName(read.readType.value.names, path);
        if (read.baseSchema) {
          const schema = namedStructFromProto(read.baseSchema);
          visitSchema(schema, path + ".schema");
          const fields = schema.fields.map((field) => field.type);
          if (read.filter) visitCondition(expressionFromProto(read.filter), path + ".filter", fields);
          if (read.bestEffortFilter) visitCondition(expressionFromProto(read.bestEffortFilter), path + ".bestEffortFilter", fields);
          // Scan filters bind to the base schema. Emit then addresses the projected fields.
          output = !read.projection ? fields : read.projection.select?.structItems.map(({ field, child }, index) => {
            const fieldPath = path + ".projection.select.structItems[" + index + "].field";
            if (!isInt32(field) || field < 0) {
              add("invalid-field-index", fieldPath, "Projection field must be a non-negative int32 value.");
            } else if (field >= fields.length) {
              add("field-out-of-range", fieldPath, `Projection field ${field} is outside the ${fields.length}-field input.`);
            } else if (!child) {
              return fields[field];
            }
            // A child mask may change the nested type while keeping its top-level position.
            return undefined;
          });
        }
        break;
      }
      case "filter": {
        output = child(relation.input, "input");
        visitCondition(relation.condition, path + ".condition", output);
        break;
      }
      case "project": {
        const input = child(relation.input, "input");
        const expressions = relation.expressions.map((expression, index) =>
          visitExpression(expression, path + ".expressions[" + index + "]", input));
        output = input && [...input, ...expressions];
        break;
      }
      case "fetch":
        output = child(relation.input, "input");
        if (relation.offset) visitFetchBound(relation.offset, path + ".offset", output);
        if (relation.count) visitFetchBound(relation.count, path + ".count", output);
        break;
      case "join":
      case "cross": {
        const left = child(relation.left, "left");
        const right = child(relation.right, "right");
        const input = left && right && [...left, ...right];
        output = input;
        if (relation.kind === "join") {
          visitCondition(relation.condition, path + ".condition", input);
          const retained = retainedJoinInput(relation.joinType);
          if (retained) {
            output = retained.side === "left" ? left : right;
            if (retained.mark && output) {
              output = [...output, { kind: "bool", nullability: "nullable" }];
            }
          }
          if (relation.postJoinFilter) visitCondition(relation.postJoinFilter, path + ".postJoinFilter", output);
        }
        break;
      }
      case "sort":
        output = child(relation.input, "input");
        relation.sorts.forEach((sort, index) => {
          const sortPath = path + ".sorts[" + index + "]";
          if ("kind" in sort && sort.kind === "proto") validateWire(sort.value, sortPath);
          else visitExpression((sort as { expression: Expression }).expression, sortPath + ".expression", output);
        });
        break;
      case "aggregate": {
        const input = child(relation.input, "input");
        const groups = relation.groupingExpressions.map((expression, index) =>
          visitExpression(expression, path + ".groupingExpressions[" + index + "]", input));
        checkGroupings(groups.length, relation.groupings, relation.measures.length, path, issues);
        const measures = relation.measures.map((measure, index) => {
          const measurePath = path + ".measures[" + index + "]";
          if (!measure.function) {
            add("missing-aggregate-function", measurePath + ".function", "Aggregate measure requires a function.");
            return undefined;
          }
          validateWire(measure.function, measurePath + ".function");
          for (const [argumentIndex, argument] of measure.function.arguments.entries()) {
            if (argument.argType.case === "value") {
              // Convert through the public model to validate references in the input scope.
              visitExpression(expressionFromProto(argument.argType.value), measurePath + ".arguments[" + argumentIndex + "]", input);
            }
          }
          if (measure.filter) visitCondition(measure.filter, measurePath + ".filter", input);
          return measure.function.outputType && typeFromProto(measure.function.outputType);
        });
        output = [...groups, ...measures, ...(relation.groupings.length > 1 ? [{ kind: "i32" } as SubstraitType] : [])];
        break;
      }
      case "set": {
        if (relation.inputs.length < 2) add("set-input-count", path + ".inputs", "Set relation requires at least two inputs.");
        const inputs = relation.inputs.map((input, index) => child(input, "inputs[" + index + "]"));
        output = inputs.find(input => input !== undefined);
        inputs.forEach((input, index) => {
          if (output && input && output.length !== input.length) {
            add("set-field-count", path + ".inputs[" + index + "]", "Set inputs must have the same number of fields.");
          }
        });
        break;
      }
      default:
        if (relation.kind.startsWith("wire:")) validateWire(relationToProto(relation), path);
        else add("unknown-relation", path, "Relation variant is not recognized.");
    }
    activeRelations.delete(relation);
    return applyEmit(relation, output, path);
  };

  const visitPlanRelation = (relation: PlanRelation, index: number): void => {
    const path = "relations[" + index + "]";
    if (relation.kind === "proto") {
      validateWire(relation.value, path);
      return;
    }
    const output = visitRelation(relation.input, path + ".input");
    if (relation.kind === "root") {
      if (relation.names.some((name) => !name)) add("empty-root-name", path + ".names", "Root field names cannot be empty.");
      if (output && output.every((type) => type !== undefined && !["proto", "alias", "unbound", "userDefined"].includes(type.kind))) {
        const expected = output.reduce((count, type) => count + 1 + nestedNamedFieldCount(type), 0);
        if (relation.names.length !== expected) {
          add("root-name-count", path + ".names", "Root output requires exactly " + expected + " names in depth-first order.");
        }
      }
    }
    relation.detachedExpressions?.forEach((expression, i) => visitExpression(expression, path + ".detachedExpressions[" + i + "]"));
    relation.detachedRels?.forEach((item, i) => visitRelation(item, path + ".detachedRels[" + i + "]"));
  };

  if (Array.isArray(plan.relations)) plan.relations.forEach(visitPlanRelation);
  return issues;
}

export class PlanValidationError extends Error {
  readonly issues: readonly PlanValidationIssue[];

  /** Find diagnostics with a given code, in traversal order. */
  issuesFor(code: PlanValidationCode): readonly PlanValidationIssue[] {
    return this.issues.filter(issue => issue.code === code);
  }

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

export function isPlanValidationError(error: unknown): error is PlanValidationError {
  return error instanceof PlanValidationError;
}
