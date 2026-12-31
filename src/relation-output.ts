import type { Expression } from "./expressions.js";
import {
  emitFields, relationFromProto, relationToProto,
  type JoinType, type ProjectRelation, type RelationNode,
} from "./relations.js";

/** Wire relations retain the common properties inside the protobuf payload. */
export function relationCommon(relation: RelationNode) {
  if (!("value" in relation)) {
    return relation.common;
  }
  const node = relation.kind === "proto" ? relation.value.relType?.value : relation.value;
  return typeof node === "object" && "common" in node ? node.common : undefined;
}

/** Semi, anti and mark joins retain columns from only one input. */
export function retainedJoinInput(type: JoinType | undefined) {
  switch (type) {
    case "left-semi":
    case "left-anti":
    case "left-mark": return { side: "left", mark: type === "left-mark" } as const;
    case "right-semi":
    case "right-anti":
    case "right-mark": return { side: "right", mark: type === "right-mark" } as const;
  }
}

/** Count top-level fields after emit. A width of zero is distinct from an unknown width. */
function projectedWidth(input: RelationNode): number | undefined {
  const widths = new Map<RelationNode, number | undefined>();
  function width(node: RelationNode): number | undefined {
    if (widths.has(node)) {
      return widths.get(node);
    }
    // Shared inputs only need one traversal. Leave cycles for validatePlan to diagnose.
    widths.set(node, undefined);
    const emit = relationCommon(node)?.emitKind;
    const result = emit?.case === "emit" ? emit.value.outputMapping.length : directWidth(node);
    widths.set(node, result);
    return result;
  }

  function directWidth(node: RelationNode): number | undefined {
    switch (node.kind) {
      case "read": return node.schema.fields.length;
      case "wire:read": {
        const { projection, baseSchema } = node.value;
        return projection ? projection.select?.structItems.length : baseSchema?.struct?.types.length;
      }
      case "filter":
      case "sort":
      case "fetch": return width(node.input);
      case "project": {
        const count = width(node.input);
        return count === undefined ? undefined : count + node.expressions.length;
      }
      case "join":
      case "cross": {
        if (node.kind === "join") {
          if (node.joinType === "unspecified") {
            return undefined;
          }
          const retained = retainedJoinInput(node.joinType);
          if (retained) {
            const count = width(node[retained.side]);
            return count === undefined ? undefined : count + Number(retained.mark);
          }
        }
        const left = width(node.left);
        const right = width(node.right);
        return left === undefined || right === undefined ? undefined : left + right;
      }
      case "set":
        // All set inputs have the same width, even if one is an opaque relation.
        for (const child of node.inputs) {
          const count = width(child);
          if (count !== undefined) {
            return count;
          }
        }
        return undefined;
      case "aggregate":
        return node.groupingExpressions.length + node.measures.length + (node.groupings.length > 1 ? 1 : 0);
      default: {
        // Raw relations may decode to a supported logical operator. An unchanged
        // variant has no width information beyond the emit already checked.
        const decoded = relationFromProto(relationToProto(node));
        return decoded.kind === node.kind ? undefined : width(decoded);
      }
    }
  }

  return width(input);
}

/**
 * Select just the named expressions, in order, from a flat output.
 * Supply inputWidth for opaque inputs. It must match any known output width.
 */
export function projectNamed(
  input: RelationNode,
  columns: readonly { name: string; expression: Expression }[],
  options: { inputWidth?: number } = {},
): { input: ProjectRelation; names: string[] } {
  const inferred = projectedWidth(input);
  const width = options.inputWidth ?? inferred;
  if (width === undefined) {
    throw new TypeError("Provide inputWidth for this relation or use project with an explicit emit mapping.");
  }
  if (!Number.isSafeInteger(width) || width < 0 || width > 0x7fff_ffff) {
    throw new RangeError("inputWidth must be a non-negative INT32");
  }
  if (inferred !== undefined && width !== inferred) {
    throw new RangeError(`inputWidth ${width} does not match the relation's output width ${inferred}.`);
  }
  const common = emitFields(columns.map((_, index) => width + index));
  return {
    input: { kind: "project", input, expressions: columns.map(column => column.expression), common },
    names: columns.map(column => column.name),
  };
}
