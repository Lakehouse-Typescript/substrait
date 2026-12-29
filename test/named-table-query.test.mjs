import assert from "node:assert/strict";
import test from "node:test";
import { create } from "@bufbuild/protobuf";
import {
  Proto, PlanValidationError, booleanType, compileNamedTableQuery, declareFunctions, decodePlan, emitFields, encodePlan,
  fetch, fieldReference, filter, i32Type, i64Type, literalI32, literalI64, literalNull,
  namedStruct, namedTableRead, planFromRoots, planToSql, projectNamed, scalarFunction, sort,
  sortField, stringType,
} from "substrait";

const schema = namedStruct([
  { name: "id", type: i64Type() },
  { name: "active", type: booleanType() },
  { name: "city", type: stringType("nullable") },
  { name: "score", type: i32Type("nullable") },
]);
const declarations = {
  extensionUrns: [create(Proto.SimpleExtensionURNSchema, {
    extensionUrnAnchor: 3, urn: "extension:io.substrait:functions_comparison",
  })],
  extensions: [create(Proto.SimpleExtensionDeclarationSchema, {
    mappingType: { case: "extensionFunction", value: {
      functionAnchor: 9, extensionUrnReference: 3, name: "gte:i64_i64",
    } },
  })],
};
const named = ["analytics", "orders"];
const base = namedTableRead(named, schema);
const field = (index, type) => ({ kind: "field", index, type });
const literal = (type, value) => ({ kind: "literal", type, value });
const threshold = 9007199254740993n;
const recent = scalarFunction(9, [fieldReference(0), literalI64(threshold)], booleanType());

test("bind scan predicates before masks, applies emits and retains a hidden ordered key", () => {
  const read = namedTableRead(named, schema, {
    filter: fieldReference(1), bestEffortFilter: recent,
    projection: [2, 3, 0], common: emitFields([2, 0, 1]),
  });
  const ranked = sort(read, [
    sortField(fieldReference(2), "descending-null-last"),
    sortField(fieldReference(0), "ascending-null-first"),
  ]);
  const page = fetch(ranked, { count: literalI32(10), offset: literalI64(5n) });
  const root = projectNamed(page, [
    { name: "town", expression: fieldReference(1) },
    { name: "order", expression: fieldReference(0) },
    { name: "extra", expression: literalNull(stringType("nullable")) },
    { name: "same", expression: fieldReference(1) },
  ]);
  const plan = planFromRoots([root], declarations);
  const bytes = encodePlan(plan);
  const input = Buffer.concat([Buffer.of(99), bytes, Buffer.of(99)]).subarray(1, -1);
  const query = compileNamedTableQuery(input);
  assert.deepEqual(query, {
    table: named,
    fields: [
      { name: "id", type: "i64", nullable: false },
      { name: "active", type: "bool", nullable: false },
      { name: "city", type: "string", nullable: true },
      { name: "score", type: "i32", nullable: true },
    ],
    filters: [
      field(1, "bool"),
      { kind: "call", type: "bool", name: "gte", args: [field(0, "i64"), literal("i64", threshold)] },
    ],
    projection: [
      { name: "town", expression: field(2, "string") },
      { name: "order", expression: field(0, "i64") },
      { name: "extra", expression: literal("string", null) },
      { name: "same", expression: field(2, "string") },
    ],
    orderBy: [
      { direction: "descending-null-last", expression: field(3, "i32") },
      { direction: "ascending-null-first", expression: field(0, "i64") },
    ],
    fetch: { count: 10, offset: 5 },
  });
  assert.equal(query.projection[0].expression, query.projection[3].expression);
  assert.deepEqual(compileNamedTableQuery(plan), query);
  assert.deepEqual(compileNamedTableQuery(decodePlan(bytes)), query);
  const sql = planToSql(plan);
  assert.equal(planToSql(bytes), sql);
  assert.match(sql, /WHERE src."active" AND \(src."id" >= CAST\(9007199254740993 AS BIGINT\)\)/);
  assert.match(sql, /ORDER BY src."score" DESC NULLS LAST, src."id" ASC NULLS FIRST LIMIT 10 OFFSET 5$/);
});

test("a compiled query keeps its own names and supports zero and unbounded fetches", () => {
  const root = projectNamed(base, [{ name: "town", expression: fieldReference(2) }]);
  const document = planFromRoots([root]);
  const query = compileNamedTableQuery(document);
  assert.equal(query.fetch, undefined);
  assert.deepEqual(query.filters, []);
  assert.deepEqual(query.orderBy, []);
  root.names[0] = "new";
  assert.equal(query.projection[0].name, "town");
  const zero = fetch(base, { count: literalI32(0) });
  const empty = projectNamed(zero, [{ name: "id", expression: fieldReference(0) }]);
  assert.deepEqual(compileNamedTableQuery(planFromRoots([empty])).fetch, { count: 0 });
});

test("invalid ordinals, mismatched arguments and unsupported semantics fail before execution", () => {
  const root = relation => planFromRoots([{
    input: relation, names: ["id", "active", "city", "score"],
  }], declarations);
  assert.throws(() => compileNamedTableQuery(root(filter(base, fieldReference(8)))), PlanValidationError);
  const mismatch = scalarFunction(9, [fieldReference(0), literalI32(1)], booleanType());
  assert.throws(() => compileNamedTableQuery(root(filter(base, mismatch))), /signature/);
  const bounded = fetch(base, { count: literalI32(1) });
  assert.throws(() => compileNamedTableQuery(encodePlan(root(filter(bounded, recent)))), /filter after fetch/);
  assert.throws(() => compileNamedTableQuery(Uint8Array.of(10, 255)));
});

test("function declarations share URNs and preserve explicit function anchors", () => {
  const comparison = "extension:io.substrait:functions_comparison";
  const gte = { anchor: 9, name: "gte:i64_i64", urn: comparison };
  const functions = declareFunctions([
    gte, { anchor: 0, name: "lt", urn: comparison },
    { anchor: 23, name: "not", urn: "extension:io.substrait:functions_boolean" },
  ]);
  assert.deepEqual(functions.extensionUrns.map(entry => entry.extensionUrnAnchor), [1, 2]);
  assert.deepEqual(functions.extensions.map(({ mappingType: { value } }) =>
    [value.functionAnchor, value.extensionUrnReference]), [[9, 1], [0, 1], [23, 2]]);
  const root = projectNamed(filter(base, recent), [{ name: "id", expression: fieldReference(0) }]);
  assert.deepEqual(compileNamedTableQuery(encodePlan(planFromRoots([root], functions))),
    compileNamedTableQuery(planFromRoots([root], declarations)));
  assert.deepEqual(declareFunctions([]), { extensionUrns: [], extensions: [] });
  assert.throws(() => declareFunctions([gte, gte]), /Duplicate/);
  for (const anchor of [-1, 1.5, 2 ** 32]) assert.throws(() => declareFunctions([{ ...gte, anchor }]), RangeError);
  for (const extra of [{ name: "" }, { urn: " " }, { name: 3 }, { urn: null }])
    assert.throws(() => declareFunctions([{ ...gte, ...extra }]), /URN and a name/);
});

test("duplicate aliases fail before object rows can lose a column", () => {
  const plan = planFromRoots([{ input: base, names: ["id", "duplicate", "town", "duplicate"] }]);
  assert.throws(() => compileNamedTableQuery(encodePlan(plan)), /duplicate output name duplicate/);
  assert.throws(() => planToSql(plan), /duplicate output name duplicate/);
});

test("an explicit zero offset survives binary plans and SQL rendering", () => {
  const page = fetch(base, { count: literalI32(5), offset: literalI64(0n) });
  const bytes = encodePlan(planFromRoots([projectNamed(page, [{ name: "id", expression: fieldReference(0) }])]));
  assert.deepEqual(compileNamedTableQuery(bytes).fetch, { count: 5, offset: 0 });
  assert.match(planToSql(bytes), / LIMIT 5 OFFSET 0$/);
});
