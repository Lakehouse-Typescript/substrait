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
  ExecutionBehaviorSchema,
  ExecutionBehavior_VariableEvaluationMode,
  PlanRelSchema,
  PlanSchema,
  RelRootSchema,
  SimpleExtensionDeclarationSchema,
  SimpleExtensionURNSchema,
  VersionSchema,
  type DynamicParameterBinding,
  type ExecutionBehavior,
  type NamedLambda,
  type Plan as ProtoPlan,
  type PlanJson,
  type PlanRel as ProtoPlanRel,
  type Rel as ProtoRel,
  type SimpleExtensionDeclaration,
  type SimpleExtensionURN,
  type TypeAlias,
} from "./proto/index.js";
import {
  expressionFromProto,
  expressionToProto,
  type Expression,
} from "./expressions.js";
import {
  relationFromProto,
  relationToProto,
  type RelationNode,
} from "./relations.js";

export const SUBSTRAIT_SPEC_VERSION = Object.freeze({
  major: 0,
  minor: 109,
  patch: 1,
});

export interface Version {
  major: number;
  minor: number;
  patch: number;
  gitHash?: string;
  producer?: string;
}

export interface RootPlanRelation {
  kind: "root";
  input: RelationNode;
  names: readonly string[];
  detachedExpressions?: readonly Expression[];
  detachedRels?: readonly RelationNode[];
}

export interface PlainPlanRelation {
  kind: "relation";
  input: RelationNode;
  detachedExpressions?: readonly Expression[];
  detachedRels?: readonly RelationNode[];
}

export interface OpaquePlanRelation {
  kind: "proto";
  value: ProtoPlanRel;
}

export type PlanRelation = RootPlanRelation | PlainPlanRelation | OpaquePlanRelation;

export interface PlanDocument {
  version?: Version;
  relations: readonly PlanRelation[];
  extensionUrns?: readonly SimpleExtensionURN[];
  extensions?: readonly SimpleExtensionDeclaration[];
  advancedExtensions?: ProtoPlan["advancedExtensions"];
  expectedTypeUrls?: readonly string[];
  parameterBindings?: readonly DynamicParameterBinding[];
  typeAliases?: readonly TypeAlias[];
  executionBehavior?: ExecutionBehavior;
  namedLambdas?: readonly NamedLambda[];
}

export type PlanOptions = Partial<Omit<PlanDocument, "relations">> & {
  relations?: readonly PlanRelation[];
};

export interface PlanRootInput {
  input: RelationNode;
  names: readonly string[];
  detachedExpressions?: readonly Expression[];
  detachedRels?: readonly RelationNode[];
}

export interface FunctionDeclaration {
  /** Reference used by scalarFunction or an aggregate measure. */
  readonly anchor: number;
  /** For example, extension:io.substrait:functions_comparison. */
  readonly urn: string;
  /** Function name, including the argument signature when applicable. */
  readonly name: string;
}

/** Assign one URN anchor per extension and keep the caller's function anchors. */
export function declareFunctions(declarations: readonly FunctionDeclaration[]) {
  const urns = new Map<string, number>();
  const anchors = new Set<number>();
  const extensionUrns: SimpleExtensionURN[] = [];
  const extensions = declarations.map(({ anchor, urn, name }) => {
    if (!Number.isInteger(anchor) || anchor < 0 || anchor > 0xffff_ffff)
      throw new RangeError("Function anchor must be a uint32");
    if (anchors.has(anchor)) throw new TypeError("Duplicate function anchor " + anchor);
    anchors.add(anchor);
    if (typeof urn !== "string" || !urn.trim() || typeof name !== "string" || !name.trim())
      throw new TypeError("A function declaration requires a URN and a name");
    let reference = urns.get(urn);
    if (reference === undefined) {
      reference = urns.size + 1;
      urns.set(urn, reference);
      extensionUrns.push(create(SimpleExtensionURNSchema, { extensionUrnAnchor: reference, urn }));
    }
    return create(SimpleExtensionDeclarationSchema, {
      mappingType: { case: "extensionFunction", value: {
        functionAnchor: anchor, extensionUrnReference: reference, name,
      } },
    });
  });
  return { extensionUrns, extensions };
}

export function createPlan(options: PlanOptions = {}): PlanDocument {
  return {
    version: options.version ?? {
      ...SUBSTRAIT_SPEC_VERSION,
      producer: "substrait-typescript",
    },
    relations: [...(options.relations ?? [])],
    extensionUrns: [...(options.extensionUrns ?? [])],
    extensions: [...(options.extensions ?? [])],
    advancedExtensions: options.advancedExtensions,
    expectedTypeUrls: [...(options.expectedTypeUrls ?? [])],
    parameterBindings: [...(options.parameterBindings ?? [])],
    typeAliases: [...(options.typeAliases ?? [])],
    executionBehavior:
      options.executionBehavior ??
      create(ExecutionBehaviorSchema, {
        variableEvalMode: ExecutionBehavior_VariableEvaluationMode.PER_PLAN,
      }),
    namedLambdas: [...(options.namedLambdas ?? [])],
  };
}

export function planRoot(
  input: RelationNode,
  names: readonly string[],
  options: Omit<RootPlanRelation, "kind" | "input" | "names"> = {},
): RootPlanRelation {
  return {
    kind: "root",
    input,
    names: [...names],
    detachedExpressions: options.detachedExpressions?.map((item) => item),
    detachedRels: options.detachedRels?.map((item) => item),
  };
}

export function planRelation(
  input: RelationNode,
  options: Omit<PlainPlanRelation, "kind" | "input"> = {},
): PlainPlanRelation {
  return {
    kind: "relation",
    input,
    detachedExpressions: options.detachedExpressions?.map((item) => item),
    detachedRels: options.detachedRels?.map((item) => item),
  };
}

export function planFromRoots(
  roots: readonly PlanRootInput[],
  options: Omit<PlanOptions, "relations"> = {},
): PlanDocument {
  return createPlan({
    ...options,
    relations: roots.map(({ input, names, detachedExpressions, detachedRels }) =>
      planRoot(input, names, { detachedExpressions, detachedRels }),
    ),
  });
}

function planRelationToProto(relation: PlanRelation): ProtoPlanRel {
  if (relation.kind === "proto") return relation.value;
  const detachedExpressions = relation.detachedExpressions?.map(expressionToProto) ?? [];
  const detachedRels = relation.detachedRels?.map(relationToProto) ?? [];
  if (relation.kind === "relation") {
    return create(PlanRelSchema, {
      relType: { case: "rel", value: relationToProto(relation.input) },
      detachedExpressions,
      detachedRels,
    });
  }
  return create(PlanRelSchema, {
    relType: {
      case: "root",
      value: create(RelRootSchema, {
        input: relationToProto(relation.input),
        names: [...relation.names],
      }),
    },
    detachedExpressions,
    detachedRels,
  });
}

export function planToProto(plan: PlanDocument): ProtoPlan {
  return create(PlanSchema, {
    version: plan.version
      ? create(VersionSchema, {
          majorNumber: plan.version.major,
          minorNumber: plan.version.minor,
          patchNumber: plan.version.patch,
          gitHash: plan.version.gitHash,
          producer: plan.version.producer,
        })
      : undefined,
    relations: plan.relations.map(planRelationToProto),
    extensionUrns: [...(plan.extensionUrns ?? [])],
    extensions: [...(plan.extensions ?? [])],
    advancedExtensions: plan.advancedExtensions,
    expectedTypeUrls: [...(plan.expectedTypeUrls ?? [])],
    parameterBindings: [...(plan.parameterBindings ?? [])],
    typeAliases: [...(plan.typeAliases ?? [])],
    executionBehavior: plan.executionBehavior,
    namedLambdas: [...(plan.namedLambdas ?? [])],
  });
}

function planRelationFromProto(relation: ProtoPlanRel): PlanRelation {
  const detachedExpressions = relation.detachedExpressions.map(expressionFromProto);
  const detachedRels = relation.detachedRels.map(relationFromProto);
  if (relation.relType.case === "rel") {
    return {
      kind: "relation",
      input: relationFromProto(relation.relType.value),
      detachedExpressions,
      detachedRels,
    };
  }
  if (relation.relType.case === "root" && relation.relType.value.input) {
    return {
      kind: "root",
      input: relationFromProto(relation.relType.value.input),
      names: [...relation.relType.value.names],
      detachedExpressions,
      detachedRels,
    };
  }
  return { kind: "proto", value: relation };
}

export function planFromProto(plan: ProtoPlan): PlanDocument {
  return {
    version: plan.version
      ? {
          major: plan.version.majorNumber,
          minor: plan.version.minorNumber,
          patch: plan.version.patchNumber,
          ...(plan.version.gitHash === "" ? {} : { gitHash: plan.version.gitHash }),
          ...(plan.version.producer === "" ? {} : { producer: plan.version.producer }),
        }
      : undefined,
    relations: plan.relations.map(planRelationFromProto),
    extensionUrns: [...plan.extensionUrns],
    extensions: [...plan.extensions],
    advancedExtensions: plan.advancedExtensions,
    expectedTypeUrls: [...plan.expectedTypeUrls],
    parameterBindings: [...plan.parameterBindings],
    typeAliases: [...plan.typeAliases],
    executionBehavior: plan.executionBehavior,
    namedLambdas: [...plan.namedLambdas],
  };
}

export function encodePlan(plan: PlanDocument): Uint8Array {
  return toBinary(PlanSchema, planToProto(plan));
}

export function decodePlan(bytes: Uint8Array): PlanDocument {
  return planFromProto(fromBinary(PlanSchema, bytes, binaryReadOptions));
}

export function planToJson(plan: PlanDocument, options?: SubstraitJsonOptions): PlanJson {
  return toJson(PlanSchema, planToProto(plan), { registry: jsonRegistry(options) }) as PlanJson;
}

export function planFromJson(value: PlanJson | JsonValue, options?: SubstraitJsonOptions): PlanDocument {
  return planFromProto(fromJson(PlanSchema, value as JsonValue, { registry: jsonRegistry(options) }));
}

export function stringifyPlanJson(plan: PlanDocument, indent?: number, options?: SubstraitJsonOptions): string {
  return stringifyProtoJson(planToJson(plan, options) as JsonValue, indent);
}

export function parsePlanJson(json: string, options?: SubstraitJsonOptions): PlanDocument {
  return planFromJson(JSON.parse(json) as JsonValue, options);
}

export type { PlanJson, ProtoRel };
