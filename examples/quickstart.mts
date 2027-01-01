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
