import { create } from "@bufbuild/protobuf";
import {
  NamedStructSchema,
  TypeAliasSchema,
  Type_Nullability,
  Type_ParameterSchema,
  Type_StructSchema,
  TypeSchema,
  type NamedStruct as ProtoNamedStruct,
  type Type as ProtoType,
  type TypeAlias as ProtoTypeAlias,
  type Type_Parameter as ProtoTypeParameter,
} from "./proto/index.js";

export type Nullability = "unspecified" | "nullable" | "required";

export interface TypeOptions {
  nullability?: Nullability;
  typeVariationReference?: number;
}

export type PrimitiveTypeKind =
  | "bool" | "i8" | "i16" | "i32" | "i64" | "fp32" | "fp64"
  | "string" | "binary" | "date" | "intervalYear" | "uuid";

export interface PrimitiveType extends TypeOptions {
  kind: PrimitiveTypeKind;
}

export interface IntervalDayType extends TypeOptions {
  kind: "intervalDay";
  precision?: number;
}

export interface IntervalCompoundType extends TypeOptions {
  kind: "intervalCompound";
  precision: number;
}

export interface SizedType extends TypeOptions {
  kind: "fixedChar" | "varchar" | "fixedBinary";
  length: number;
}

export interface DecimalType extends TypeOptions {
  kind: "decimal";
  precision: number;
  scale: number;
}

export interface PrecisionType extends TypeOptions {
  kind: "precisionTime" | "precisionTimestamp" | "precisionTimestampTz";
  precision: number;
}

export interface StructType extends TypeOptions {
  kind: "struct";
  types: readonly SubstraitType[];
}

export interface ListType extends TypeOptions {
  kind: "list";
  valueType: SubstraitType;
}

export interface MapType extends TypeOptions {
  kind: "map";
  keyType: SubstraitType;
  valueType: SubstraitType;
}

export interface FunctionType {
  kind: "func";
  parameterTypes: readonly SubstraitType[];
  returnType: SubstraitType;
  nullability?: Nullability;
}

export interface UnboundType {
  kind: "unbound";
}

export type TypeParameter =
  | { kind: "null" }
  | { kind: "dataType"; value: SubstraitType }
  | { kind: "boolean"; value: boolean }
  | { kind: "integer"; value: bigint }
  | { kind: "enum" | "string"; value: string }
  | { kind: "proto"; value: ProtoTypeParameter };

export interface UserDefinedType extends TypeOptions {
  kind: "userDefined";
  typeReference: number;
  typeParameters: readonly TypeParameter[];
}

export interface TypeAliasReference {
  kind: "alias";
  typeAliasReference: number;
  nullability?: Nullability;
}

export interface OpaqueType {
  kind: "proto";
  value: ProtoType;
}

/** Every Type.kind variant in the pinned Substrait type schema. */
export type SubstraitType =
  | PrimitiveType
  | IntervalDayType
  | IntervalCompoundType
  | SizedType
  | DecimalType
  | PrecisionType
  | StructType
  | ListType
  | MapType
  | FunctionType
  | UnboundType
  | UserDefinedType
  | TypeAliasReference
  | OpaqueType;

export interface NamedField {
  name: string;
  type: SubstraitType;
}

export interface NamedStructNode {
  fields: readonly NamedField[];
  /** The complete depth-first names list, including nested struct fields. */
  names?: readonly string[];
  /** Preserves a missing struct from an incomplete protobuf message. */
  structPresent?: boolean;
}

export interface TypeAliasNode {
  typeAliasAnchor: number;
  type?: SubstraitType;
}

export type NamedStructWire = ProtoNamedStruct;

const nullabilityToProto: Record<Nullability, Type_Nullability> = {
  unspecified: Type_Nullability.UNSPECIFIED,
  nullable: Type_Nullability.NULLABLE,
  required: Type_Nullability.REQUIRED,
};

function toProtoNullability(value: Nullability | undefined): Type_Nullability {
  return nullabilityToProto[value ?? "required"];
}

function fromProtoNullability(value: Type_Nullability): Nullability {
  switch (value) {
    case Type_Nullability.NULLABLE: return "nullable";
    case Type_Nullability.REQUIRED: return "required";
    default: return "unspecified";
  }
}

function typeOptionsToProto(type: TypeOptions) {
  return {
    nullability: toProtoNullability(type.nullability),
    typeVariationReference: type.typeVariationReference ?? 0,
  };
}

function primitiveType(kind: PrimitiveTypeKind, value: TypeOptions): PrimitiveType {
  return {
    kind,
    nullability: value.nullability,
    typeVariationReference: value.typeVariationReference,
  };
}

function oneofType(caseName: string, value: unknown): ProtoType {
  return create(TypeSchema, {
    kind: { case: caseName, value } as never,
  });
}

export function typeToProto(type: SubstraitType): ProtoType {
  if (type.kind === "proto") return type.value;
  if (type.kind === "func") return oneofType("func", {
    parameterTypes: type.parameterTypes.map(typeToProto),
    returnType: typeToProto(type.returnType),
    nullability: toProtoNullability(type.nullability),
  });
  if (type.kind === "unbound") return oneofType("unbound", {});
  if (type.kind === "alias") return oneofType("alias", {
    typeAliasReference: type.typeAliasReference,
    nullability: toProtoNullability(type.nullability),
  });
  const options = typeOptionsToProto(type);
  switch (type.kind) {
    case "bool": return oneofType("bool", options);
    case "i8": return oneofType("i8", options);
    case "i16": return oneofType("i16", options);
    case "i32": return oneofType("i32", options);
    case "i64": return oneofType("i64", options);
    case "fp32": return oneofType("fp32", options);
    case "fp64": return oneofType("fp64", options);
    case "string": return oneofType("string", options);
    case "binary": return oneofType("binary", options);
    case "date": return oneofType("date", options);
    case "intervalYear": return oneofType("intervalYear", options);
    case "intervalDay": return oneofType("intervalDay", { ...options, precision: type.precision });
    case "intervalCompound": return oneofType("intervalCompound", { ...options, precision: type.precision });
    case "uuid": return oneofType("uuid", options);
    case "fixedChar": return oneofType("fixedChar", { ...options, length: type.length });
    case "varchar": return oneofType("varchar", { ...options, length: type.length });
    case "fixedBinary": return oneofType("fixedBinary", { ...options, length: type.length });
    case "decimal": return oneofType("decimal", { ...options, precision: type.precision, scale: type.scale });
    case "precisionTime": return oneofType("precisionTime", { ...options, precision: type.precision });
    case "precisionTimestamp": return oneofType("precisionTimestamp", { ...options, precision: type.precision });
    case "precisionTimestampTz": return oneofType("precisionTimestampTz", { ...options, precision: type.precision });
    case "struct":
      return oneofType("struct", create(Type_StructSchema, {
        ...options,
        types: type.types.map(typeToProto),
      }));
    case "list": return oneofType("list", { ...options, type: typeToProto(type.valueType) });
    case "map": return oneofType("map", {
      ...options,
      key: typeToProto(type.keyType),
      value: typeToProto(type.valueType),
    });
    case "userDefined": return oneofType("userDefined", {
      typeReference: type.typeReference,
      ...options,
      typeParameters: type.typeParameters.map(typeParameterToProto),
    });
  }
}

function typeParameterToProto(parameter: TypeParameter): ProtoTypeParameter {
  if (parameter.kind === "proto") return parameter.value;
  switch (parameter.kind) {
    case "null": return create(Type_ParameterSchema, { parameter: { case: "null", value: {} } });
    case "dataType": return create(Type_ParameterSchema, { parameter: { case: "dataType", value: typeToProto(parameter.value) } });
    case "boolean": return create(Type_ParameterSchema, { parameter: { case: "boolean", value: parameter.value } });
    case "integer": return create(Type_ParameterSchema, { parameter: { case: "integer", value: parameter.value } });
    case "enum": return create(Type_ParameterSchema, { parameter: { case: "enum", value: parameter.value } });
    case "string": return create(Type_ParameterSchema, { parameter: { case: "string", value: parameter.value } });
  }
}

function typeParameterFromProto(parameter: ProtoTypeParameter): TypeParameter {
  switch (parameter.parameter.case) {
    case "null": return { kind: "null" };
    case "dataType": return { kind: "dataType", value: typeFromProto(parameter.parameter.value) };
    case "boolean": return { kind: "boolean", value: parameter.parameter.value };
    case "integer": return { kind: "integer", value: parameter.parameter.value };
    case "enum": return { kind: "enum", value: parameter.parameter.value };
    case "string": return { kind: "string", value: parameter.parameter.value };
    default: return { kind: "proto", value: parameter };
  }
}

export function typeFromProto(type: ProtoType): SubstraitType {
  const kind = type.kind;
  if (kind.case === undefined) return { kind: "proto", value: type };
  if (kind.case === "struct") {
    return {
      kind: "struct",
      types: kind.value.types.map(typeFromProto),
      nullability: fromProtoNullability(kind.value.nullability),
      typeVariationReference: kind.value.typeVariationReference,
    };
  }
  if (kind.case === "list") {
    if (!kind.value.type) return { kind: "proto", value: type };
    return {
      kind: "list",
      valueType: typeFromProto(kind.value.type),
      nullability: fromProtoNullability(kind.value.nullability),
      typeVariationReference: kind.value.typeVariationReference,
    };
  }
  if (kind.case === "map") {
    if (!kind.value.key || !kind.value.value) return { kind: "proto", value: type };
    return {
      kind: "map",
      keyType: typeFromProto(kind.value.key),
      valueType: typeFromProto(kind.value.value),
      nullability: fromProtoNullability(kind.value.nullability),
      typeVariationReference: kind.value.typeVariationReference,
    };
  }
  if (kind.case === "func") {
    if (!kind.value.returnType) return { kind: "proto", value: type };
    return {
      kind: "func",
      parameterTypes: kind.value.parameterTypes.map(typeFromProto),
      returnType: typeFromProto(kind.value.returnType),
      nullability: fromProtoNullability(kind.value.nullability),
    };
  }
  if (kind.case === "unbound") return { kind: "unbound" };
  if (kind.case === "userDefined") {
    return {
      kind: "userDefined",
      typeReference: kind.value.typeReference,
      typeVariationReference: kind.value.typeVariationReference,
      nullability: fromProtoNullability(kind.value.nullability),
      typeParameters: kind.value.typeParameters.map(typeParameterFromProto),
    };
  }
  if (kind.case === "alias") {
    return {
      kind: "alias",
      typeAliasReference: kind.value.typeAliasReference,
      nullability: fromProtoNullability(kind.value.nullability),
    };
  }

  const value = kind.value as { nullability: Type_Nullability; typeVariationReference: number; length?: number; precision?: number; scale?: number };
  const options = {
    nullability: fromProtoNullability(value.nullability),
    typeVariationReference: value.typeVariationReference,
  };
  switch (kind.case) {
    case "bool": return primitiveType("bool", options);
    case "i8": return primitiveType("i8", options);
    case "i16": return primitiveType("i16", options);
    case "i32": return primitiveType("i32", options);
    case "i64": return primitiveType("i64", options);
    case "fp32": return primitiveType("fp32", options);
    case "fp64": return primitiveType("fp64", options);
    case "string": return primitiveType("string", options);
    case "binary": return primitiveType("binary", options);
    case "date": return primitiveType("date", options);
    case "intervalYear": return primitiveType("intervalYear", options);
    case "intervalDay": return { kind: "intervalDay", precision: (value as { precision?: number }).precision, ...options };
    case "intervalCompound": return { kind: "intervalCompound", precision: (value as { precision: number }).precision, ...options };
    case "uuid": return primitiveType("uuid", options);
    case "fixedChar": return { kind: "fixedChar", length: value.length as number, ...options };
    case "varchar": return { kind: "varchar", length: value.length as number, ...options };
    case "fixedBinary": return { kind: "fixedBinary", length: value.length as number, ...options };
    case "decimal": return { kind: "decimal", precision: value.precision as number, scale: value.scale as number, ...options };
    case "precisionTime": return { kind: "precisionTime", precision: value.precision as number, ...options };
    case "precisionTimestamp": return { kind: "precisionTimestamp", precision: value.precision as number, ...options };
    case "precisionTimestampTz": return { kind: "precisionTimestampTz", precision: value.precision as number, ...options };
    default: return { kind: "proto", value: type };
  }
}

export function typeAliasToProto(alias: TypeAliasNode): ProtoTypeAlias {
  return create(TypeAliasSchema, {
    typeAliasAnchor: alias.typeAliasAnchor,
    type: alias.type ? typeToProto(alias.type) : undefined,
  });
}

export function typeAliasFromProto(alias: ProtoTypeAlias): TypeAliasNode {
  return {
    typeAliasAnchor: alias.typeAliasAnchor,
    type: alias.type ? typeFromProto(alias.type) : undefined,
  };
}

function nestedNamedFieldCount(type: ProtoType): number {
  const kind = type.kind;
  switch (kind.case) {
    case "struct":
      return kind.value.types.reduce(
        (count, child) => count + 1 + nestedNamedFieldCount(child),
        0,
      );
    case "list":
      return kind.value.type ? nestedNamedFieldCount(kind.value.type) : 0;
    case "map":
      return (kind.value.key ? nestedNamedFieldCount(kind.value.key) : 0)
        + (kind.value.value ? nestedNamedFieldCount(kind.value.value) : 0);
    default:
      return 0;
  }
}

export function namedStruct(
  fields: readonly NamedField[],
  options: { names?: readonly string[] } = {},
): NamedStructNode {
  return {
    fields: fields.map((field) => ({ ...field })),
    ...(options.names === undefined ? {} : { names: [...options.names] }),
  };
}

export function namedStructToProto(schema: NamedStructNode): ProtoNamedStruct {
  return create(NamedStructSchema, {
    names: [...(schema.names ?? schema.fields.map((field) => field.name))],
    struct: schema.structPresent === false
      ? undefined
      : create(Type_StructSchema, {
          nullability: Type_Nullability.REQUIRED,
          types: schema.fields.map((field) => typeToProto(field.type)),
        }),
  });
}

export function namedStructFromProto(schema: ProtoNamedStruct): NamedStructNode {
  const types = schema.struct?.types ?? [];
  let nameIndex = 0;
  const fields = types.map((type, index) => {
    const field = {
      name: schema.names[nameIndex] ?? `field${index}`,
      type: typeFromProto(type),
    };
    nameIndex += 1 + nestedNamedFieldCount(type);
    return field;
  });
  return {
    names: [...schema.names],
    structPresent: schema.struct !== undefined,
    fields,
  };
}

export const booleanType = (nullability: Nullability = "required"): SubstraitType => ({ kind: "bool", nullability });
export const i8Type = (nullability: Nullability = "required"): SubstraitType => ({ kind: "i8", nullability });
export const i16Type = (nullability: Nullability = "required"): SubstraitType => ({ kind: "i16", nullability });
export const i32Type = (nullability: Nullability = "required"): SubstraitType => ({ kind: "i32", nullability });
export const i64Type = (nullability: Nullability = "required"): SubstraitType => ({ kind: "i64", nullability });
export const fp32Type = (nullability: Nullability = "required"): SubstraitType => ({ kind: "fp32", nullability });
export const fp64Type = (nullability: Nullability = "required"): SubstraitType => ({ kind: "fp64", nullability });
export const stringType = (nullability: Nullability = "required"): SubstraitType => ({ kind: "string", nullability });
export const binaryType = (nullability: Nullability = "required"): SubstraitType => ({ kind: "binary", nullability });
export const dateType = (nullability: Nullability = "required"): SubstraitType => ({ kind: "date", nullability });
export const intervalYearType = (nullability: Nullability = "required"): SubstraitType => ({ kind: "intervalYear", nullability });
export const intervalDayType = (precision?: number, nullability: Nullability = "required"): SubstraitType => ({ kind: "intervalDay", precision, nullability });
export const intervalCompoundType = (precision: number, nullability: Nullability = "required"): SubstraitType => ({ kind: "intervalCompound", precision, nullability });
export const uuidType = (nullability: Nullability = "required"): SubstraitType => ({ kind: "uuid", nullability });
export const fixedCharType = (length: number, nullability: Nullability = "required"): SubstraitType => ({ kind: "fixedChar", length, nullability });
export const varcharType = (length: number, nullability: Nullability = "required"): SubstraitType => ({ kind: "varchar", length, nullability });
export const fixedBinaryType = (length: number, nullability: Nullability = "required"): SubstraitType => ({ kind: "fixedBinary", length, nullability });
export const decimalType = (precision: number, scale: number, nullability: Nullability = "required"): SubstraitType => ({ kind: "decimal", precision, scale, nullability });
export const precisionTimeType = (precision: number, nullability: Nullability = "required"): SubstraitType => ({ kind: "precisionTime", precision, nullability });
export const precisionTimestampType = (precision: number, nullability: Nullability = "required"): SubstraitType => ({ kind: "precisionTimestamp", precision, nullability });
export const precisionTimestampTzType = (precision: number, nullability: Nullability = "required"): SubstraitType => ({ kind: "precisionTimestampTz", precision, nullability });
export const unboundType = (): SubstraitType => ({ kind: "unbound" });

export function structType(types: readonly SubstraitType[], options: TypeOptions = {}): StructType {
  return { kind: "struct", types: [...types], ...options };
}

export function listType(valueType: SubstraitType, options: TypeOptions = {}): ListType {
  return { kind: "list", valueType, ...options };
}

export function mapType(keyType: SubstraitType, valueType: SubstraitType, options: TypeOptions = {}): MapType {
  return { kind: "map", keyType, valueType, ...options };
}

export function funcType(
  parameterTypes: readonly SubstraitType[],
  returnType: SubstraitType,
  nullability: Nullability = "required",
): FunctionType {
  return { kind: "func", parameterTypes: [...parameterTypes], returnType, nullability };
}

export function userDefinedType(
  typeReference: number,
  typeParameters: readonly TypeParameter[] = [],
  options: TypeOptions = {},
): UserDefinedType {
  return { kind: "userDefined", typeReference, typeParameters: [...typeParameters], ...options };
}

export function typeAliasReference(
  typeAliasReference: number,
  nullability: Nullability,
): TypeAliasReference {
  return { kind: "alias", typeAliasReference, nullability };
}
