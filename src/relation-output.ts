import type { RelationNode } from "./relations.js";

/** Wire reads retain the common relation properties inside the protobuf payload. */
export function relationCommon(relation: RelationNode) {
  if (relation.kind === "wire:read") return relation.value.common;
  return "common" in relation ? relation.common : undefined;
}
