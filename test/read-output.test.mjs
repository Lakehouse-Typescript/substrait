import assert from "node:assert/strict";
import test from "node:test";
import { create } from "@bufbuild/protobuf";
import {
  Proto, PlanValidationError, booleanType, decodePlan, emitFields, encodePlan,
  expressionToProto, fieldReference, filter, i32Type, literalBoolean, namedStruct,
  namedStructToProto, namedTableRead, parsePlanJson, planFromRoots, planToSql,
  projectNamed, sort, sortField, stringType, stringifyPlanJson, validatePlan, wireRelation,
} from "substrait";

const schema = namedStruct([
  { name: "id", type: i32Type() },
  { name: "active", type: booleanType() },
  { name: "region", type: stringType() },
]);
const scan = options => wireRelation("read", create(Proto.ReadRelSchema, {
  baseSchema: namedStructToProto(schema),
  readType: { case: "namedTable", value: { names: ["orders"] } },
  filter: expressionToProto(fieldReference(1)),
  ...options,
}));
const plan = (input, names) => planFromRoots([{ input, names }]);
const variants = doc => [doc, decodePlan(encodePlan(doc)), parsePlanJson(stringifyPlanJson(doc))];

test("inline filters use the base schema and parents see the emitted fields", () => {
  const read = scan({ common: emitFields([1]) });
  for (const doc of variants(plan(filter(read, fieldReference(0)), ["enabled"]))) {
    assert.deepEqual(validatePlan(doc), []);
    assert.equal(planToSql(doc),
      'SELECT src."active" AS "enabled" FROM "orders" AS src WHERE src."active" AND src."active"');
    const projected = projectNamed(doc.relations[0].input, [{ name: "kept", expression: fieldReference(0) }]);
    assert.deepEqual(projected.input.common.emitKind.value.outputMapping, [1]);
  }
  const all = projectNamed(scan(), [{ name: "region", expression: fieldReference(2) }]);
  assert.deepEqual(all.input.common.emitKind.value.outputMapping, [3]);
});

test("named reads apply both filters, a flat mask in listed order, then emit", () => {
  const read = namedTableRead(["orders"], schema, {
    filter: fieldReference(1), bestEffortFilter: literalBoolean(true),
    projection: [2, 0], common: emitFields([1, 0, 1]),
  });
  const sorted = sort(read, [sortField(fieldReference(2))]);
  const root = projectNamed(sorted, [
    { name: "area", expression: fieldReference(1) },
    { name: "key", expression: fieldReference(0) },
  ]);
  for (const doc of variants(planFromRoots([root]))) {
    assert.deepEqual(validatePlan(doc), []);
    assert.equal(planToSql(doc, { dialect: "spark" }),
      "SELECT src.`region` AS `area`, src.`id` AS `key` FROM `orders` AS src WHERE src.`active` AND TRUE ORDER BY src.`id` ASC NULLS FIRST");
  }
});

test("the read mask governs the next field offset even when it selects zero columns", () => {
  for (const projection of [[], [2], [2, 1]]) {
    const read = namedTableRead(["orders"], schema, { projection });
    for (const doc of variants(plan(read, projection.map(String)))) {
      const root = projectNamed(doc.relations[0].input, [{ name: "flag", expression: literalBoolean(true) }]);
      assert.deepEqual(root.input.common.emitKind.value.outputMapping, [projection.length]);
      assert.equal(planToSql(planFromRoots([root])), 'SELECT TRUE AS "flag" FROM "orders" AS src');
    }
  }
});

test("invalid reads consistently identify the faulty ordinal, name or condition", () => {
  const projection = { select: { structItems: [{ field: 2 }] } };
  for (const [input, names, code, path] of [
    [scan({ common: emitFields([3]) }), ["x"], "invalid-emit-index", "input.common.emit[0]"],
    [scan({ projection, common: emitFields([1]) }), ["x"], "invalid-emit-index", "input.common.emit[0]"],
    [scan({ projection: { select: { structItems: [{ field: 3 }] } } }), ["x"],
      "field-out-of-range", "input.projection.select.structItems[0].field"],
    [scan({ projection: { select: { structItems: [{ field: -1 }] } } }), ["x"],
      "invalid-field-index", "input.projection.select.structItems[0].field"],
    [scan({ projection }), ["x", "y"], "root-name-count", "names"],
    [filter(scan({ projection }), fieldReference(0)), ["x"], "condition-not-boolean", "input.condition"],
    [filter(scan({ projection }), fieldReference(1)), ["x"], "field-out-of-range", "input.condition.index"],
    [scan({ projection, bestEffortFilter: expressionToProto(fieldReference(0)) }), ["x"],
      "condition-not-boolean", "input.bestEffortFilter"],
    [scan({ readType: { case: "namedTable", value: { names: [] } } }), ["x", "y", "z"],
      "invalid-table-name", "input.tableNames"],
    [scan({ projection: {} }), [], "wire-missing-field", "input.relType.value.projection.select"],
  ]) {
    for (const doc of variants(plan(input, names))) {
      assert.deepEqual(validatePlan(doc).map(issue => [issue.code, issue.path]), [[code, "relations[0]." + path]]);
      assert.throws(() => planToSql(doc), PlanValidationError);
    }
  }
});

test("SQL rejects unsupported reads instead of bypassing their semantics", () => {
  const extension = create(Proto.AdvancedExtensionSchema);
  for (const options of [
    { advancedExtension: extension },
    { common: { advancedExtension: extension } },
    { readType: { case: "namedTable", value: { names: ["orders"], advancedExtension: extension } } },
    { readType: { case: "virtualTable", value: {} } },
    { projection: { select: { structItems: [{ field: 0, child: { type: { case: "struct", value: {} } } }] } } },
    { filter: { rexType: { case: "dynamicParameter", value: { parameterReference: 2 } } } },
  ]) {
    const names = options.projection ? ["x"] : ["x", "y", "z"];
    for (const doc of variants(plan(scan(options), names))) {
      assert.throws(() => planToSql(doc), /Unsupported Substrait SQL/);
    }
  }
  assert.throws(() => projectNamed(scan({ projection: {} }), []), /inputWidth/);
  assert.throws(() => namedTableRead(["orders"], schema, { projection: [-1] }), RangeError);
});
