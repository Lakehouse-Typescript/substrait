import assert from "node:assert/strict";
import test from "node:test";
import { create, createRegistry } from "@bufbuild/protobuf";
import { anyPack, StringValueSchema } from "@bufbuild/protobuf/wkt";
import {
  Proto, createPlan, fp32Type, i64Type, literalFP64, namedStruct, namedTableRead,
  parsePlanJson, planFromRoots, planToJson, project, stringifyPlanJson, stringType,
  structType, validatePlan,
} from "../dist/index.js";

test("validates the nested schema from the NamedStruct specification", () => {
  const schema = namedStruct([
    { name: "a", type: i64Type() },
    { name: "b", type: structType([fp32Type(), stringType()]) },
  ], { names: ["a", "b", "c", "d"] });
  const plan = planFromRoots([{ input: namedTableRead(["t"], schema), names: schema.names }]);
  assert.deepEqual(validatePlan(plan), []);
});

test("JSON preserves negative zero and well-known Any values", () => {
  const input = namedTableRead(["t"], namedStruct([{ name: "x", type: i64Type() }]));
  const plan = planFromRoots([{ input: project(input, [literalFP64(-0)]), names: ["x", "zero"] }], {
    advancedExtensions: create(Proto.AdvancedExtensionSchema, {
      enhancement: anyPack(StringValueSchema, create(StringValueSchema, { value: "hello" })),
    }),
  });
  const json = stringifyPlanJson(plan, 2);
  assert.match(json, /-0(?:\s|,|\n|})/);
  assert.equal(planToJson(plan).advancedExtensions.enhancement.value, "hello");
  const decoded = parsePlanJson(json);
  assert.ok(Object.is(decoded.relations[0].input.expressions[0].value, -0));
  assert.deepEqual(decoded.advancedExtensions, plan.advancedExtensions);
});

test("JSON accepts caller-provided Any descriptors", () => {
  const registry = createRegistry(Proto.VersionSchema);
  const plan = createPlan({ advancedExtensions: create(Proto.AdvancedExtensionSchema, {
    enhancement: anyPack(Proto.VersionSchema, create(Proto.VersionSchema, { majorNumber: 1 })),
  }) });
  assert.throws(() => planToJson(plan), /type registry/);
  const json = stringifyPlanJson(plan, undefined, { registry });
  assert.deepEqual(parsePlanJson(json, { registry }).advancedExtensions, plan.advancedExtensions);
});
