import assert from "node:assert/strict";
import test from "node:test";
import { create } from "@bufbuild/protobuf";
import {
  Proto, aggregate, cross, decodePlan, emitFields, encodePlan, fieldReference, filter, i32Type, join,
  literalBoolean, namedStruct, namedTableRead, parsePlanJson, planFromRoots, planToSql,
  project, projectNamed, relationToProto, setOperation, stringifyPlanJson, validatePlan, wireRelation,
} from "substrait";

const orders = namedTableRead(["orders"], namedStruct([
  { name: "id", type: i32Type() }, { name: "price", type: i32Type() },
]));
const ids = project(orders, [], { common: emitFields([0]) });
const opaque = wireRelation("extensionLeaf", create(Proto.ExtensionLeafRelSchema));
const columns = [{ name: "order_id", expression: fieldReference(0) }];
const mapping = root => root.input.common.emitKind.value.outputMapping;

test("a stale width cannot silently project price as order_id", () => {
  for (const width of [0, 1, 3]) {
    assert.throws(() => projectNamed(orders, columns, { inputWidth: width }), {
      name: "RangeError", message: new RegExp(`inputWidth ${width}.*2`),
    });
  }
  const root = projectNamed(orders, columns, { inputWidth: 2 });
  assert.equal(planToSql(encodePlan(planFromRoots([root]))),
    'SELECT src."id" AS "order_id" FROM "orders" AS src');
  assert.throws(() => projectNamed(ids, columns, { inputWidth: 2 }), /inputWidth 2.*1/);
});

test("named projections follow each join's output, including the mark column", () => {
  for (const [type, width] of [
    ["inner", 3], ["left", 3], ["right", 3], ["outer", 3], ["left-single", 3], ["right-single", 3],
    ["left-semi", 2], ["left-anti", 2], ["right-semi", 1], ["right-anti", 1],
    ["left-mark", 3], ["right-mark", 2],
  ]) {
    const input = join(orders, ids, literalBoolean(true), type);
    const root = projectNamed(input, [...columns, { name: "last", expression: fieldReference(width - 1) }]);
    const plan = planFromRoots([root]);
    for (const doc of [plan, decodePlan(encodePlan(plan)), parsePlanJson(stringifyPlanJson(plan))]) {
      assert.deepEqual(validatePlan(doc), [], type);
      assert.deepEqual(mapping(doc.relations[0]), [width, width + 1], type);
      assert.deepEqual(mapping(projectNamed(doc.relations[0].input.input, columns)), [width], type);
    }
  }
});

test("cross products and sets use the widths after child and parent emits", () => {
  const pair = cross(ids, orders);
  const combined = setOperation([pair, pair], "union-all");
  const expanded = project(filter(combined, literalBoolean(true)), [fieldReference(1)]);
  assert.deepEqual(mapping(projectNamed(expanded, columns)), [4]);
  assert.throws(() => projectNamed(expanded, columns, { inputWidth: 3 }), /inputWidth 3.*4/);
  const reordered = setOperation([pair, pair], "union-distinct", { common: emitFields([2, 0]) });
  const root = projectNamed(reordered, columns);
  assert.deepEqual(mapping(root), [2]);
  assert.deepEqual(validatePlan(decodePlan(encodePlan(planFromRoots([root])))), []);
});

test("explicit widths remain available for unknown outputs, including zero", () => {
  const constant = [{ name: "flag", expression: literalBoolean(true) }];
  for (const input of [
    opaque, project(opaque, [literalBoolean(true)]), cross(ids, opaque), setOperation([opaque, opaque], "union-all"),
    join(orders, ids, literalBoolean(true), "unspecified"), join(ids, opaque, literalBoolean(true), "right-mark"),
    wireRelation("detachedRelOrdinal", 0),
  ]) {
    assert.throws(() => projectNamed(input, constant), /Provide inputWidth/);
    assert.deepEqual(mapping(projectNamed(input, constant, { inputWidth: 3 })), [3]);
  }
  assert.deepEqual(mapping(projectNamed(opaque, constant, { inputWidth: 0 })), [0]);
  assert.deepEqual(mapping(projectNamed(join(ids, opaque, literalBoolean(true), "left-semi"), columns)), [1]);
});

test("raw Protobuf inputs use the same widths as their decoded plans", () => {
  const raw = relationToProto(filter(orders, literalBoolean(true)));
  const wire = wireRelation(raw.relType.case, raw.relType.value);
  for (const input of [{ kind: "proto", value: raw }, wire]) {
    assert.throws(() => projectNamed(input, columns, { inputWidth: 1 }), /inputWidth 1.*2/);
    const root = projectNamed(input, columns);
    assert.equal(planToSql(encodePlan(planFromRoots([root]))),
      'SELECT src."id" AS "order_id" FROM "orders" AS src WHERE TRUE');
  }
  const emitted = wireRelation("extensionLeaf", create(Proto.ExtensionLeafRelSchema, { common: emitFields([5, 0]) }));
  assert.deepEqual(mapping(projectNamed(emitted, columns)), [2]);
  const invalid = planFromRoots([{ input: filter(emitted, fieldReference(2)), names: ["a", "b"] }]);
  assert.deepEqual(validatePlan(invalid).map(issue => issue.code), ["field-out-of-range"]);
});

test("a set with an opaque first input still checks all known widths", () => {
  const union = inputs => setOperation([opaque, ...inputs], "union-all");
  assert.deepEqual(mapping(projectNamed(union([orders]), columns)), [2]);
  const plan = planFromRoots([projectNamed(union([orders, ids]), columns)]);
  assert.deepEqual(validatePlan(plan).map(({ code, path }) => [code, path]),
    [["set-field-count", "relations[0].input.input.inputs[2]"]]);
});

test("a grouping set ID shifts the first appended column only for multiple sets", () => {
  for (const groupings of [[[0]], [[0], []]]) {
    const grouped = aggregate(orders, { groupingExpressions: [fieldReference(0)], groupings });
    const root = projectNamed(grouped, columns);
    assert.deepEqual(mapping(root), [groupings.length === 1 ? 1 : 2]);
    assert.deepEqual(validatePlan(planFromRoots([root])), []);
  }
});

test("shared inputs count once per side without expanding the whole join tree", () => {
  let input = ids;
  for (let depth = 0; depth < 30; depth++) {
    input = cross(input, input);
  }
  assert.deepEqual(mapping(projectNamed(input, columns)), [2 ** 30]);
  assert.throws(() => projectNamed(cross(input, input), columns), RangeError);
});
