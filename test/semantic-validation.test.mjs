import assert from "node:assert/strict";
import test from "node:test";
import { create } from "@bufbuild/protobuf";
import {
  Proto, aggregate, booleanType, createPlan, decodePlan, encodePlan, expressionToProto, fetch,
  fieldReference, filter, i32Type, i64Type, literalBoolean, literalFP64, literalI8, literalI16,
  literalI32, literalI64, literalNull, literalString, listType, namedStruct, namedTableRead,
  parsePlanJson, planRoot, project, relationToProto, scalarFunction, stringifyPlanJson, structType, typeToProto,
  validatePlan, wireExpression, wireRelation,
} from "../dist/index.js";

const read = namedTableRead(["events"], namedStruct([
  { name: "id", type: i32Type() },
  { name: "active", type: booleanType() },
]));
const codes = (input, names, extensions = []) =>
  validatePlan(createPlan({ relations: [planRoot(input, names)], extensions })).map((issue) => issue.code);
const declaration = (functionAnchor) => create(Proto.SimpleExtensionDeclarationSchema, {
  mappingType: { case: "extensionFunction", value: create(Proto.SimpleExtensionDeclaration_ExtensionFunctionSchema, {
    functionAnchor, name: "example",
  }) },
});

function checkRoundTrips(input, names, expected, extensions = []) {
  const plan = createPlan({ relations: [planRoot(input, names)], extensions });
  for (const document of [plan, decodePlan(encodePlan(plan)), parsePlanJson(stringifyPlanJson(plan))]) {
    assert.deepEqual(validatePlan(document).map(({ code, path }) => [code, path]), expected);
  }
}

test("fetch validates the sign and type of each known bound across binary and JSON plans", () => {
  for (const offset of [literalI8(-1), literalI16(-2), literalI32(-3), literalI64(-(1n << 63n))]) {
    for (const count of [literalString("10"), literalBoolean(true), literalFP64(1)]) {
      checkRoundTrips(fetch(read, { offset, count }), ["id", "active"], [
        ["negative-fetch-bound", "relations[0].input.offset"],
        ["invalid-fetch-type", "relations[0].input.count"],
      ]);
    }
  }
  const parameter = (type) => wireExpression("dynamicParameter", create(Proto.DynamicParameterSchema, {
    type: typeToProto(type), parameterReference: 2,
  }));
  checkRoundTrips(fetch(read, {
    offset: parameter(booleanType()), count: scalarFunction(7, [], booleanType()),
  }), ["id", "active"], [
    ["invalid-fetch-type", "relations[0].input.offset"],
    ["invalid-fetch-type", "relations[0].input.count"],
  ], [declaration(7)]);
  const wire = expressionToProto(literalI64(-4n));
  checkRoundTrips(fetch(read, { count: fieldReference(1), offset: fieldReference(2) }), ["id", "active"], [
    ["field-out-of-range", "relations[0].input.offset.index"],
    ["invalid-fetch-type", "relations[0].input.count"],
  ]);
  checkRoundTrips(fetch(read, { count: wireExpression("literal", wire.rexType.value) }), ["id", "active"],
    [["negative-fetch-bound", "relations[0].input.count"]]);
  for (const count of [undefined, literalI64((1n << 63n) - 1n), literalI8(0), literalNull(i32Type("nullable")),
    parameter(i64Type()), scalarFunction(7, [], i64Type())]) {
    checkRoundTrips(fetch(read, { offset: literalNull(i64Type("nullable")), count }), ["id", "active"], [], [declaration(7)]);
  }
});

test("each grouping expression must occur in at least one grouping set", () => {
  const groupingExpressions = [fieldReference(0), fieldReference(1)];
  checkRoundTrips(aggregate(read, { groupingExpressions, groupings: [[1], [], [0, 1]] }),
    ["id", "active", "group"], []);
  checkRoundTrips(aggregate(read, { groupingExpressions, groupings: [[], [1, 2]] }),
    ["id", "active", "group"], [
      ["invalid-grouping-reference", "relations[0].input.groupings[1][1]"],
      ["unused-grouping-expression", "relations[0].input.groupingExpressions[0]"],
    ]);
  checkRoundTrips(aggregate(read, { groupings: [[]] }), [], [["empty-aggregate", "relations[0].input"]]);
  const measure = create(Proto.AggregateFunctionSchema, { functionReference: 7, outputType: typeToProto(i64Type()) });
  checkRoundTrips(aggregate(read, { groupings: [[]], measures: [{ function: measure }] }), ["n"], [], [declaration(7)]);
});

test("raw protobuf relations keep fetch and grouping diagnostics at their wire paths", () => {
  const raw = (input) => {
    const { relType } = relationToProto(input);
    return wireRelation(relType.case, relType.value);
  };
  const plan = createPlan({ relations: [
    planRoot(raw(fetch(read, { count: literalI32(-1), offset: literalString("two") })), ["id", "active"]),
    planRoot(raw(aggregate(read, { groupingExpressions: [fieldReference(0)], groupings: [[9]] })), ["id"]),
  ] });
  assert.deepEqual(validatePlan(plan).map(({ code, path }) => [code, path]), [
    ["invalid-fetch-type", "relations[0].input.relType.value.offsetExpr"],
    ["negative-fetch-bound", "relations[0].input.relType.value.countExpr"],
    ["invalid-grouping-reference", "relations[1].input.relType.value.groupings[0].expressionReferences[0]"],
    ["unused-grouping-expression", "relations[1].input.relType.value.groupingExpressions[0]"],
  ]);
});

test("checks field scope, condition types, function declarations and root names", () => {
  assert.ok(codes(filter(read, fieldReference(2)), ["id", "active"]).includes("field-out-of-range"));
  assert.ok(codes(filter(read, literalString("true")), ["id", "active"]).includes("condition-not-boolean"));
  assert.ok(codes(filter(read, fieldReference(0)), ["id", "active"]).includes("condition-not-boolean"));
  assert.deepEqual(codes(filter(read, fieldReference(1)), ["id", "active"]), []);
  const input = filter(read, scalarFunction(7, [fieldReference(0)], booleanType()));
  assert.ok(codes(input, ["id", "active"]).includes("undeclared-function"));
  assert.deepEqual(codes(input, ["id", "active"], [declaration(7)]), []);
  assert.ok(codes(input, ["id", "active"], [declaration(7), declaration(7)]).includes("duplicate-function-anchor"));
  assert.ok(codes(read, ["", "active"]).includes("empty-root-name"));
  assert.ok(codes(read, []).includes("root-name-count"));
});

test("validates projected and emitted fields and nested names", () => {
  const common = create(Proto.RelCommonSchema, {
    emitKind: { case: "emit", value: create(Proto.RelCommon_EmitSchema, { outputMapping: [2, 0] }) },
  });
  const input = project(read, [fieldReference(1)], { common });
  assert.deepEqual(codes(filter(input, fieldReference(0)), ["a", "b"]), []);
  assert.ok(codes(filter(input, fieldReference(2)), ["a", "b"]).includes("field-out-of-range"));
  const invalid = create(Proto.RelCommonSchema, {
    emitKind: { case: "emit", value: create(Proto.RelCommon_EmitSchema, { outputMapping: [3] }) },
  });
  assert.ok(codes(project(read, [fieldReference(0)], { common: invalid }), ["x"]).includes("invalid-emit-index"));
  const nested = namedTableRead(["nested"], namedStruct([
    { name: "parent", type: structType([i32Type()]) },
    { name: "tail", type: i32Type() },
  ], { names: ["parent", "child", "tail"] }));
  assert.deepEqual(codes(nested, ["p", "c", "t"]), []);
});

test("reports excessive relation depth without overflowing the stack", () => {
  let input = read;
  for (let i = 0; i < 100; i++) input = filter(input, fieldReference(1));
  assert.deepEqual(codes(input, ["id", "active"]), []);
  for (let i = 0; i < 500; i++) input = filter(input, fieldReference(1));
  assert.ok(codes(input, ["id", "active"]).includes("plan-depth"));
});

test("bounds deeply nested expressions and types", () => {
  let expression = fieldReference(1);
  let type = i32Type();
  for (let i = 0; i < 1500; i++) {
    expression = scalarFunction(7, [expression], booleanType());
    type = listType(type);
  }
  assert.ok(codes(filter(read, expression), ["id", "active"], [declaration(7)]).includes("expression-depth"));
  const nested = namedTableRead(["nested"], namedStruct([{ name: "value", type }]));
  assert.ok(codes(nested, ["value"]).includes("type-depth"));
});

test("encoding rejects unknown relations instead of dropping the root input", () => {
  for (const kind of ["bogus", "wire:bogus"]) {
    const plan = createPlan({ relations: [planRoot({ kind }, [])] });
    assert.throws(() => encodePlan(plan), /Unknown Substrait relation/);
  }
});

test("validation failures group issues by their typed code", async () => {
  const { assertValidPlan, PlanValidationError } = await import("substrait");
  const plan = createPlan({ relations: [planRoot(read, ["only_one"])] });
  assert.throws(() => assertValidPlan(plan), error => {
    assert.ok(error instanceof PlanValidationError);
    assert.deepEqual(error.issuesFor("root-name-count").map(issue => issue.path), ["relations[0].names"]);
    assert.deepEqual(error.issuesFor("empty-root-name"), []);
    return true;
  });
});
