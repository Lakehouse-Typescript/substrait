import { createRegistry, type JsonValue, type Registry } from "@bufbuild/protobuf";
import {
  file_google_protobuf_any,
  file_google_protobuf_duration,
  file_google_protobuf_empty,
  file_google_protobuf_field_mask,
  file_google_protobuf_struct,
  file_google_protobuf_timestamp,
  file_google_protobuf_wrappers,
} from "@bufbuild/protobuf/wkt";

export interface SubstraitJsonOptions {
  registry?: Registry;
}

const wellKnown = createRegistry(
  file_google_protobuf_any, file_google_protobuf_duration, file_google_protobuf_empty,
  file_google_protobuf_field_mask, file_google_protobuf_struct, file_google_protobuf_timestamp,
  file_google_protobuf_wrappers,
);
const combinedRegistries = new WeakMap<Registry, Registry>();

export function jsonRegistry(options?: SubstraitJsonOptions): Registry {
  if (!options?.registry) return wellKnown;
  let registry = combinedRegistries.get(options.registry);
  if (!registry) {
    registry = createRegistry(wellKnown, options.registry);
    combinedRegistries.set(options.registry, registry);
  }
  return registry;
}

export function stringifyProtoJson(value: JsonValue, indent?: number): string {
  // JSON numbers can retain the sign of zero when emitted directly.
  const rawJSON = (JSON as typeof JSON & { rawJSON(text: string): unknown }).rawJSON;
  return JSON.stringify(value, (_key, item: unknown) =>
    typeof item === "number" && Object.is(item, -0) ? rawJSON("-0") : item, indent);
}
