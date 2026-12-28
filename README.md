# Substrait — TypeScript query plans and Protocol Buffers

Build and validate Substrait query plans in TypeScript or JavaScript. Exchange plans as Protobuf bytes or JSON using the generated bindings for Substrait v0.109.1.

Node.js 22.15+ · [`substrait` on npm](https://www.npmjs.com/package/substrait) · [Quick start](#quick-start) · [Features](https://github.com/Lakehouse-Typescript/substrait/blob/main/FEATURES.md) · [Plan builders and validation](https://github.com/Lakehouse-Typescript/substrait/blob/main/GUIDE.md) · [Ecosystem](https://github.com/Lakehouse-Typescript/lakehouse-ecosystem-docs) · [Apache 2.0](LICENSE)

<a id="quickstart"></a>

## Quick start

```sh
npm install substrait
```

Save this as `example.mts` and run `node --experimental-strip-types example.mts`. The example describes the schema of `analytics.events`, selects two columns and round-trips the plan entirely in memory.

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

The decoded minor version is `109`. Field references start at zero, so `fieldReference(0)` selects `event`. Swap the entries in `projectNamed` to change the output order.

## Validation

Use `validatePlan` to check field references, conditions and output names. The [bounded fetch example](https://github.com/Lakehouse-Typescript/substrait/blob/main/GUIDE.md#validate-a-bounded-fetch) shows how to verify that a plan returns the expected columns.

[Run a plan as SQL](https://github.com/Lakehouse-Typescript/substrait/blob/main/GUIDE.md#run-a-plan-as-sql) · [Types and relations](https://github.com/Lakehouse-Typescript/substrait/blob/main/GUIDE.md#types-expressions-and-relations) · [Protobuf JSON](https://github.com/Lakehouse-Typescript/substrait/blob/main/GUIDE.md#protobuf-json) · [Development](https://github.com/Lakehouse-Typescript/substrait/blob/main/GUIDE.md#development)
