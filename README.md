# Substrait - Build and validate portable query plans in TypeScript

Build a query plan in TypeScript or JavaScript, validate it and send it to another engine as Protobuf bytes or JSON. The generated bindings follow Substrait v0.109.1.

Node.js 22.15+ · [`substrait` on npm](https://www.npmjs.com/package/substrait) · [Quick start](#quick-start) · [Install from source](#install-from-source) · [Execute one plan in two engines](#execute-one-plan-in-two-engines) · [Features](https://github.com/Lakehouse-Typescript/substrait/blob/main/FEATURES.md) · [Plan builders and validation](https://github.com/Lakehouse-Typescript/substrait/blob/main/GUIDE.md) · [Ecosystem](https://github.com/Lakehouse-Typescript/lakehouse-ecosystem-docs) · [Apache 2.0](LICENSE)

<a id="quickstart"></a>

## Quick start

Build and encode a plan that selects two columns using the schema of `analytics.events`. The table itself can stay on another machine.

```sh
npm install substrait
```

Save this as `example.mts` and run `node --experimental-strip-types example.mts`.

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

Decoding the plan prints `109`, the minor version of Substrait. Field positions start at zero, so `fieldReference(0)` selects `event`. Swap the two entries in `projectNamed` to reverse the output columns.

Once you have the bytes, you can use them in three ways.

- Inspect the table and fields with [`compileNamedTableQuery(bytes)`](GUIDE.md#compile-a-named-table-query).
- Run the compiled query with [`fromSubstrait` in Velox](https://github.com/Lakehouse-Typescript/velox-typescript/blob/main/docs/SUBSTRAIT.md) and a function that resolves the table name to a data source.
- Generate SQL with `planToSql(bytes)`.

## Validation

Use `validatePlan` to check field references, conditions and output names. The [bounded fetch example](https://github.com/Lakehouse-Typescript/substrait/blob/main/GUIDE.md#validate-a-bounded-fetch) shows how to verify that a plan returns the expected columns.

## Execute one plan in two engines

The [portable orders example](https://github.com/Lakehouse-Typescript/lakehouse-ecosystem-docs/blob/main/docs/guides/portable-orders.md) submits the same plan and Arrow file to Velox and DataFusion. Compare the order IDs page by page to check the filter and ordering together.

[Run a plan as SQL](https://github.com/Lakehouse-Typescript/substrait/blob/main/GUIDE.md#run-a-plan-as-sql) · [Types and relations](https://github.com/Lakehouse-Typescript/substrait/blob/main/GUIDE.md#types-expressions-and-relations) · [Protobuf JSON](https://github.com/Lakehouse-Typescript/substrait/blob/main/GUIDE.md#protobuf-json) · [Development](https://github.com/Lakehouse-Typescript/substrait/blob/main/GUIDE.md#development)

## Run the example locally

From the repository root, run `npm run demo` after installing dependencies to try the [local example](examples/quickstart.mts). The decoded plan reports minor version `109`.

## Install from source

Run these commands from the repository root to test the package in a temporary project. The final command prints `decodePlan`, confirming that the installed package exports it.

```sh
npm install
app=$(mktemp -d)
npm pack --silent --pack-destination "$app"
npm --prefix "$app" install "$app"/*.tgz
(cd "$app" && node --input-type=module -e "import { decodePlan } from 'substrait'; console.log(decodePlan.name)")
```
