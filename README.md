# Substrait — Query plans for TypeScript and JavaScript

Build, validate, and serialize Substrait query plans in TypeScript and JavaScript with Protocol Buffers. Read and write plans using the generated TypeScript bindings for Substrait v0.109.1.

Node.js 22.15+ · [`substrait` on npm][lh-pkg] · [Ecosystem][lh-hub]

[Quick start](#quickstart) · [Protobuf JSON](#protobuf-json) · [Validation](#validation) · [Features](https://github.com/Lakehouse-Typescript/substrait/blob/main/FEATURES.md) · [Development](#development) · [License](#license)

## Install

Use Node.js 22.15 or newer. Install the package as `substrait` for both
the plan builders and the generated protobuf types.

```sh
npm install substrait
```

## Quickstart

Save this as `example.mts` and run `node --experimental-strip-types example.mts`.
It builds a plan for `analytics.events`, encodes it as protobuf bytes, then
decodes those bytes and prints the minor version, `109`. The table name and
column types describe the input, so you can run this with the package alone.

```ts
import {
  decodePlan,
  encodePlan,
  fieldReference,
  i64Type,
  namedStruct,
  namedTableRead,
  planFromRoots,
  projectNamed,
  stringType,
} from "substrait";

const input = namedTableRead(
  ["analytics", "events"],
  namedStruct([
    { name: "event", type: stringType() },
    { name: "event_id", type: i64Type() },
  ]),
);

const plan = planFromRoots([
  projectNamed(input, [
    { name: "event", expression: fieldReference(0) },
    { name: "event_id", expression: fieldReference(1) },
  ]),
]);

const bytes = encodePlan(plan);
const restored = decodePlan(bytes);
console.log(restored.version?.minor); // 109
```

Field references use zero-based positions in the input schema. Here
`fieldReference(0)` selects `event` and `fieldReference(1)` selects
`event_id`. Swap the two entries in `projectNamed` to change the output order.

`planFromRoots` supplies the current spec version and the default plan execution
behavior. Use `createPlan` and `planRoot` to add plan metadata, extensions,
detached expressions, or detached relations.

Substrait projects append expressions to their input fields. `projectNamed` computes
the emit positions and root names together for flat results. Reads, filters, sorts,
fetches, projects and explicit emit mappings supply their output width. Pass
`{ inputWidth }` for other inputs. Use `project` and `emitFields` for custom
mappings and supply depth-first names for nested results.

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
`PlanValidationError` when validation finds problems.
Validation checks field references, boolean conditions, declared function
anchors, emit mappings, and flattened root names for relations with known
output schemas. Extension relations retain their wire representation.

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

## Narrow caught errors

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

## License

Apache License 2.0. See [LICENSE](LICENSE) and [THIRD_PARTY_NOTICES](THIRD_PARTY_NOTICES).

[lh-pkg]: https://www.npmjs.com/package/substrait
[lh-hub]: https://github.com/Lakehouse-Typescript/lakehouse-ecosystem-docs
