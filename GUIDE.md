# Substrait — Plan builders and validation

[Project overview](README.md) · [Quick start](README.md#quick-start) · [Features](FEATURES.md)

## Project columns

Start with the [query plan](README.md#quickstart).

`planFromRoots` supplies the current spec version and the default plan execution
behavior. Use `createPlan` and `planRoot` to add plan metadata, extensions,
detached expressions, or detached relations.

Substrait projects append expressions to their input fields. `projectNamed` counts
the top-level fields after projection and emit to locate the appended expressions.
It infers this count for reads, filters, sorts, fetches, projects, aggregates,
joins, cross products and set operations. Semi and anti joins keep one side.
Mark joins also append a boolean field.

Pass `{ inputWidth }` when the width is unknown, for example on a custom extension.
If the supplied width disagrees with a known width, `projectNamed` throws a
`RangeError`. A stale count could otherwise select an existing column under a new
name. Use `project` and `emitFields` for custom mappings and supply depth-first
names for nested results.

### Filter before selecting columns

Read active orders and return just the city. Both `filter` and `bestEffortFilter`
use the full table schema. The projection lists field positions in output order,
then `emitFields` selects positions from that projection. Here the city moves
from position 2 to position 0. `projectNamed` uses this new position.

```ts
import {
  booleanType, emitFields, fieldReference, i32Type, namedStruct, namedTableRead,
  planFromRoots, planToSql, projectNamed, stringType,
} from "substrait";

const cities = namedTableRead(["orders"], namedStruct([
  { name: "id", type: i32Type() },
  { name: "active", type: booleanType() },
  { name: "city", type: stringType() },
]), {
  filter: fieldReference(1),
  projection: [2, 0],
  common: emitFields([0]),
});
const root = projectNamed(cities, [{ name: "town", expression: fieldReference(0) }]);
console.log(planToSql(planFromRoots([root])));
// SELECT src."city" AS "town" FROM "orders" AS src WHERE src."active"
```

The SQL renderer applies both filters when present and supports top-level read
projections. Binary and JSON plans retain nested projection masks.

## Compile a named table query

Use `compileNamedTableQuery` with a plan document or encoded bytes. The result
describes the source table, its typed fields, predicates, ordering, optional
page bounds and named output expressions. Every bound field index points back
to the original table. A projection can hide a sort key while the engine
continues to order by that key. Give each output a unique name so every
column has its own property in a row object.

Use `declareFunctions` to connect the anchors in your expressions to extension
names. Functions from the same extension share a URN entry.

```ts
import {
  booleanType, compileNamedTableQuery, declareFunctions, encodePlan,
  fieldReference, filter, i64Type, literalI64, namedStruct, namedTableRead,
  planFromRoots, planToSql, projectNamed, scalarFunction,
} from "substrait";

const orders = namedTableRead(["orders"], namedStruct([{ name: "id", type: i64Type() }]));
const recent = scalarFunction(7, [fieldReference(0), literalI64(9007199254740993n)], booleanType());
const root = projectNamed(filter(orders, recent), [{ name: "order_id", expression: fieldReference(0) }]);
const bytes = encodePlan(planFromRoots([root], declareFunctions([
  { anchor: 7, urn: "extension:io.substrait:functions_comparison", name: "gte:i64_i64" },
])));
const query = compileNamedTableQuery(bytes);
console.log(query.table, query.fields, planToSql(bytes));
```

Pass `query` and a table resolver to
[`fromSubstrait` in Velox](https://github.com/Lakehouse-Typescript/velox-typescript/blob/main/docs/SUBSTRAIT.md).
The resolver receives the table name segments and source fields. It returns
a plan such as an Arrow scan. For several inputs or a grouped report, use
`compileRelationalQuery` to bind each side independently.

## Join tables and group results

This plan reports the number of paid adjustments and the total adjustment
in cents for each city. A left join keeps cities with zero matches. The
key combines city and trip ID, so different cities can reuse the same ID.
Field indexes in the join condition count all left columns first.

```ts
import {
  aggregate, aggregateCall, booleanType, compileRelationalQuery, declareFunctions,
  encodePlan, fieldReference as col, i64Type, join, namedStruct, namedTableRead,
  planFromRoots, planToSql, scalarFunction, stringType,
} from "substrait";

const key = [{ name: "city", type: stringType() }, { name: "trip", type: i64Type() }];
const rides = namedTableRead(["rides"], namedStruct(key));
const adjustments = namedTableRead(["adjustments"], namedStruct([
  ...key, { name: "cents", type: i64Type("nullable") },
]));
const functions = declareFunctions([
  { anchor: 1, urn: "extension:io.substrait:functions_comparison", name: "equal:string_string" },
  { anchor: 2, urn: "extension:io.substrait:functions_comparison", name: "equal:i64_i64" },
  { anchor: 3, urn: "extension:io.substrait:functions_boolean", name: "and:bool_bool" },
  { anchor: 4, urn: "extension:io.substrait:functions_aggregate_generic", name: "count:any" },
  { anchor: 5, urn: "extension:io.substrait:functions_arithmetic", name: "sum:i64" },
]);
const condition = scalarFunction(3, [
  scalarFunction(1, [col(0), col(2)], booleanType()),
  scalarFunction(2, [col(1), col(3)], booleanType()),
], booleanType());
const report = aggregate(join(rides, adjustments, condition, "left"), {
  groupings: [[0]],
  groupingExpressions: [col(0)],
  measures: [
    aggregateCall(4, [col(4)], i64Type()),
    aggregateCall(5, [col(4)], i64Type("nullable")),
  ],
});
const bytes = encodePlan(planFromRoots([
  { input: report, names: ["city", "paid", "total_cents"] },
], functions));
console.log(compileRelationalQuery(bytes).fields);
console.log(planToSql(bytes));
```

`compileRelationalQuery` accepts documents and binary plans. Its root
`select` carries the result names and types. Each selection evaluates filters,
ordering and a bounded page before projecting the requested columns. Field
indexes refer to the immediate input. Join keys use separate left and right
indexes, and the combined output keeps left fields followed by right fields.
Each relation applies its emit mapping before the parent binds its columns.

Use inner or left joins with one or more same-type field equalities joined by
`and`. Each field pairs with one key on the other side. NULL keys follow SQL
equality rules. Group on distinct fields in one set or use a global aggregate.
`aggregateCall` builds an initial-to-result measure. Use `count` with zero
arguments to count rows, or `count:any` with one field to count present values.
Counts and signed integer sums use i64. Integer minima and maxima keep their
input width. Sums and extrema return NULL for an empty group. Preserve exact
wide values by using `bigint` and choosing inputs with sums in signed i64 range.

## Run a plan as SQL

Use the decoded `restored` plan from the quick start. Register the named table with your SQL engine and run the returned query.

```ts
import { planToSql } from "substrait";

const sql = planToSql(restored);
const sparkSql = planToSql(restored, { dialect: "spark" });
```

The default uses ANSI double-quoted identifiers. Spark mode uses backticks and Spark string escaping. Both preserve field ordinals, emit mappings, root aliases and explicit null ordering.

When several expressions use the same projected condition, `planToSql` can
name it in a nested `SELECT`. Later projections, filters and sort keys then
reference that column. This keeps the SQL compact as projections build on
each other. The result still uses the names from the plan root.

Start with one named table and a flat schema of booleans, signed integers or strings. Apply filters and projections, one sort and one bounded fetch. Projections can select or reorder fields after the fetch. For conditions, declare the standard Substrait comparison functions (`equal`, `not_equal`, `lt`, `lte`, `gt`, `gte`, `is_null`, `is_not_null`) or boolean functions (`and`, `or`, `not`) with their extension URNs. Use matching operand types and literal nonnegative i32 or i64 row counts within JavaScript’s safe integer range.

`planToSql` runs `assertValidPlan` first. A `TypeError` identifies features outside this subset. With built Iceberg SQL and DataFusion sibling checkouts, run `npm run test:sql` to compare the ordered rows from the binary plans on both engines.

## Types, expressions, and relations

The authored TypeScript model maps every top-level type, expression, and
relation variant in the pinned schema. Constructors are provided for primitive
and nested types, literals, field references, scalar functions, and the common
logical relations: named table reads, filters, projects, fetches, joins, cross
joins, sorts, aggregates, and set operations. Literal type variations and
nested field paths are retained during conversion. For nested schemas, pass the
complete depth-first field-name list through the `namedStruct` `names` option.
This follows Substrait's schema order, including map keys before map values.

The remaining expression and relation variants use schema-discriminated nodes
with their exact generated TypeScript payloads. `wireExpression` and
`wireRelation` create these nodes directly, and `expressionFromProto` and
`relationFromProto` retain each recognized variant when reading a plan. Import
`Proto` from the package root for message schemas and enums, or import
individual generated bindings from `substrait/proto`.

Plan and extended-expression documents support binary and Protobuf JSON
conversion. `createExtendedExpression`, `expressionReference`, and
`measureReference` build standalone expression documents with schemas,
extensions, and detached trees. Binary readers support up to 512 nested
Protobuf messages. For interoperability with readers that use smaller limits,
use [detached relations and expressions](https://substrait.io/serialization/binary_serialization/#bounded-expression-nesting)
to split deep trees into smaller pieces.

## Protobuf JSON

Append this to the quick start to round-trip the same plan through JSON.

```ts
import { parsePlanJson, stringifyPlanJson } from "substrait";

const json = stringifyPlanJson(plan, 2);
const fromJson = parsePlanJson(json);
console.log(fromJson.version?.minor);
```

`stringifyExtendedExpressionJson` and `parseExtendedExpressionJson` provide the
same workflow for standalone expressions.

## Validation

`validatePlan` returns path-specific issues. `assertValidPlan` throws a
`PlanValidationError` when validation reports an issue.
Validation checks field references, boolean conditions, declared function
anchors, emit mappings, and flattened root names for relations with known
output schemas. Each grouping expression belongs to at least one grouping set.
An aggregate produces at least one column, such as a count over an empty grouping set.
Fetch bounds accept nonnegative integers. A null offset starts at the first
row and a null count selects all remaining rows. Validation checks known
types and literal values. The execution engine evaluates dynamic bounds.
Extension relations retain their wire representation.

## Validate a bounded fetch

The fetch skips ten rows and takes up to five. Its output still has the
single `id` column, so the root needs one name. Changing the row limit
leaves that check unchanged.

```js
import {
  createPlan, fetch, i32Type, literalI64, namedStruct,
  namedTableRead, planRoot, validatePlan,
} from "substrait";

const events = namedTableRead(["events"], namedStruct([{ name: "id", type: i32Type() }]));
const page = fetch(events, { offset: literalI64(10n), count: literalI64(5n) });
/** @param {string[]} names */
const plan = names => createPlan({ relations: [planRoot(page, names)] });
console.log(validatePlan(plan(["id"]))); // []
console.log(validatePlan(plan([])).map(issue => issue.code)); // ["root-name-count"]
```

The fetch skips ten rows and returns up to five. It preserves the input
column, so the root needs one name. Sort the input on a stable, unique key
before fetching successive pages.

## Inspect validation diagnostics

Each issue from `validatePlan` has a typed `PlanValidationCode`, a path
and a message. When using `assertValidPlan`, catch `PlanValidationError`
and call `error.issuesFor("root-name-count")` to find the affected roots
in traversal order.

## Check error types

Import `isPlanValidationError` from `substrait` or `substrait/errors`.
`isPlanValidationError(error)` narrows a caught value to
`PlanValidationError`. Use `error.issues` for the full diagnostic list or
`error.issuesFor(code)` to select one kind.

## Development

```sh
npm ci
npm run build
npm test
npm run test:coverage
npm run proto:check
```

The local coverage command checks 95% lines, statements, functions, and branches
for the authored runtime modules. Generated protobuf bindings are excluded from
those totals. The Substrait schema sources and pinned version are included under
`proto/`. Generate TypeScript bindings from those schemas with
`npm run proto:generate`.

### Validate a plan before execution

The semantic checks follow field references through projections and nested
names. They also exercise the depth limits for relations, expressions and
types.

```sh
npm run build
node --test test/semantic-validation.test.mjs
```
