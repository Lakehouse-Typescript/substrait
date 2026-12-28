import assert from "node:assert/strict";
import test from "node:test";
import { create } from "@bufbuild/protobuf";
import {
  Proto, PlanValidationError, booleanType, createPlan, cross, decodePlan, emitFields, encodePlan,
  fetch, fieldReference, filter, i32Type, i64Type, literalBoolean, literalFP64, literalI32, literalI64,
  literalNull, literalString, namedStruct, namedTableRead, planFromRoots, planRelation, planRoot,
  planToSql, project, projectNamed, scalarFunction, sort, sortField, stringType,
} from "substrait";

const read = namedTableRead(["sales", "order"], namedStruct([
  { name: 'item"id', type: i32Type() },
  { name: "active", type: booleanType() },
  { name: "city", type: stringType("nullable") },
]));
const names = ["id", "ok", "town"];
const plan = (input = read, options = {}) => planFromRoots([{ input, names }], options);
function extensions(name, category = "comparison") {
  return {
    extensionUrns: [create(Proto.SimpleExtensionURNSchema, {
      extensionUrnAnchor: 9, urn: "extension:io.substrait:functions_" + category,
    })],
    extensions: [create(Proto.SimpleExtensionDeclarationSchema, {
      mappingType: { case: "extensionFunction", value: {
        functionAnchor: 3, extensionUrnReference: 9, name,
      } },
    })],
  };
}
const predicate = (...args) => scalarFunction(3, args, booleanType());

test("typed project appends expressions, then emit maps the current field ordinals", () => {
  const input = project(read, [literalI64(9007199254740993n), literalString("O'Brien")], {
    common: emitFields([4, 3, 0, 1]),
  });
  const active = filter(input, fieldReference(3), { common: emitFields([2, 1, 0]) });
  const sorted = sort(active, [sortField(fieldReference(0), "descending-null-first")]);
  const selected = fetch(sorted, { count: literalI64(2n), offset: literalI32(1) });
  const root = projectNamed(selected, [
    { name: "name", expression: fieldReference(2) },
    { name: 'alias"id', expression: fieldReference(1) },
  ]);
  const document = planFromRoots([root]);
  const expected = 'SELECT \'O\'\'Brien\' AS "name", CAST(9007199254740993 AS BIGINT) AS "alias""id" ' +
    'FROM "sales"."order" AS src WHERE src."active" ORDER BY src."item""id" DESC NULLS FIRST LIMIT 2 OFFSET 1';
  assert.equal(planToSql(document), expected);
  assert.equal(planToSql(decodePlan(encodePlan(document))), expected);
});

test("Spark quoting, typed NULLs and boolean literals are explicit", () => {
  const document = planFromRoots([projectNamed(read, [
    { name: "a`b", expression: literalNull(i64Type("nullable")) },
    { name: "active", expression: literalBoolean(false) },
    { name: "path", expression: literalString("a\\b") },
  ])]);
  assert.equal(planToSql(document, { dialect: "spark" }),
    "SELECT CAST(NULL AS BIGINT) AS `a``b`, FALSE AS `active`, 'a\\\\b' AS `path` FROM `sales`.`order` AS src");
  assert.match(planToSql(plan(fetch(read, { count: literalI32(0) }))), / LIMIT 0$/);
});

test("standard function URNs, signatures, type checks and null ordering", () => {
  const id = fieldReference(0);
  const city = fieldReference(2);
  for (const [fn, op] of [["equal", "="], ["not_equal", "<>"], ["lt", "<"], ["gt", ">"], ["lte", "<="], ["gte", ">="]]) {
    const sql = planToSql(plan(filter(read, predicate(id, literalI32(4))), extensions(fn + ":i32_i32")));
    assert.ok(sql.endsWith('WHERE (src."item""id" ' + op + " CAST(4 AS INTEGER))"));
  }
  for (const name of ["is_null", "is_not_null"]) {
    assert.match(planToSql(plan(filter(read, predicate(city)), extensions(name + ":any"))), /IS (NOT )?NULL/);
  }
  for (const [name, args, text] of [
    ["and", [], "TRUE"], ["or", [], "FALSE"], ["not", [fieldReference(1)], '(NOT src."active")'],
    ["and", [literalBoolean(true), literalBoolean(false)], "(TRUE AND FALSE)"],
    ["or", [literalBoolean(false), fieldReference(1)], '(FALSE OR src."active")'],
  ]) {
    assert.ok(planToSql(plan(filter(read, predicate(...args)), extensions(name, "boolean"))).endsWith("WHERE " + text));
  }
  for (const [direction, order] of [
    ["ascending-null-last", "ASC NULLS LAST"], ["descending-null-last", "DESC NULLS LAST"],
    ["ascending-null-first", "ASC NULLS FIRST"], ["descending-null-first", "DESC NULLS FIRST"],
  ]) {
    assert.ok(planToSql(plan(sort(read, [sortField(city, direction)]))).endsWith(order));
  }
});

test("invalid and unsupported plans fail before producing SQL", () => {
  assert.throws(() => planToSql(plan(filter(read, fieldReference(8)))), PlanValidationError);
  assert.throws(() => planToSql(plan(fetch(read, { count: literalI32(-1) }))), PlanValidationError);
  const one = planRoot(read, names);
  const count = literalI64(2n);
  const bounded = fetch(read, { count });
  const use = (expr) => planFromRoots([projectNamed(read, [{ name: "x", expression: expr }])]);
  const comparison = filter(read, predicate(fieldReference(0), literalI32(2)));
  const declared = extensions("equal");
  for (const candidate of [
    createPlan({ relations: [one, one] }),
    createPlan({ relations: [planRelation(read)] }),
    createPlan({ relations: [{...one, detachedExpressions: [literalBoolean(true)]}] }),
    planFromRoots([{ input: cross(read, read), names: [...names, ...names] }]),
    planFromRoots([{ input: project(read, [], {common:emitFields([])}), names: [] }]),
    plan(fetch(read, { offset: count })),
    plan(fetch(read, { count: literalI64(1n << 55n) })),
    plan(fetch(read, { count: fieldReference(0) })),
    plan(filter(bounded, fieldReference(1))),
    plan(sort(bounded, [sortField(fieldReference(0))])),
    plan(sort(read, [sortField(fieldReference(0), "clustered")])),
    use(literalNull({kind: "date"})),
    use(literalI32(3, false, 1)),
    use(literalFP64(0.25)),
    use(literalString("a\0b")),
    plan(comparison, extensions("malformed")),
    plan(comparison, extensions("lt:string_string")),
    plan(comparison, extensions("lt", "custom")),
    plan(comparison, {...declared, extensionUrns: []}),
    plan(comparison, {...declared, extensionUrns: [...declared.extensionUrns, ...declared.extensionUrns]}),
    plan(filter(read, predicate(fieldReference(0), literalString("2"))), declared),
    plan(filter(read, predicate(fieldReference(0))), extensions("not", "boolean")),
  ]) assert.throws(() => planToSql(candidate), /Unsupported Substrait SQL/);
});
