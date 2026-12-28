import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { create } from "@bufbuild/protobuf";
import {
  Proto,
  SUBSTRAIT_SPEC_VERSION,
  aggregate,
  aggregateMeasure,
  assertValidPlan,
  binaryType,
  booleanType,
  cross,
  createPlan,
  createExtendedExpression,
  dateType,
  decodeExtendedExpression,
  decimalType,
  fixedBinaryType,
  fixedCharType,
  decodePlan,
  emptyRelCommon,
  encodeExtendedExpression,
  encodePlan,
  expressionFromProto,
  expressionReference,
  expressionToProto,
  extendedExpressionFromJson,
  extendedExpressionFromProto,
  extendedExpressionToJson,
  extendedExpressionToProto,
  fetch,
  fieldReference,
  filter,
  fp32Type,
  fp64Type,
  funcType,
  i8Type,
  i16Type,
  i32Type,
  i64Type,
  intervalCompoundType,
  intervalDayType,
  intervalYearType,
  join,
  listType,
  literalBoolean,
  literalFP32,
  literalFP64,
  literalI8,
  literalI16,
  literalI32,
  literalI64,
  literalNull,
  literalString,
  measureReference,
  mapType,
  namedStruct,
  namedStructFromProto,
  namedTableRead,
  namedStructToProto,
  parsePlanJson,
  planFromJson,
  planFromProto,
  planFromRoots,
  projectNamed,
  planRelation,
  planRoot,
  planToJson,
  planToProto,
  parseExtendedExpressionJson,
  project,
  relationFromProto,
  relationToProto,
  scalarFunction,
  setOperation,
  sort,
  sortField,
  stringType,
  stringifyPlanJson,
  stringifyExtendedExpressionJson,
  structType,
  typeAliasFromProto,
  typeAliasReference,
  typeAliasToProto,
  typeFromProto,
  typeToProto,
  unboundType,
  userDefinedType,
  uuidType,
  varcharType,
  precisionTimeType,
  precisionTimestampType,
  precisionTimestampTzType,
  validatePlan,
  wireExpression,
  wireRelation,
} from "../dist/index.js";

const schema = namedStruct([
  { name: "id", type: i64Type() },
  { name: "label", type: stringType("nullable") },
]);
const read = namedTableRead(["analytics", "events"], schema);

describe("type model and protobuf conversion", () => {
  it("builds and converts common scalar and nested types", () => {
    const types = [
      booleanType(), i8Type(), i16Type(), i32Type("nullable"), i64Type(),
      fp32Type(), fp64Type(), stringType(), binaryType(), dateType(),
      structType([i32Type(), stringType()]),
      listType(i64Type(), { nullability: "nullable" }),
      mapType(stringType(), i32Type()),
      intervalYearType(), intervalDayType(6), intervalCompoundType(9), uuidType(),
      fixedCharType(8), varcharType(64), fixedBinaryType(16), decimalType(20, 4),
      precisionTimeType(3), precisionTimestampType(6), precisionTimestampTzType(9),
      funcType([i32Type(), stringType("nullable")], i64Type("nullable")),
      unboundType(),
      userDefinedType(12, [
        { kind: "null" }, { kind: "dataType", value: listType(i32Type()) },
        { kind: "boolean", value: true }, { kind: "integer", value: 7n },
        { kind: "enum", value: "mode" }, { kind: "string", value: "detail" },
      ]),
      typeAliasReference(6, "nullable"),
    ];
    for (const type of types) {
      const wire = typeToProto(type);
      assert.equal(typeFromProto(wire).kind, type.kind);
      assert.notEqual(wire.kind.case, undefined);
    }
    assert.equal(typeFromProto(typeToProto(booleanType("unspecified"))).nullability, "unspecified");
    assert.equal(typeFromProto(typeToProto(intervalCompoundType(undefined))).precision, 0);
    const opaqueParameter = create(Proto.Type_ParameterSchema);
    const parameterized = userDefinedType(13, [{ kind: "proto", value: opaqueParameter }]);
    assert.equal(typeFromProto(typeToProto(parameterized)).typeParameters[0].kind, "proto");
    const functionWithoutReturn = create(Proto.TypeSchema, {
      kind: { case: "func", value: create(Proto.Type_FuncSchema) },
    });
    assert.equal(typeFromProto(functionWithoutReturn).kind, "proto");
    const futureType = create(Proto.TypeSchema);
    futureType.kind = { case: "futureType", value: {} };
    assert.equal(typeFromProto(futureType).kind, "proto");
    assert.equal(typeToProto(booleanType("unspecified")).kind.value.nullability, Proto.Type_Nullability.UNSPECIFIED);
    assert.equal(typeToProto(i32Type("nullable")).kind.value.nullability, Proto.Type_Nullability.NULLABLE);
    assert.equal(typeToProto(i64Type()).kind.value.typeVariationReference, 0);
    assert.equal(typeFromProto(typeToProto(dateType())).kind, "date");
  });

  it("preserves unsupported and incomplete wire types", () => {
    const empty = create(Proto.TypeSchema);
    assert.deepEqual(typeFromProto(empty), { kind: "proto", value: empty });
    const listWithoutValue = create(Proto.TypeSchema, {
      kind: { case: "list", value: create(Proto.Type_ListSchema) },
    });
    const mapWithoutSides = create(Proto.TypeSchema, {
      kind: { case: "map", value: create(Proto.Type_MapSchema) },
    });
    const unbound = create(Proto.TypeSchema, {
      kind: { case: "unbound", value: create(Proto.Type_UnboundSchema) },
    });
    assert.equal(typeFromProto(listWithoutValue).kind, "proto");
    assert.equal(typeFromProto(mapWithoutSides).kind, "proto");
    assert.equal(typeFromProto(unbound).kind, "unbound");
    assert.equal(typeToProto(ProtoTypeOpaque()).kind.case, undefined);
  });

  it("stores named schema names in depth first order", () => {
    const flat = namedStructToProto(schema);
    assert.deepEqual(flat.names, ["id", "label"]);
    assert.deepEqual(namedStructFromProto(flat).names, ["id", "label"]);
    const nested = namedStruct([{ name: "parent", type: structType([stringType()]) }], {
      names: ["parent", "child"],
    });
    assert.deepEqual(namedStructToProto(nested).names, ["parent", "child"]);
    assert.deepEqual(namedStructToProto(namedStruct([])).names, []);
    const noStruct = create(Proto.NamedStructSchema, { names: ["missing"] });
    assert.deepEqual(namedStructFromProto(noStruct).fields, []);
    assert.equal(namedStructToProto(namedStructFromProto(noStruct)).struct, undefined);
    const missingName = create(Proto.NamedStructSchema, {
      struct: create(Proto.Type_StructSchema, { types: [typeToProto(i32Type())] }),
    });
    assert.equal(namedStructFromProto(missingName).fields[0].name, "field0");
  });

  it("decodes nested schema names in depth first order", () => {
    const nested = namedStruct([
      {
        name: "lookup",
        type: mapType(
          structType([stringType()]),
          listType(structType([
            i32Type(),
            mapType(stringType(), structType([booleanType()])),
          ])),
        ),
      },
      { name: "tail", type: i64Type() },
    ], {
      names: ["lookup", "key", "value", "detail", "leaf", "tail"],
    });
    const wire = namedStructToProto(nested);
    const restored = namedStructFromProto(wire);

    assert.deepEqual(restored.names, ["lookup", "key", "value", "detail", "leaf", "tail"]);
    assert.deepEqual(restored.fields.map((field) => field.name), ["lookup", "tail"]);
    assert.deepEqual(namedStructToProto(restored).names, wire.names);
  });

  it("converts type aliases with and without their aliased type", () => {
    const alias = { typeAliasAnchor: 5, type: decimalType(12, 3) };
    assert.deepEqual(typeAliasFromProto(typeAliasToProto(alias)), {
      typeAliasAnchor: 5,
      type: { kind: "decimal", precision: 12, scale: 3, nullability: "required", typeVariationReference: 0 },
    });
    const incomplete = create(Proto.TypeAliasSchema, { typeAliasAnchor: 8 });
    assert.deepEqual(typeAliasFromProto(incomplete), { typeAliasAnchor: 8, type: undefined });
    assert.equal(typeAliasToProto({ typeAliasAnchor: 9 }).type, undefined);
  });
});

describe("expression model and protobuf conversion", () => {
  it("builds common references, literals, nulls, and scalar functions", () => {
    const expressions = [
      fieldReference(0), literalBoolean(true), literalI8(-8), literalI16(16),
      literalI32(32, true), literalI64(64n), literalFP32(1.5),
      literalFP64(2.5, true), literalString("text"), literalNull(i32Type()),
      scalarFunction(7, [fieldReference(1), literalI32(3)], i64Type()),
    ];
    for (const expression of expressions) {
      const wire = expressionToProto(expression);
      assert.notEqual(wire.rexType.case, undefined);
      assert.notEqual(expressionFromProto(wire).kind, undefined);
    }
    assert.equal(expressionToProto(fieldReference(0)).rexType.case, "selection");
    assert.equal(expressionToProto(literalI64(4n)).rexType.value.literalType.case, "i64");
    assert.equal(expressionToProto(literalNull(stringType())).rexType.value.literalType.case, "null");
    assert.equal(expressionToProto(scalarFunction(1, [], i32Type())).rexType.value.functionReference, 1);
    assert.equal(expressionToProto({ kind: "literal", literalType: "i32", value: 1 }).rexType.value.literalType.value, 1);
    const typedLiteral = create(Proto.ExpressionSchema, {
      rexType: {
        case: "literal",
        value: create(Proto.Expression_LiteralSchema, {
          literalType: { case: "i32", value: 41 }, nullable: true, typeVariationReference: 7,
        }),
      },
    });
    const restoredLiteral = expressionFromProto(typedLiteral);
    assert.equal(restoredLiteral.typeVariationReference, 7);
    assert.deepEqual(expressionToProto(restoredLiteral), typedLiteral);
  });

  it("checks numeric bounds and function anchors", () => {
    assert.throws(() => fieldReference(-1), RangeError);
    assert.throws(() => fieldReference(2_147_483_648), RangeError);
    assert.throws(() => literalI8(128), RangeError);
    assert.throws(() => literalI16(-32_769), RangeError);
    assert.throws(() => literalI32(2_147_483_648), RangeError);
    assert.throws(() => literalI64(1n << 63n), RangeError);
    assert.throws(() => expressionToProto(literalI32(1, false, -1)), RangeError);
    assert.throws(() => scalarFunction(-1, [], i32Type()), RangeError);
    assert.doesNotThrow(() => scalarFunction(4_294_967_295, [], i32Type()));
    assert.doesNotThrow(() => literalI64(-(1n << 63n)));
  });

  it("preserves expression variants by their schema discriminator", () => {
    const empty = create(Proto.ExpressionSchema);
    const incompleteSelection = create(Proto.ExpressionSchema, {
      rexType: { case: "selection", value: create(Proto.Expression_FieldReferenceSchema) },
    });
    const maskedSelection = create(Proto.ExpressionSchema, {
      rexType: {
        case: "selection",
        value: create(Proto.Expression_FieldReferenceSchema, {
          referenceType: {
            case: "maskedReference",
            value: create(Proto.Expression_MaskExpressionSchema),
          },
          rootType: { case: "rootReference", value: {} },
        }),
      },
    });
    const nestedSelection = create(Proto.ExpressionSchema, {
      rexType: {
        case: "selection",
        value: create(Proto.Expression_FieldReferenceSchema, {
          referenceType: {
            case: "directReference",
            value: create(Proto.Expression_ReferenceSegmentSchema, {
              referenceType: {
                case: "structField",
                value: create(Proto.Expression_ReferenceSegment_StructFieldSchema, {
                  field: 1,
                  child: create(Proto.Expression_ReferenceSegmentSchema, {
                    referenceType: {
                      case: "listElement",
                      value: create(Proto.Expression_ReferenceSegment_ListElementSchema, { offset: 0 }),
                    },
                  }),
                }),
              },
            }),
          },
          rootType: { case: "rootReference", value: {} },
        }),
      },
    });
    const missingOutput = create(Proto.ExpressionSchema, {
      rexType: {
        case: "scalarFunction",
        value: create(Proto.Expression_ScalarFunctionSchema, { functionReference: 9 }),
      },
    });
    const enumArgument = create(Proto.ExpressionSchema, {
      rexType: {
        case: "scalarFunction",
        value: create(Proto.Expression_ScalarFunctionSchema, {
          functionReference: 9,
          outputType: typeToProto(i32Type()),
          arguments: [create(Proto.FunctionArgumentSchema, { argType: { case: "enum", value: "mode" } })],
        }),
      },
    });
    const withOption = create(Proto.ExpressionSchema, {
      rexType: {
        case: "scalarFunction",
        value: create(Proto.Expression_ScalarFunctionSchema, {
          functionReference: 9,
          outputType: typeToProto(i32Type()),
          options: [create(Proto.FunctionOptionSchema, { name: "rounding" })],
        }),
      },
    });
    const unsupportedLiteral = create(Proto.ExpressionSchema, {
      rexType: {
        case: "literal",
        value: create(Proto.Expression_LiteralSchema, {
          literalType: { case: "binary", value: new Uint8Array([1, 2]) },
        }),
      },
    });
    assert.equal(expressionFromProto(empty).kind, "proto");
    for (const [expression, kind] of [
      [incompleteSelection, "wire:selection"],
      [maskedSelection, "wire:selection"],
      [nestedSelection, "wire:selection"],
      [missingOutput, "wire:scalarFunction"],
      [enumArgument, "wire:scalarFunction"],
      [withOption, "wire:scalarFunction"],
      [unsupportedLiteral, "wire:literal"],
    ]) assert.equal(expressionFromProto(expression).kind, kind);
    assert.equal(expressionToProto({ kind: "proto", value: empty }), empty);
  });

  it("round trips every expression oneof variant", () => {
    const cases = [
      ["literal", "Expression_LiteralSchema"],
      ["selection", "Expression_FieldReferenceSchema"],
      ["scalarFunction", "Expression_ScalarFunctionSchema"],
      ["windowFunction", "Expression_WindowFunctionSchema"],
      ["ifThen", "Expression_IfThenSchema"],
      ["switchExpression", "Expression_SwitchExpressionSchema"],
      ["singularOrList", "Expression_SingularOrListSchema"],
      ["multiOrList", "Expression_MultiOrListSchema"],
      ["cast", "Expression_CastSchema"],
      ["subquery", "Expression_SubquerySchema"],
      ["nested", "Expression_NestedSchema"],
      ["dynamicParameter", "DynamicParameterSchema"],
      ["lambda", "Expression_LambdaSchema"],
      ["lambdaInvocation", "Expression_LambdaInvocationSchema"],
      ["executionContextVariable", "Expression_ExecutionContextVariableSchema"],
      ["detachedExpressionOrdinal", undefined],
      ["namedLambdaReference", "Expression_NamedLambdaReferenceSchema"],
    ];
    for (const [caseName, schemaName] of cases) {
      const value = schemaName ? create(Proto[schemaName]) : 2;
      const wire = create(Proto.ExpressionSchema, { rexType: { case: caseName, value } });
      const modeled = expressionFromProto(wire);
      assert.equal(modeled.kind, `wire:${caseName}`);
      assert.deepEqual(expressionToProto(modeled), wire);
    }
  });

  it("constructs typed schema variants directly", () => {
    const expression = wireExpression("cast", create(Proto.Expression_CastSchema));
    const relation = wireRelation("topN", create(Proto.TopNRelSchema));
    assert.equal(expressionToProto(expression).rexType.case, "cast");
    assert.equal(relationToProto(relation).relType.case, "topN");
  });
});

describe("extended expression documents", () => {
  it("converts references, detached trees, metadata, binary, and JSON", () => {
    const measure = create(Proto.AggregateFunctionSchema, {
      functionReference: 7,
      outputType: typeToProto(i64Type()),
    });
    const expression = createExtendedExpression({
      extensionUrns: [create(Proto.SimpleExtensionURNSchema, { urn: "urn:example" })],
      extensions: [create(Proto.SimpleExtensionDeclarationSchema)],
      referredExpressions: [
        expressionReference(literalI32(5), ["answer"]),
        measureReference(measure, ["total"]),
      ],
      baseSchema: schema,
      advancedExtensions: create(Proto.AdvancedExtensionSchema),
      expectedTypeUrls: ["types.example/Any"],
      detachedExpressions: [literalString("detached")],
      detachedRelations: [read],
    });
    const wire = extendedExpressionToProto(expression);
    assert.deepEqual(wire.referredExpr.map((reference) => reference.exprType.case), ["expression", "measure"]);
    assert.deepEqual(extendedExpressionToJson(decodeExtendedExpression(encodeExtendedExpression(expression))), extendedExpressionToJson(expression));

    const json = stringifyExtendedExpressionJson(expression, 2);
    assert.deepEqual(extendedExpressionToJson(parseExtendedExpressionJson(json)), extendedExpressionToJson(expression));
    assert.deepEqual(extendedExpressionToJson(extendedExpressionFromJson(extendedExpressionToJson(expression))), extendedExpressionToJson(expression));
    assert.throws(() => parseExtendedExpressionJson("{"));

    const defaults = createExtendedExpression();
    assert.deepEqual(extendedExpressionToProto(defaults).expectedTypeUrls, []);
    const versioned = createExtendedExpression({
      version: { major: 0, minor: 109, patch: 1, gitHash: "b".repeat(40), producer: "fixture" },
    });
    assert.deepEqual(decodeExtendedExpression(encodeExtendedExpression(versioned)).version, versioned.version);

    const noVersion = extendedExpressionToProto({ referredExpressions: [] });
    assert.equal(noVersion.version, undefined);
    assert.deepEqual(extendedExpressionFromProto(create(Proto.ExtendedExpressionSchema, {
      version: create(Proto.VersionSchema),
    })).version, { major: 0, minor: 0, patch: 0 });
    const emptyReference = create(Proto.ExpressionReferenceSchema, { outputNames: ["missing"] });
    const restored = extendedExpressionFromProto(create(Proto.ExtendedExpressionSchema, { referredExpr: [emptyReference] }));
    assert.equal(restored.version, undefined);
    assert.equal(restored.referredExpressions[0].kind, "proto");
    assert.deepEqual(extendedExpressionToProto({ referredExpressions: [{ kind: "proto", value: emptyReference }] }).referredExpr, [emptyReference]);
  });
});

describe("relation model and protobuf conversion", () => {
  it("builds and converts all supported logical relation variants", () => {
    const condition = literalBoolean(true);
    const aggregation = create(Proto.AggregateFunctionSchema, {
      functionReference: 3,
      outputType: typeToProto(i64Type()),
    });
    const relations = [
      read,
      filter(read, condition),
      project(read, [fieldReference(0), literalString("x")]),
      fetch(read),
      fetch(read, { offset: literalI64(2n), count: literalI64(5n) }),
      join(read, read, condition),
      join(read, read, condition, "left", { postJoinFilter: literalBoolean(false) }),
      cross(read, read),
      sort(read, [sortField(fieldReference(0), "descending-null-last")]),
      aggregate(read, {
        groupings: [[0]],
        groupingExpressions: [fieldReference(0)],
        measures: [aggregateMeasure(aggregation, literalBoolean(true))],
      }),
      aggregate(read, { groupings: [[]], measures: [aggregateMeasure(aggregation)] }),
      setOperation([read, read], "union-all"),
    ];
    const expected = ["read", "filter", "project", "fetch", "fetch", "join", "join", "cross", "sort", "aggregate", "aggregate", "set"];
    relations.forEach((relation, index) => {
      const wire = relationToProto(relation);
      assert.equal(wire.relType.case, expected[index]);
      assert.equal(relationFromProto(wire).kind, expected[index]);
    });
    assert.equal(relationToProto(setOperation([read, read], "minus-primary-all")).relType.value.op, Proto.SetRel_SetOp.MINUS_PRIMARY_ALL);
    assert.equal(relationToProto(join(read, read, condition, "right-mark")).relType.value.type, Proto.JoinRel_JoinType.RIGHT_MARK);
    assert.equal(relationToProto({ kind: "join", left: read, right: read, condition }).relType.value.type, Proto.JoinRel_JoinType.INNER);
    const invalidDirection = create(Proto.SortFieldSchema, {
      expr: expressionToProto(fieldReference(0)),
      sortKind: { case: "direction", value: 99 },
    });
    assert.equal(relationFromProto(relationToProto(sort(read, [{ kind: "proto", value: invalidDirection }]))).kind, "sort");
  });

  it("preserves common metadata and named table extensions", () => {
    assert.equal(emptyRelCommon().$typeName, "substrait.RelCommon");
    const common = create(Proto.RelCommonSchema, { relAnchor: 5 });
    const ext = create(Proto.AdvancedExtensionSchema);
    const tableExt = namedTableRead(["t"], schema, { common, advancedExtension: ext, tableAdvancedExtension: ext });
    const decoded = relationFromProto(relationToProto(tableExt));
    assert.equal(decoded.kind, "read");
    assert.equal(decoded.common.relAnchor, 5);
    assert.equal(decoded.tableAdvancedExtension.$typeName, "substrait.extensions.AdvancedExtension");
  });

  it("retains incomplete known relations and sort fields as wire messages", () => {
    const emptyRel = create(Proto.RelSchema);
    const incompleteCross = create(Proto.RelSchema, {
      relType: { case: "cross", value: create(Proto.CrossRelSchema) },
    });
    const missingSchemaRead = create(Proto.RelSchema, {
      relType: {
        case: "read",
        value: create(Proto.ReadRelSchema, {
          readType: { case: "namedTable", value: create(Proto.ReadRel_NamedTableSchema, { names: ["t"] }) },
        }),
      },
    });
    const filteredRead = create(Proto.RelSchema, {
      relType: {
        case: "read",
        value: create(Proto.ReadRelSchema, {
          baseSchema: namedStructToProto(schema),
          readType: { case: "namedTable", value: create(Proto.ReadRel_NamedTableSchema, { names: ["t"] }) },
          filter: expressionToProto(literalBoolean(true)),
        }),
      },
    });
    const readWithoutType = create(Proto.RelSchema, {
      relType: { case: "read", value: create(Proto.ReadRelSchema, { baseSchema: namedStructToProto(schema) }) },
    });
    const incompleteFilter = create(Proto.RelSchema, { relType: { case: "filter", value: create(Proto.FilterRelSchema) } });
    const incompleteProject = create(Proto.RelSchema, { relType: { case: "project", value: create(Proto.ProjectRelSchema) } });
    const incompleteFetch = create(Proto.RelSchema, { relType: { case: "fetch", value: create(Proto.FetchRelSchema) } });
    const incompleteJoin = create(Proto.RelSchema, { relType: { case: "join", value: create(Proto.JoinRelSchema) } });
    const incompleteSort = create(Proto.RelSchema, { relType: { case: "sort", value: create(Proto.SortRelSchema) } });
    const incompleteAggregate = create(Proto.RelSchema, { relType: { case: "aggregate", value: create(Proto.AggregateRelSchema) } });
    const invalidJoin = create(Proto.RelSchema, {
      relType: {
        case: "join",
        value: create(Proto.JoinRelSchema, {
          left: relationToProto(read), right: relationToProto(read),
          expression: expressionToProto(literalBoolean(true)), type: 99,
        }),
      },
    });
    const invalidSet = create(Proto.RelSchema, {
      relType: { case: "set", value: create(Proto.SetRelSchema, { op: 99 }) },
    });
    const missingAggregateFunction = create(Proto.RelSchema, {
      relType: {
        case: "aggregate",
        value: create(Proto.AggregateRelSchema, {
          input: relationToProto(read),
          measures: [create(Proto.AggregateRel_MeasureSchema)],
        }),
      },
    });
    const incomplete = [
      [emptyRel, "proto"],
      [incompleteCross, "wire:cross"],
      [missingSchemaRead, "wire:read"],
      [filteredRead, "wire:read"],
      [readWithoutType, "wire:read"],
      [incompleteFilter, "wire:filter"],
      [incompleteProject, "wire:project"],
      [incompleteFetch, "wire:fetch"],
      [incompleteJoin, "wire:join"],
      [incompleteSort, "wire:sort"],
      [incompleteAggregate, "wire:aggregate"],
      [invalidJoin, "wire:join"],
      [invalidSet, "wire:set"],
      [missingAggregateFunction, "wire:aggregate"],
    ];
    for (const [relation, kind] of incomplete) assert.equal(relationFromProto(relation).kind, kind);
    const noSortKind = create(Proto.SortFieldSchema, { expr: expressionToProto(fieldReference(0)) });
    const noSortExpression = create(Proto.SortFieldSchema, {
      sortKind: { case: "direction", value: Proto.SortField_SortDirection.ASC_NULLS_FIRST },
    });
    assert.equal(relationFromProto(relationToProto(sort(read, [
      { kind: "proto", value: noSortKind },
      { kind: "proto", value: noSortExpression },
    ]))).kind, "sort");
    assert.equal(relationToProto({ kind: "proto", value: emptyRel }), emptyRel);
  });

  it("round trips every relation oneof variant", () => {
    const cases = [
      ["read", "ReadRelSchema"],
      ["filter", "FilterRelSchema"],
      ["fetch", "FetchRelSchema"],
      ["aggregate", "AggregateRelSchema"],
      ["sort", "SortRelSchema"],
      ["join", "JoinRelSchema"],
      ["lateralJoin", "LateralJoinRelSchema"],
      ["project", "ProjectRelSchema"],
      ["set", "SetRelSchema"],
      ["extensionSingle", "ExtensionSingleRelSchema"],
      ["extensionMulti", "ExtensionMultiRelSchema"],
      ["extensionLeaf", "ExtensionLeafRelSchema"],
      ["cross", "CrossRelSchema"],
      ["reference", "ReferenceRelSchema"],
      ["write", "WriteRelSchema"],
      ["ddl", "DdlRelSchema"],
      ["update", "UpdateRelSchema"],
      ["tableFunction", "TableFunctionRelSchema"],
      ["hashJoin", "HashJoinRelSchema"],
      ["mergeJoin", "MergeJoinRelSchema"],
      ["nestedLoopJoin", "NestedLoopJoinRelSchema"],
      ["window", "ConsistentPartitionWindowRelSchema"],
      ["exchange", "ExchangeRelSchema"],
      ["expand", "ExpandRelSchema"],
      ["topN", "TopNRelSchema"],
      ["detachedRelOrdinal", undefined],
    ];
    for (const [caseName, schemaName] of cases) {
      const value = schemaName ? create(Proto[schemaName]) : 3;
      const wire = create(Proto.RelSchema, { relType: { case: caseName, value } });
      const modeled = relationFromProto(wire);
      assert.equal(modeled.kind, `wire:${caseName}`);
      assert.deepEqual(relationToProto(modeled), wire);
    }
  });
});

describe("plan document, codecs, and validation", () => {
  it("round trips deep project chains while bounding binary recursion", () => {
    let input = read;
    const encode = () => encodePlan(planFromRoots([{ input, names: [] }]));
    for (let i = 0; i < 64; i++) input = project(input, [fieldReference(0)]);
    const bytes = encode();
    assert.deepEqual(encodePlan(decodePlan(bytes)), bytes);
    for (let i = 64; i < 260; i++) input = project(input, [fieldReference(0)]);
    const oversized = encode();
    assert.throws(() => decodePlan(oversized), /maximum recursion depth/);
  });

  it("creates plans and round trips binary and Protobuf JSON", () => {
    const plan = planFromRoots([{ input: project(read, [fieldReference(0)]), names: ["id"] }]);
    assert.deepEqual(plan.version, { ...SUBSTRAIT_SPEC_VERSION, producer: "substrait-typescript" });
    assert.equal(plan.executionBehavior.variableEvalMode, Proto.ExecutionBehavior_VariableEvaluationMode.PER_PLAN);
    const restored = decodePlan(encodePlan(plan));
    assert.equal(restored.relations[0].kind, "root");
    assert.deepEqual(restored.relations[0].names, ["id"]);
    assert.deepEqual(planToJson(restored), planToJson(plan));
    const json = stringifyPlanJson(plan, 2);
    assert.equal(parsePlanJson(json).relations[0].kind, "root");
    assert.deepEqual(planToJson(planFromJson(planToJson(plan))), planToJson(plan));
    assert.throws(() => parsePlanJson("{"));

    const versionPlan = planFromProto(create(Proto.PlanSchema, {
      version: create(Proto.VersionSchema, { gitHash: "a".repeat(40) }),
    }));
    assert.deepEqual(versionPlan.version, { major: 0, minor: 0, patch: 0, gitHash: "a".repeat(40) });
  });

  it("reads a standalone Protobuf JSON fixture", () => {
    const fixture = readFileSync(new URL("./fixtures/simple-plan.json", import.meta.url), "utf8");
    const plan = parsePlanJson(fixture);
    assert.equal(plan.version.minor, 109);
    assert.equal(plan.relations[0].input.kind, "read");
    assert.deepEqual(plan.relations[0].input.tableNames, ["demo", "events"]);
    assert.deepEqual(validatePlan(plan), []);
    assert.equal(decodePlan(encodePlan(plan)).relations[0].kind, "root");
  });

  it("retains plan metadata, detached trees, and low level relations", () => {
    const detached = planRelation(read, {
      detachedExpressions: [literalI32(6)],
      detachedRels: [read],
    });
    const raw = create(Proto.PlanRelSchema);
    const metadata = {
      expectedTypeUrls: ["type.example/Any"],
      extensionUrns: [create(Proto.SimpleExtensionURNSchema, { urn: "urn:example" })],
      relations: [planRoot(read, ["id", "label"], { detachedExpressions: [literalI32(1)], detachedRels: [read] }), detached, { kind: "proto", value: raw }],
    };
    const plan = createPlan(metadata);
    const restored = planFromProto(planToProto(plan));
    assert.deepEqual(restored.expectedTypeUrls, metadata.expectedTypeUrls);
    assert.equal(restored.relations[0].kind, "root");
    assert.equal(restored.relations[1].kind, "relation");
    assert.equal(restored.relations[1].detachedExpressions.length, 1);
    assert.equal(restored.relations[1].detachedRels.length, 1);
    assert.equal(restored.relations[2].kind, "proto");
    assert.equal(planFromProto(create(Proto.PlanSchema)).version, undefined);
    const rootWithoutInput = create(Proto.PlanRelSchema, {
      relType: { case: "root", value: create(Proto.RelRootSchema, { names: ["missing"] }) },
    });
    assert.equal(planFromProto(create(Proto.PlanSchema, { relations: [rootWithoutInput] })).relations[0].kind, "proto");
    assert.equal(planToProto({ relations: [] }).executionBehavior, undefined);
    assert.deepEqual(createPlan().relations, []);
  });

  it("validates complete plans and reports structural problems", () => {
    const valid = planFromRoots([{ input: read, names: ["id", "label"] }]);
    assert.deepEqual(validatePlan(valid), []);
    assert.doesNotThrow(() => assertValidPlan(valid));

    const empty = { relations: [], version: undefined, executionBehavior: undefined };
    const issues = validatePlan(empty);
    assert.deepEqual(issues.map((issue) => issue.code), ["missing-relations", "missing-version", "missing-execution-behavior"]);
    assert.throws(() => assertValidPlan(empty), (error) => error.name === "PlanValidationError" && error.issues.length === 3);

    const invalid = planFromRoots([{ input: setOperation([read], "union-all"), names: [] }], {
      version: { major: -1, minor: 0, patch: 0 },
      executionBehavior: create(Proto.ExecutionBehaviorSchema, {
        variableEvalMode: Proto.ExecutionBehavior_VariableEvaluationMode.UNSPECIFIED,
      }),
    });
    const codes = validatePlan(invalid).map((issue) => issue.code);
    assert.ok(codes.includes("invalid-version"));
    assert.ok(codes.includes("unspecified-variable-evaluation-mode"));
    assert.ok(codes.includes("set-input-count"));
    const unknownMode = planFromRoots([{ input: read, names: ["id"] }], {
      version: { major: 0, minor: 109, patch: 1, gitHash: "not-a-hash" },
      executionBehavior: create(Proto.ExecutionBehaviorSchema, { variableEvalMode: 99 }),
    });
    const unknownModeCodes = validatePlan(unknownMode).map((issue) => issue.code);
    assert.ok(unknownModeCodes.includes("invalid-version-git-hash"));
    assert.ok(unknownModeCodes.includes("invalid-variable-evaluation-mode"));
  });

  it("validates aggregate references, numeric values, schema names, and cycles", () => {
    const badType = { kind: "i32", typeVariationReference: -1 };
    const badRead = namedTableRead([""], namedStruct([{ name: "", type: badType }], { names: [] }));
    const badExpression = { kind: "literal", literalType: "i8", value: 300 };
    const badLiteralVariation = literalI32(1, false, -1);
    const badAggregate = aggregate(read, {
      groupings: [[5]],
      groupingExpressions: [fieldReference(0)],
      measures: [],
    });
    const emptyAggregate = aggregate(read);
    const plan = planFromRoots([
      { input: project(badRead, [badExpression, badLiteralVariation]), names: [] },
      { input: badAggregate, names: [] },
      { input: emptyAggregate, names: [] },
    ]);
    const codes = validatePlan(plan).map((issue) => issue.code);
    assert.ok(codes.includes("empty-field-name"));
    assert.ok(codes.includes("schema-name-count"));
    assert.ok(codes.includes("invalid-type-variation"));
    assert.ok(codes.includes("invalid-literal-type-variation"));
    assert.ok(codes.includes("invalid-i8-literal"));
    assert.ok(codes.includes("invalid-grouping-reference"));
    assert.ok(codes.includes("empty-aggregate"));
    assert.ok(codes.includes("invalid-table-name"));

    const relationCycle = { kind: "project", expressions: [] };
    relationCycle.input = relationCycle;
    const expressionCycle = { kind: "scalar-function", functionReference: 0, arguments: [], outputType: i32Type() };
    expressionCycle.arguments.push(expressionCycle);
    const typeCycle = { kind: "struct", types: [] };
    typeCycle.types.push(typeCycle);
    const cyclePlan = planFromRoots([
      { input: relationCycle, names: [] },
      { input: project(read, [expressionCycle]), names: [] },
      { input: namedTableRead(["t"], namedStruct([{ name: "cycle", type: typeCycle }])), names: [] },
    ]);
    const cycleCodes = validatePlan(cyclePlan).map((issue) => issue.code);
    assert.ok(cycleCodes.includes("cyclic-relation"));
    assert.ok(cycleCodes.includes("cyclic-expression"));
    assert.ok(cycleCodes.includes("cyclic-type"));
  });

  it("validates complete flattened names for nested schemas", () => {
    const nestedType = structType([i32Type()]);
    const cases = [
      namedStruct([{ name: "parent", type: nestedType }]),
      namedStruct([{ name: "parent", type: nestedType }], { names: ["parent", "child", "extra"] }),
      namedStruct([{ name: "parent", type: nestedType }], { names: ["renamed", "child"] }),
    ];
    const plans = cases.map((schema) => planFromRoots([{
      input: namedTableRead(["t"], schema),
      names: ["parent", "child"],
    }]));

    assert.ok(validatePlan(plans[0]).some((issue) => issue.code === "schema-name-count"));
    assert.ok(validatePlan(plans[1]).some((issue) => issue.code === "schema-name-count"));
    assert.ok(validatePlan(plans[2]).some((issue) => issue.code === "schema-top-level-name-mismatch"));
    assert.deepEqual(validatePlan(planFromRoots([{
      input: namedTableRead(["t"], namedStruct([{ name: "parent", type: nestedType }], {
        names: ["parent", "child"],
      })),
      names: ["parent", "child"],
    }])), []);
  });

  it("visits each modeled relation and expression branch", () => {
    const aggregateFn = create(Proto.AggregateFunctionSchema, { functionReference: 1, outputType: typeToProto(i32Type()) });
    const all = [
      read,
      filter(read, literalBoolean(true)),
      project(read, [fieldReference(0), literalI8(1), literalI16(1), literalI32(1), literalNull(listType(i32Type())), scalarFunction(2, [], mapType(stringType(), i32Type())), expressionFromProto(create(Proto.ExpressionSchema, { rexType: { case: "namedLambdaReference", value: create(Proto.Expression_NamedLambdaReferenceSchema) } }))]),
      fetch(read, { offset: literalI64(1n), count: literalI32(2) }),
      join(read, read, literalBoolean(true), "left", { postJoinFilter: literalBoolean(false) }),
      cross(read, read),
      sort(read, [sortField(fieldReference(0))]),
      aggregate(read, {
        groupings: [[0]], groupingExpressions: [fieldReference(0)],
        measures: [aggregateMeasure(aggregateFn, literalBoolean(true))],
      }),
      aggregate(read, { groupings: [[]], measures: [aggregateMeasure(aggregateFn)] }),
      setOperation([read, read], "union-all"),
      relationFromProto(create(Proto.RelSchema, {
        relType: { case: "extensionLeaf", value: create(Proto.ExtensionLeafRelSchema) },
      })),
    ];
    const root = planRoot(all[0], ["id", "label"], { detachedExpressions: [literalI32(1)], detachedRels: [all[1]] });
    const plain = planRelation(all[2], { detachedExpressions: [literalI16(1)], detachedRels: [all[3]] });
    const extensions = [1, 2].map((functionAnchor) => create(Proto.SimpleExtensionDeclarationSchema, {
      mappingType: { case: "extensionFunction", value: create(Proto.SimpleExtensionDeclaration_ExtensionFunctionSchema, {
        functionAnchor, name: "example",
      }) },
    }));
    const plan = createPlan({ extensions, relations: [root, plain, ...all.slice(3).map((input) => planRelation(input))] });
    assert.deepEqual(validatePlan(plan), []);
    assert.doesNotThrow(() => assertValidPlan(plan));
  });

  it("validates callable, user-defined, and aliased types", () => {
    const callable = funcType(
      [userDefinedType(3, [{ kind: "dataType", value: listType(i32Type()) }])],
      i64Type(),
    );
    const valid = planFromRoots([{
      input: namedTableRead(["types"], namedStruct([
        { name: "fn", type: callable },
        { name: "alias", type: typeAliasReference(4, "required") },
      ])),
      names: ["fn", "alias"],
    }]);
    assert.deepEqual(validatePlan(valid), []);

    const invalid = planFromRoots([{
      input: namedTableRead(["types"], namedStruct([
        { name: "udt", type: { kind: "userDefined", typeReference: -1, typeParameters: [{ kind: "proto", value: create(Proto.Type_ParameterSchema) }] } },
        { name: "alias", type: { kind: "alias", typeAliasReference: -1 } },
      ])),
      names: ["udt", "alias"],
    }]);
    const codes = validatePlan(invalid).map((issue) => issue.code);
    assert.ok(codes.includes("invalid-type-reference"));
    assert.ok(codes.includes("invalid-type-alias-reference"));
  });

  it("reports malformed runtime nodes and plans without relation arrays", () => {
    const missingItems = { relations: null, version: { major: 0, minor: 109, patch: 1 } };
    assert.ok(validatePlan(missingItems).some((issue) => issue.code === "missing-relations"));
    const unknown = planFromRoots([
      { input: { kind: "unknown" }, names: [] },
      { input: project(read, [{ kind: "unknown" }]), names: [] },
      { input: project(read, [undefined]), names: [] },
      { input: project(null, [literalBoolean(true)]), names: [] },
      { input: namedTableRead(["t"], namedStruct([{ name: "bad", type: undefined }])), names: [] },
      { input: namedTableRead(["t"], namedStructFromProto(create(Proto.NamedStructSchema))), names: [] },
      { input: project(read, [
        { kind: "field", index: -1 },
        { kind: "literal", literalType: "i16", value: 40_000 },
        { kind: "literal", literalType: "i32", value: 2_147_483_648 },
        { kind: "literal", literalType: "i64", value: 1n << 63n },
        { kind: "scalar-function", functionReference: -1, arguments: [], outputType: i32Type() },
      ]), names: [] },
      { input: aggregate(read, { groupings: [[0]], groupingExpressions: [fieldReference(0)], measures: [aggregateMeasure(undefined)] }), names: [] },
    ]);
    const codes = validatePlan(unknown).map((issue) => issue.code);
    assert.ok(codes.includes("unknown-relation"));
    assert.ok(codes.includes("unknown-expression"));
    assert.ok(codes.includes("missing-relation"));
    assert.ok(codes.includes("missing-type"));
    assert.ok(codes.includes("missing-schema-struct"));
    assert.ok(codes.includes("invalid-field-index"));
    assert.ok(codes.includes("invalid-i16-literal"));
    assert.ok(codes.includes("invalid-i32-literal"));
    assert.ok(codes.includes("invalid-i64-literal"));
    assert.ok(codes.includes("invalid-function-reference"));
    assert.ok(codes.includes("missing-aggregate-function"));
  });

  it("validates raw protocol escape hatches", () => {
    const emptyExpression = create(Proto.ExpressionSchema);
    const emptyType = create(Proto.TypeSchema);
    const malformedCross = create(Proto.RelSchema, {
      relType: { case: "cross", value: create(Proto.CrossRelSchema) },
    });
    const oneInputSet = create(Proto.RelSchema, {
      relType: {
        case: "set",
        value: create(Proto.SetRelSchema, {
          inputs: [relationToProto(read)],
          op: Proto.SetRel_SetOp.UNION_ALL,
        }),
      },
    });
    const plan = planFromRoots([
      { input: { kind: "proto", value: malformedCross }, names: [] },
      { input: project(read, [{ kind: "proto", value: emptyExpression }]), names: [] },
      { input: namedTableRead(["t"], namedStruct([{ name: "id", type: { kind: "proto", value: emptyType } }])), names: [] },
    ]);
    const codes = validatePlan(plan).map((issue) => issue.code);
    assert.ok(codes.includes("wire-missing-field"));
    assert.ok(codes.includes("wire-missing-oneof"));
    const emptyPlanRelation = create(Proto.PlanRelSchema);
    const malformedPlan = createPlan({ relations: [{ kind: "proto", value: emptyPlanRelation }] });
    assert.ok(validatePlan(malformedPlan).some((issue) => issue.path === "relations[0].relType"));
    const setCodes = validatePlan(planFromRoots([{ input: { kind: "proto", value: oneInputSet }, names: [] }])).map((issue) => issue.code);
    assert.ok(setCodes.includes("wire-set-input-count"));

    const malformedSort = create(Proto.SortFieldSchema);
    const sortCodes = validatePlan(planFromRoots([{
      input: sort(read, [{ kind: "proto", value: malformedSort }]),
      names: ["id", "label"],
    }])).map((issue) => issue.code);
    assert.ok(sortCodes.includes("wire-missing-oneof"));
    assert.ok(sortCodes.includes("wire-missing-field"));
  });
});

function ProtoTypeOpaque() {
  return { kind: "proto", value: create(Proto.TypeSchema) };
}

it("computes named projection offsets from a read and a preceding emit", () => {
  const first = projectNamed(read, [{ name: "a", expression: fieldReference(0) }]);
  assert.deepEqual(first.input.common.emitKind.value.outputMapping, [schema.fields.length]);
  const second = projectNamed(first.input, [{ name: "b", expression: fieldReference(0) }]);
  assert.deepEqual(second.input.common.emitKind.value.outputMapping, [1]);
  assert.deepEqual(second.names, ["b"]);
  assert.throws(() => projectNamed(read, [], { inputWidth: -1 }), RangeError);
});
