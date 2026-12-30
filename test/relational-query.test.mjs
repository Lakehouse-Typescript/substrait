import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import {
  aggregate, aggregateCall, booleanType, compileNamedTableQuery, compileRelationalQuery,
  declareFunctions, decodePlan, emitFields, encodePlan, fetch, fieldReference as field,
  filter, i32Type, i64Type, join, literalBoolean, literalI32, literalI64, literalNull,
  namedStruct, namedTableRead, planFromRoots, planToSql, project, projectNamed,
  scalarFunction, sort, sortField, stringType,
} from "substrait";

const functions = [
  ["comparison", "equal:i64_i64"], ["comparison", "equal:string_string"],
  ["boolean", "and:bool_bool"], ["comparison", "gte:i64_i64"],
  ["comparison", "lt:i64_i64"], ["arithmetic", "sum:i64"],
  ["aggregate_generic", "count"], ["aggregate_generic", "count:any"],
  ["arithmetic", "min:i64"], ["arithmetic", "max:i64"],
  ["comparison", "is_null:any"], ["comparison", "equal"], ["boolean", "and"],
  ["arithmetic", "sum"], ["arithmetic", "min:i32"], ["arithmetic", "sum:i32"],
  ["custom", "sum:i64"], ["arithmetic", "avg:i64"],
].map(([family, name], i) => ({ anchor: i + 1, urn: "extension:io.substrait:functions_" + family, name }));
const declarations = declareFunctions(functions);
const table = (name, ...fields) => namedTableRead([name], namedStruct(fields.map(([name, type]) => ({ name, type }))));
const sales = table("sales", ["city", stringType()], ["id", i64Type("nullable")], ["at", i64Type()], ["cents", i64Type("nullable")]);
const credits = table("credits", ["city", stringType()], ["id", i64Type("nullable")], ["cents", i64Type()]);
const call = (anchor, ...args) => scalarFunction(anchor, args, booleanType("nullable"));
const key = call(3, call(2, field(4), field(0)), call(1, field(1), field(5)));
const since = call(4, field(2), literalI64(1000n));
const until = call(5, field(2), literalI64(2000n));
const window = filter(sales, call(3, since, until));
const linked = join(window, credits, key, "left");
const sum = i => aggregateCall(6, [field(i)], i64Type("nullable"));
const measures = [aggregateCall(7, [], i64Type()), aggregateCall(8, [field(6)], i64Type()), sum(3), sum(6)];
const rollup = aggregate(linked, { groupingExpressions: [field(0)], groupings: [[0]], measures });
const plan = (input, names) => planFromRoots([{ input, names }], declarations);

function run(source, dialect = "ansi") {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(`
      CREATE TABLE sales (city TEXT, id INTEGER, "at" INTEGER, cents INTEGER);
      CREATE TABLE credits (city TEXT, id INTEGER, cents INTEGER);
      INSERT INTO sales VALUES
        ('A', 1, 999, 99), ('A', 9007199254740992, 1000, 7),
        ('A', 9007199254740993, 1999, 9007199254740993), ('A', 2, 2000, 99),
        ('B', 9007199254740993, 1300, -4), ('B', NULL, 1500, 2), ('C', 9, 1500, NULL);
      INSERT INTO credits VALUES ('A', 9007199254740993, 1), ('A', 9007199254740993, 3),
        ('B', 9007199254740993, 4), ('B', NULL, 500);
    `);
    const statement = db.prepare(planToSql(source, { dialect }));
    statement.setReadBigInts(true);
    return statement.all().map(row => ({ ...row }));
  } finally {
    db.close();
  }
}

test("a binary left join preserves both key parts, signed cents, unmatched groups and multiplicity", () => {
  const document = plan(sort(rollup, [sortField(field(0), "ascending-null-last")]),
    ["city", "trips", "claims", 'gross"total', "refunds"]);
  const bytes = encodePlan(document);
  const input = Buffer.concat([Buffer.of(9), bytes, Buffer.of(7)]).subarray(1, -1);
  const bound = compileRelationalQuery(input);
  assert.deepEqual(bound, compileRelationalQuery(document));
  assert.deepEqual(bound, compileRelationalQuery(decodePlan(bytes)));
  assert.equal(bound.kind, "select");
  assert.equal(bound.input.kind, "aggregate");
  assert.deepEqual(bound.input.groupBy, [0]);
  assert.deepEqual(bound.input.measures, [{ name: "count" }, { name: "count", index: 6 },
    { name: "sum", index: 3 }, { name: "sum", index: 6 }]);
  const relation = bound.input.input;
  assert.deepEqual(relation.keys, [{ left: 0, right: 0 }, { left: 1, right: 1 }]);
  assert.equal(relation.left.kind, "select");
  assert.equal(relation.left.input.kind, "scan");
  assert.equal(relation.right.kind, "scan");
  assert.deepEqual(relation.fields.map(f => f.nullable), [false, true, false, true, true, true, true]);
  assert.deepEqual(bound.fields.map(f => f.nullable), [false, false, false, true, true]);
  assert.equal(new Set(relation.fields.map(f => f.name)).size, 7);
  assert.throws(() => compileNamedTableQuery(input), /relation aggregate/);
  const rows = [
    { city: "A", trips: 3n, claims: 2n, 'gross"total': 18014398509481993n, refunds: 4n },
    { city: "B", trips: 2n, claims: 1n, 'gross"total': -2n, refunds: 4n },
    { city: "C", trips: 1n, claims: 0n, 'gross"total': null, refunds: null },
  ];
  assert.deepEqual(run(input), rows);
  assert.deepEqual(run(input, "spark"), rows);
});

test("emits translate both join inputs and the aggregate before hidden ordering and a page", () => {
  const left = project(window, [], { common: emitFields([1, 0, 3]) });
  const right = project(credits, [], { common: emitFields([2, 0, 1]) });
  const condition = call(3, call(1, field(0), field(5)), call(2, field(1), field(4)));
  const paired = join(left, right, condition, "inner", { common: emitFields([3, 1, 2]) });
  const groups = aggregate(paired, {
    groupingExpressions: [field(1)], groupings: [[0]], measures: [sum(0), sum(2)],
    common: emitFields([2, 0, 1]),
  });
  const ordered = sort(groups, [sortField(field(0), "descending-null-last")]);
  const page = fetch(ordered, { count: literalI32(1), offset: literalI32(1) });
  const document = planFromRoots([projectNamed(page, [
    { name: "refund", expression: field(2) }, { name: "town", expression: field(1) },
    { name: "missing", expression: call(11, field(0)) },
  ])], declarations);
  const query = compileRelationalQuery(document);
  assert.deepEqual(query.fetch, { count: 1, offset: 1 });
  assert.equal(query.fields.at(-1).nullable, false);
  assert.deepEqual(run(encodePlan(document)), [{ town: "B", refund: 4n, missing: 0n }]);
  const pairOnly = planFromRoots([projectNamed(join(sales, credits, key), [
    { name: "left", expression: field(0) }, { name: "right", expression: field(4) },
  ])], declarations);
  assert.equal(run(pairOnly).length, 3);
});

test("global measures preserve empty inputs and grouping-only queries preserve keys", () => {
  const empty = filter(sales, literalBoolean(false));
  const global = aggregate(empty, { measures: [
    aggregateCall(7, [], i64Type()), sum(3),
    aggregateCall(9, [field(3)], i64Type("nullable")), aggregateCall(10, [field(3)], i64Type("nullable")),
  ] });
  const doc = plan(global, ["n", "total", "low", "high"]);
  assert.deepEqual(run(encodePlan(doc)), [{ n: 0n, total: null, low: null, high: null }]);
  assert.deepEqual(compileRelationalQuery(doc).fields.map(f => f.nullable), [false, true, true, true]);
  const unique = aggregate(window, { groupings: [[0]], groupingExpressions: [field(0)] });
  const distinct = plan(sort(unique, [sortField(field(0))]), ["city"]);
  assert.deepEqual(run(distinct), [{ city: "A" }, { city: "B" }, { city: "C" }]);
  const ints = table("ints", ["x", i32Type()]);
  const widened = plan(aggregate(ints, { measures: [
    aggregateCall(15, [field(0)], i32Type("nullable")), aggregateCall(16, [field(0)], i64Type("nullable")),
  ] }), ["minimum", "sum"]);
  assert.deepEqual(compileRelationalQuery(encodePlan(widened)).fields.map(f => f.type), ["i32", "i64"]);
});

test("nested joins keep independent scopes and identical equality keys share one binding", () => {
  const repeated = call(3, call(1, field(5), field(1)), call(1, field(1), field(5)));
  const pair = join(window, credits, repeated, "left");
  const nested = join(pair, credits, call(3, call(2, field(0), field(7)), call(1, field(1), field(8))));
  const document = planFromRoots([projectNamed(nested, [
    { name: "city", expression: field(0) }, { name: "estimate", expression: field(9) },
  ])], declarations);
  const query = compileRelationalQuery(document);
  assert.deepEqual(query.input.left.keys, [{ left: 1, right: 1 }]);
  assert.deepEqual(query.input.keys, [{ left: 0, right: 0 }, { left: 1, right: 1 }]);
  assert.equal(run(document).length, 9);
  const projected = planFromRoots([projectNamed(sales, [
    { name: "nil", expression: literalNull(i64Type("nullable")) }, { name: "flag", expression: literalBoolean(true) },
  ])]);
  assert.deepEqual(compileRelationalQuery(projected).fields.map(f => f.nullable), [true, false]);
});

test("unsupported join conditions and grouping layouts fail before rendering SQL", () => {
  const names = ["city", "id", "at", "gross", "other_city", "other_id", "refund"];
  const reject = (input, message) => {
    const source = plan(input, names);
    assert.throws(() => compileRelationalQuery(source), message);
    assert.throws(() => planToSql(source), message);
  };
  reject(join(sales, credits, key, "right"), /join type/);
  reject(join(sales, credits, key, "left", { postJoinFilter: literalBoolean(true) }), /post-join/);
  reject(join(sales, credits, call(4, field(1), field(5))), /conjunction/);
  reject(join(sales, credits, call(13)), /conjunction/);
  reject(join(sales, credits, call(1, field(1), literalI64(1n))), /direct join/);
  reject(join(sales, credits, call(1, field(5), field(6))), /one key from each/);
  reject(join(sales, credits, call(3, call(1, field(1), field(5)), call(1, field(3), field(5)))), /overlapping/);
  reject(join(sales, credits, call(12, field(1), field(4))), /function or arguments/);
  const multiple = aggregate(sales, { groupings: [[0], []], groupingExpressions: [field(0)] });
  assert.throws(() => compileRelationalQuery(plan(multiple, ["city", "group_id"])), /multiple grouping sets/);
  const repeat = aggregate(sales, { groupings: [[0, 1]], groupingExpressions: [field(0), field(0)] });
  assert.throws(() => compileRelationalQuery(plan(repeat, ["first", "second"])), /duplicate grouping/);
  const expression = aggregate(sales, { groupings: [[0]], groupingExpressions: [literalI64(0n)] });
  assert.throws(() => compileRelationalQuery(plan(expression, ["key"])), /direct aggregate field/);
});

test("aggregate signatures, phases and argument kinds must describe executable measures", () => {
  const reject = (item, message) => {
    const doc = plan(aggregate(sales, { measures: [item] }), ["x"]);
    assert.throws(() => compileRelationalQuery(doc), message);
  };
  const callWith = (anchor, ...args) => aggregateCall(anchor, args, i64Type("nullable"));
  const alter = props => ({ function: { ...sum(3).function, ...props } });
  reject(alter({ phase: 1 }), /aggregate mode/);
  reject(alter({ invocation: 2 }), /aggregate mode/);
  reject(alter({ options: [{ name: "overflow", preference: ["error"] }] }), /aggregate mode/);
  reject({ ...sum(3), filter: literalBoolean(true) }, /aggregate mode/);
  reject(alter({ outputType: undefined }), /outputType/);
  reject(alter({ arguments: [{ argType: { case: "enum", value: "X" } }] }), /aggregate argument/);
  reject(callWith(6), /arity/);
  reject(callWith(7, field(0), field(0)), /arity/);
  reject(callWith(17, field(1)), /aggregate function/);
  reject(callWith(18, field(1)), /aggregate function/);
  reject(callWith(8), /count\(\*\)/);
  reject(callWith(6, field(0)), /aggregate signature/);
  reject(callWith(14, field(0)), /signed integer/);
  reject(callWith(6, literalI64(7n)), /direct aggregate/);
  reject(aggregateCall(6, [field(3)], i32Type()), /aggregate result type/);
  assert.throws(() => aggregateCall(-1, [], i64Type()), /uint32/);
  assert.throws(() => aggregateCall(2 ** 32, [], i64Type()), /uint32/);
});

test("shared boolean projections retain the same binding at every depth", () => {
  let input = table("flags", ["active", booleanType()]);
  for (let i = 0; i < 36; ++i)
    input = project(input, [call(3, field(0), field(0))], { common: emitFields([1]) });
  const result = compileRelationalQuery(encodePlan(plan(input, ["ok"])));
  assert.deepEqual(result.fields, [{ name: "ok", type: "bool", nullable: false }]);
  assert.equal(result.projection[0].args[0], result.projection[0].args[1]);
});
