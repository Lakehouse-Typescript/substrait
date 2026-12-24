import { binaryReadOptions } from "./proto-binary.js";
import {
  create,
  fromBinary,
  fromJson,
  toBinary,
  toJson,
  type JsonValue,
} from "@bufbuild/protobuf";
import { jsonRegistry, stringifyProtoJson, type SubstraitJsonOptions } from "./proto-json.js";
import {
  ExtendedExpressionSchema,
  ExpressionReferenceSchema,
  VersionSchema,
  type AggregateFunction as ProtoAggregateFunction,
  type AdvancedExtension,
  type ExpressionReference as ProtoExpressionReference,
  type ExtendedExpression as ProtoExtendedExpression,
  type ExtendedExpressionJson,
  type SimpleExtensionDeclaration,
  type SimpleExtensionURN,
  type Version as ProtoVersion,
} from "./proto/index.js";
import { expressionFromProto, expressionToProto, type Expression } from "./expressions.js";
import { relationFromProto, relationToProto, type RelationNode } from "./relations.js";
import {
  namedStructFromProto,
  namedStructToProto,
  type NamedStructNode,
} from "./types.js";
import type { Version } from "./plan.js";

export type ExpressionReferenceNode =
  | { kind: "expression"; expression: Expression; outputNames: readonly string[] }
  | { kind: "measure"; measure: ProtoAggregateFunction; outputNames: readonly string[] }
  | { kind: "proto"; value: ProtoExpressionReference };

export interface ExtendedExpressionDocument {
  version?: Version;
  extensionUrns?: readonly SimpleExtensionURN[];
  extensions?: readonly SimpleExtensionDeclaration[];
  referredExpressions: readonly ExpressionReferenceNode[];
  baseSchema?: NamedStructNode;
  advancedExtensions?: AdvancedExtension;
  expectedTypeUrls?: readonly string[];
  detachedExpressions?: readonly Expression[];
  detachedRelations?: readonly RelationNode[];
}

export type ExtendedExpressionOptions = Partial<ExtendedExpressionDocument> & {
  referredExpressions?: readonly ExpressionReferenceNode[];
};

function versionToProto(version: Version | undefined): ProtoVersion | undefined {
  if (!version) return undefined;
  return create(VersionSchema, {
    majorNumber: version.major,
    minorNumber: version.minor,
    patchNumber: version.patch,
    gitHash: version.gitHash,
    producer: version.producer,
  });
}

function versionFromProto(version: ProtoVersion | undefined): Version | undefined {
  if (!version) return undefined;
  return {
    major: version.majorNumber,
    minor: version.minorNumber,
    patch: version.patchNumber,
    ...(version.gitHash === "" ? {} : { gitHash: version.gitHash }),
    ...(version.producer === "" ? {} : { producer: version.producer }),
  };
}

export function expressionReference(
  expression: Expression,
  outputNames: readonly string[] = [],
): ExpressionReferenceNode {
  return { kind: "expression", expression, outputNames: [...outputNames] };
}

export function measureReference(
  measure: ProtoAggregateFunction,
  outputNames: readonly string[] = [],
): ExpressionReferenceNode {
  return { kind: "measure", measure, outputNames: [...outputNames] };
}

export function createExtendedExpression(
  options: ExtendedExpressionOptions = {},
): ExtendedExpressionDocument {
  return {
    version: options.version ?? {
      major: 0,
      minor: 109,
      patch: 1,
      producer: "substrait-typescript",
    },
    extensionUrns: [...(options.extensionUrns ?? [])],
    extensions: [...(options.extensions ?? [])],
    referredExpressions: [...(options.referredExpressions ?? [])],
    baseSchema: options.baseSchema,
    advancedExtensions: options.advancedExtensions,
    expectedTypeUrls: [...(options.expectedTypeUrls ?? [])],
    detachedExpressions: [...(options.detachedExpressions ?? [])],
    detachedRelations: [...(options.detachedRelations ?? [])],
  };
}

function expressionReferenceToProto(reference: ExpressionReferenceNode): ProtoExpressionReference {
  if (reference.kind === "proto") return reference.value;
  if (reference.kind === "expression") {
    return create(ExpressionReferenceSchema, {
      exprType: { case: "expression", value: expressionToProto(reference.expression) },
      outputNames: [...reference.outputNames],
    });
  }
  return create(ExpressionReferenceSchema, {
    exprType: { case: "measure", value: reference.measure },
    outputNames: [...reference.outputNames],
  });
}

function expressionReferenceFromProto(reference: ProtoExpressionReference): ExpressionReferenceNode {
  if (reference.exprType.case === "expression") {
    return {
      kind: "expression",
      expression: expressionFromProto(reference.exprType.value),
      outputNames: [...reference.outputNames],
    };
  }
  if (reference.exprType.case === "measure") {
    return {
      kind: "measure",
      measure: reference.exprType.value,
      outputNames: [...reference.outputNames],
    };
  }
  return { kind: "proto", value: reference };
}

export function extendedExpressionToProto(
  expression: ExtendedExpressionDocument,
): ProtoExtendedExpression {
  return create(ExtendedExpressionSchema, {
    version: versionToProto(expression.version),
    extensionUrns: [...(expression.extensionUrns ?? [])],
    extensions: [...(expression.extensions ?? [])],
    referredExpr: expression.referredExpressions.map(expressionReferenceToProto),
    baseSchema: expression.baseSchema ? namedStructToProto(expression.baseSchema) : undefined,
    advancedExtensions: expression.advancedExtensions,
    expectedTypeUrls: [...(expression.expectedTypeUrls ?? [])],
    detachedExpressions: (expression.detachedExpressions ?? []).map(expressionToProto),
    detachedRels: (expression.detachedRelations ?? []).map(relationToProto),
  });
}

export function extendedExpressionFromProto(
  expression: ProtoExtendedExpression,
): ExtendedExpressionDocument {
  return {
    version: versionFromProto(expression.version),
    extensionUrns: [...expression.extensionUrns],
    extensions: [...expression.extensions],
    referredExpressions: expression.referredExpr.map(expressionReferenceFromProto),
    baseSchema: expression.baseSchema ? namedStructFromProto(expression.baseSchema) : undefined,
    advancedExtensions: expression.advancedExtensions,
    expectedTypeUrls: [...expression.expectedTypeUrls],
    detachedExpressions: expression.detachedExpressions.map(expressionFromProto),
    detachedRelations: expression.detachedRels.map(relationFromProto),
  };
}

export function encodeExtendedExpression(expression: ExtendedExpressionDocument): Uint8Array {
  return toBinary(ExtendedExpressionSchema, extendedExpressionToProto(expression));
}

export function decodeExtendedExpression(bytes: Uint8Array): ExtendedExpressionDocument {
  return extendedExpressionFromProto(fromBinary(ExtendedExpressionSchema, bytes, binaryReadOptions));
}

export function extendedExpressionToJson(expression: ExtendedExpressionDocument, options?: SubstraitJsonOptions): ExtendedExpressionJson {
  return toJson(ExtendedExpressionSchema, extendedExpressionToProto(expression), { registry: jsonRegistry(options) }) as ExtendedExpressionJson;
}

export function extendedExpressionFromJson(
  value: ExtendedExpressionJson | JsonValue,
  options?: SubstraitJsonOptions,
): ExtendedExpressionDocument {
  return extendedExpressionFromProto(fromJson(ExtendedExpressionSchema, value as JsonValue, { registry: jsonRegistry(options) }));
}

export function stringifyExtendedExpressionJson(
  expression: ExtendedExpressionDocument,
  indent?: number,
  options?: SubstraitJsonOptions,
): string {
  return stringifyProtoJson(extendedExpressionToJson(expression, options) as JsonValue, indent);
}

export function parseExtendedExpressionJson(json: string, options?: SubstraitJsonOptions): ExtendedExpressionDocument {
  return extendedExpressionFromJson(JSON.parse(json) as JsonValue, options);
}
