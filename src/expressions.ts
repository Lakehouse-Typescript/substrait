import { create } from "@bufbuild/protobuf";
import {
  Expression_FieldReferenceSchema,
  Expression_LiteralSchema,
  Expression_ReferenceSegmentSchema,
  Expression_ReferenceSegment_StructFieldSchema,
  Expression_ScalarFunctionSchema,
  ExpressionSchema,
  FunctionArgumentSchema,
  type Expression as ProtoExpression,
  type Expression_ScalarFunction,
  type Type as ProtoType,
} from "./proto/index.js";
import { typeFromProto, typeToProto, type SubstraitType } from "./types.js";

export interface FieldReferenceExpression {
  kind: "field";
  index: number;
}

export interface LiteralOptions {
  nullable?: boolean;
  typeVariationReference?: number;
}

export type LiteralExpression =
  | ({ kind: "literal"; literalType: "boolean"; value: boolean } & LiteralOptions)
  | ({ kind: "literal"; literalType: "i8" | "i16" | "i32"; value: number } & LiteralOptions)
  | ({ kind: "literal"; literalType: "i64"; value: bigint } & LiteralOptions)
  | ({ kind: "literal"; literalType: "fp32" | "fp64"; value: number } & LiteralOptions)
  | ({ kind: "literal"; literalType: "string"; value: string } & LiteralOptions)
  | { kind: "literal"; literalType: "null"; type: SubstraitType };

export interface ScalarFunctionExpression {
  kind: "scalar-function";
  functionReference: number;
  arguments: readonly Expression[];
  outputType: SubstraitType;
}

export interface OpaqueExpression {
  kind: "proto";
  value: ProtoExpression;
}

export type ExpressionWireCase = Exclude<ProtoExpression["rexType"], { case: undefined }>;

/**
 * A typed representation for every expression variant in the pinned schema.
 * The convenience nodes above cover common cases; these retain the complete
 * schema payload for the remaining variants without losing their identity.
 */
export type WireExpressionVariant = {
  [Variant in ExpressionWireCase as `wire:${Variant["case"]}`]: {
    kind: `wire:${Variant["case"]}`;
    value: Variant["value"];
  }
}[`wire:${ExpressionWireCase["case"]}`];

export type Expression =
  | FieldReferenceExpression
  | LiteralExpression
  | ScalarFunctionExpression
  | WireExpressionVariant
  | OpaqueExpression;

function isWireExpression(expression: Expression): expression is WireExpressionVariant {
  return expression.kind.startsWith("wire:");
}

export function wireExpression<C extends ExpressionWireCase["case"]>(
  caseName: C,
  value: Extract<ExpressionWireCase, { case: C }>["value"],
): Extract<WireExpressionVariant, { kind: `wire:${C}` }> {
  return { kind: `wire:${caseName}`, value } as Extract<WireExpressionVariant, { kind: `wire:${C}` }>;
}

function assertIntegerRange(value: number, min: number, max: number, label: string): void {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new RangeError(`${label} must be an integer from ${min} through ${max}.`);
  }
}

function assertUint32(value: number, label: string): void {
  assertIntegerRange(value, 0, 4_294_967_295, label);
}

function assertInt64(value: bigint): void {
  if (value < -(1n << 63n) || value > (1n << 63n) - 1n) {
    throw new RangeError("I64 literal must fit a signed 64-bit integer.");
  }
}

function scalarLiteral(
  literalType: "boolean" | "i8" | "i16" | "i32" | "i64" | "fp32" | "fp64" | "string",
  value: boolean | number | bigint | string,
  nullable = false,
  typeVariationReference = 0,
): ProtoExpression {
  assertUint32(typeVariationReference, "Type variation reference");
  return create(ExpressionSchema, {
    rexType: {
      case: "literal",
      value: create(Expression_LiteralSchema, {
        literalType: { case: literalType, value } as never,
        nullable,
        typeVariationReference,
      }),
    },
  });
}

export function expressionToProto(expression: Expression): ProtoExpression {
  if (expression.kind === "proto") return expression.value;
  if (isWireExpression(expression)) {
    const caseName = expression.kind.slice("wire:".length) as ExpressionWireCase["case"];
    return create(ExpressionSchema, {
      rexType: { case: caseName, value: expression.value } as never,
    });
  }
  if (expression.kind === "field") return fieldReferenceToProto(expression.index);
  if (expression.kind === "scalar-function") {
    assertUint32(expression.functionReference, "Function reference");
    return create(ExpressionSchema, {
      rexType: {
        case: "scalarFunction",
        value: create(Expression_ScalarFunctionSchema, {
          functionReference: expression.functionReference,
          arguments: expression.arguments.map((argument) =>
            create(FunctionArgumentSchema, {
              argType: { case: "value", value: expressionToProto(argument) },
            }),
          ),
          outputType: typeToProto(expression.outputType),
        }),
      },
    });
  }
  if (expression.literalType === "null") {
    return create(ExpressionSchema, {
      rexType: {
        case: "literal",
        value: create(Expression_LiteralSchema, {
          literalType: { case: "null", value: typeToProto(expression.type) },
        }),
      },
    });
  }
  return scalarLiteral(
    expression.literalType,
    expression.value,
    expression.nullable ?? false,
    expression.typeVariationReference ?? 0,
  );
}

function fieldReferenceToProto(index: number): ProtoExpression {
  assertIntegerRange(index, 0, 2_147_483_647, "Field index");
  const segment = create(Expression_ReferenceSegmentSchema, {
    referenceType: {
      case: "structField",
      value: create(Expression_ReferenceSegment_StructFieldSchema, { field: index }),
    },
  });
  return create(ExpressionSchema, {
    rexType: {
      case: "selection",
      value: create(Expression_FieldReferenceSchema, {
        referenceType: { case: "directReference", value: segment },
        rootType: { case: "rootReference", value: {} },
      }),
    },
  });
}

function decodeScalarFunction(value: Expression_ScalarFunction): Expression {
  if (!value.outputType || value.options.length > 0) {
    return wireExpression("scalarFunction", value);
  }
  const args: Expression[] = [];
  for (const argument of value.arguments) {
    if (argument.argType.case !== "value") {
      return wireExpression("scalarFunction", value);
    }
    args.push(expressionFromProto(argument.argType.value));
  }
  return {
    kind: "scalar-function",
    functionReference: value.functionReference,
    arguments: args,
    outputType: typeFromProto(value.outputType),
  };
}

export function expressionFromProto(expression: ProtoExpression): Expression {
  const rex = expression.rexType;
  if (rex.case === "literal") {
    const literal = rex.value;
    const value = literal.literalType;
    if (value.case === "boolean" || value.case === "i8" || value.case === "i16" || value.case === "i32" || value.case === "i64" || value.case === "fp32" || value.case === "fp64" || value.case === "string") {
      return {
        kind: "literal",
        literalType: value.case,
        value: value.value,
        nullable: literal.nullable,
        typeVariationReference: literal.typeVariationReference,
      } as LiteralExpression;
    }
    if (value.case === "null") {
      return { kind: "literal", literalType: "null", type: typeFromProto(value.value) };
    }
    return wireExpression("literal", literal);
  }
  if (rex.case === "selection") {
    const reference = rex.value;
    const segment = reference.referenceType;
    if (reference.rootType.case === "rootReference" && segment.case === "directReference" && segment.value.referenceType.case === "structField" && !segment.value.referenceType.value.child) {
      return { kind: "field", index: segment.value.referenceType.value.field };
    }
    return wireExpression("selection", reference);
  }
  if (rex.case === "scalarFunction") return decodeScalarFunction(rex.value);
  if (rex.case !== undefined) return wireExpression(rex.case, rex.value as never);
  return { kind: "proto", value: expression };
}

export function fieldReference(index: number): Expression {
  assertIntegerRange(index, 0, 2_147_483_647, "Field index");
  return { kind: "field", index };
}

export const literalBoolean = (value: boolean, nullable = false, typeVariationReference = 0): Expression => ({ kind: "literal", literalType: "boolean", value, nullable, typeVariationReference });

export function literalI8(value: number, nullable = false, typeVariationReference = 0): Expression {
  assertIntegerRange(value, -128, 127, "I8 literal");
  return { kind: "literal", literalType: "i8", value, nullable, typeVariationReference };
}

export function literalI16(value: number, nullable = false, typeVariationReference = 0): Expression {
  assertIntegerRange(value, -32_768, 32_767, "I16 literal");
  return { kind: "literal", literalType: "i16", value, nullable, typeVariationReference };
}

export function literalI32(value: number, nullable = false, typeVariationReference = 0): Expression {
  assertIntegerRange(value, -2_147_483_648, 2_147_483_647, "I32 literal");
  return { kind: "literal", literalType: "i32", value, nullable, typeVariationReference };
}

export function literalI64(value: bigint, nullable = false, typeVariationReference = 0): Expression {
  assertInt64(value);
  return { kind: "literal", literalType: "i64", value, nullable, typeVariationReference };
}
export const literalFP32 = (value: number, nullable = false, typeVariationReference = 0): Expression => ({ kind: "literal", literalType: "fp32", value, nullable, typeVariationReference });
export const literalFP64 = (value: number, nullable = false, typeVariationReference = 0): Expression => ({ kind: "literal", literalType: "fp64", value, nullable, typeVariationReference });
export const literalString = (value: string, nullable = false, typeVariationReference = 0): Expression => ({ kind: "literal", literalType: "string", value, nullable, typeVariationReference });
export const literalNull = (type: SubstraitType): Expression => ({ kind: "literal", literalType: "null", type });

export function scalarFunction(
  functionReference: number,
  arguments_: readonly Expression[],
  outputType: SubstraitType,
): Expression {
  assertUint32(functionReference, "Function reference");
  return {
    kind: "scalar-function",
    functionReference,
    arguments: [...arguments_],
    outputType,
  };
}
