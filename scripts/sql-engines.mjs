import assert from "node:assert/strict";
import { create } from "@bufbuild/protobuf";
import {
  Proto, booleanType, decodePlan, emitFields, encodePlan, fetch, fieldReference, filter, i32Type,
  literalI32, literalI64, literalString, namedStruct, namedTableRead, planFromRoots,
  planToSql, projectNamed, scalarFunction, sort, sortField, stringType,
} from "../dist/index.js";
import { SqlSession, memorySource } from "../../iceberg-sql/dist/index.js";
import { SessionContext } from "../../datafusion-typescript/dist/index.js";

const rows = [[1, "Paris"], [2, null], [3, "Oslo"], [4, "Oslo"], [5, "東京"]];
const schema = namedStruct([
  { name: "id", type: i32Type() },
  { name: "city", type: stringType("nullable") },
]);
const orders = namedTableRead(["orders"], schema);
const condition = scalarFunction(7, [fieldReference(0), literalI32(2)], booleanType());
const selected = filter(orders, condition);
const cities = namedTableRead(["orders"], schema, {
  filter: condition,
  projection: [1, 0],
  common: emitFields([0]),
});
const ordered = sort(selected, [
  sortField(fieldReference(1), "ascending-null-first"),
  sortField(fieldReference(0), "descending-null-last"),
]);
const declarations = {
  extensionUrns: [create(Proto.SimpleExtensionURNSchema, {
    extensionUrnAnchor: 1, urn: "extension:io.substrait:functions_comparison",
  })],
  extensions: [create(Proto.SimpleExtensionDeclarationSchema, {
    mappingType: { case: "extensionFunction", value: {
      functionAnchor: 7, extensionUrnReference: 1, name: "gte:i32_i32",
    } },
  })],
};
const plans = [
  [projectNamed(ordered, [
    { name: "town", expression: fieldReference(1) },
    { name: "order_id", expression: fieldReference(0) },
  ]), [[null, 2], ["Oslo", 4], ["Oslo", 3], ["東京", 5]]],
  [projectNamed(fetch(ordered, { count: literalI64(2n), offset: literalI64(1n) }), [
    { name: "order_id", expression: fieldReference(0) },
    { name: "label", expression: literalString("O'Brien") },
  ]), [[4, "O'Brien"], [3, "O'Brien"]]],
  [projectNamed(sort(cities, [sortField(fieldReference(0), "ascending-null-first")]), [
    { name: "town", expression: fieldReference(0) },
  ]), [[null], ["Oslo"], ["Oslo"], ["東京"]]],
];

const iceberg = new SqlSession().register("orders", memorySource([
  { name: "id", type: "integer" }, { name: "city", type: "string" },
], rows));
const fusion = new SessionContext();
try {
  fusion.register("orders", fusion.fromRows(rows.map(([id, city]) => ({ id, city }))));
  for (const [root, expected] of plans) {
    const plan = decodePlan(encodePlan(planFromRoots([root], declarations)));
    const sql = planToSql(plan, { dialect: "spark" });
    const result = await iceberg.query(sql);
    assert.deepEqual(result.columns.map(c => c.name), root.names);
    assert.deepEqual(result.rows, expected, sql);
    for (const text of [sql, planToSql(plan)]) {
      const records = await fusion.sql(text).toRows();
      assert.deepEqual(records.map(row => root.names.map(name => row[name])), expected, text);
    }
  }
  console.log(`${plans.length} binary Substrait plans produced matching ordered rows in Iceberg SQL and DataFusion.`);
} finally {
  await fusion.close();
}
