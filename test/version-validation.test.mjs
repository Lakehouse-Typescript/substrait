import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { assertValidPlan, parsePlanJson, validatePlan } from "../dist/index.js";

test("validates DataFusion 56 plans against their declared Substrait version", () => {
  const json = readFileSync(new URL("./fixtures/datafusion-56-plan.json", import.meta.url), "utf8");
  const plan = parsePlanJson(json);
  assert.equal(plan.version.minor, 85);
  assert.equal(plan.executionBehavior, undefined);
  assert.deepEqual(validatePlan(plan), []);
  assert.doesNotThrow(() => assertValidPlan(plan));

  assert.ok(validatePlan({ ...plan, version: { major: 0, minor: 87, patch: 0 } })
    .some((issue) => issue.code === "missing-execution-behavior"));
});

test("reads and writes legacy DataFusion grouping expressions", async () => {
  const { decodePlan, encodePlan, planToJson } = await import("../dist/index.js");
  const json = readFileSync(new URL("./fixtures/datafusion-56-grouping-plan.json", import.meta.url), "utf8");
  const plan = parsePlanJson(json);
  assert.deepEqual(validatePlan(plan), []);
  const roundTrip = decodePlan(encodePlan(plan));
  assert.deepEqual(validatePlan(roundTrip), []);
  const encoded = JSON.stringify(planToJson(roundTrip));
  assert.match(encoded, /"groupingExpressions"/);
  assert.match(encoded, /"expressionReferences"/);

  const legacy = JSON.parse(json);
  const convert = (value) => {
    if (!value || typeof value !== "object") return;
    if (Array.isArray(value.groupings) && Array.isArray(value.groupingExpressions)) {
      delete value.groupingExpressions;
      for (const grouping of value.groupings) delete grouping.expressionReferences;
    }
    for (const child of Object.values(value)) convert(child);
  };
  convert(legacy);
  assert.deepEqual(validatePlan(parsePlanJson(JSON.stringify(legacy))), []);
});

test("defaults DataFusion 0.85 NOT result types only", () => {
  const json = JSON.parse(readFileSync(new URL("./fixtures/datafusion-56-plan.json", import.meta.url), "utf8"));
  const extension = json.extensions.find((entry) => entry.extensionFunction);
  const anchor = extension.extensionFunction.functionAnchor ?? 0;
  extension.extensionFunction.name = "not";
  let changed = false;
  const visit = (value) => {
    if (!value || typeof value !== "object") return;
    const call = value.scalarFunction;
    if (call && (call.functionReference ?? 0) === anchor && !changed) {
      delete call.outputType;
      changed = true;
    }
    for (const child of Object.values(value)) visit(child);
  };
  visit(json);
  assert.equal(changed, true);
  assert.deepEqual(validatePlan(parsePlanJson(JSON.stringify(json))), []);
  json.version.producer = "other";
  assert.ok(validatePlan(parsePlanJson(JSON.stringify(json))).some((issue) => issue.code === "wire-missing-field"));
});
