import assert from "node:assert/strict";
import test from "node:test";
import { create } from "@bufbuild/protobuf";
import {
  Proto, booleanType, createPlan, encodePlan, fieldReference, filter, i32Type, literalString,
  listType, namedStruct, namedTableRead, planRoot, project, scalarFunction, structType,
  validatePlan,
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
