import {
  editorialDocumentSchema,
  findNode,
  type EditorialDocument,
  type EditorialNode,
} from "@editorial/semantic-schema";
import { runMoonBit } from "../../moonbit-bridge.ts";

export type JsonPatchOperation =
  | { op: "add"; path: string; value: unknown }
  | { op: "remove"; path: string }
  | { op: "replace"; path: string; value: unknown }
  | { op: "test"; path: string; value: unknown }
  | { op: "move"; from: string; path: string }
  | { op: "copy"; from: string; path: string };

export interface HotPatchResult {
  document: EditorialDocument;
  nodeId: string;
  operationCount: number;
  durationMs: number;
}

type PatchResponse<T> = { value: T } | { removedRoot: true };

export function applyJsonPatch<T>(value: T, operations: JsonPatchOperation[]): T {
  if (!Array.isArray(operations)) throw new Error("patch_json must be an array");
  const result = runMoonBit<PatchResponse<T>>("patch", { value, operations });
  return "value" in result ? result.value : (undefined as T);
}

export function patchDocumentNode(
  document: EditorialDocument,
  nodeId: string,
  operations: JsonPatchOperation[],
): HotPatchResult {
  const started = performance.now();
  const target = findNode(document, nodeId);
  if (!target) throw new Error(`Document node not found: ${nodeId}`);
  const patchedNode = applyJsonPatch(target, operations) as EditorialNode;
  const next = structuredClone(document);
  const index = next.children.findIndex((node) => node.id === nodeId);
  next.children[index] = patchedNode;
  const validated = editorialDocumentSchema.parse(next);
  return {
    document: validated,
    nodeId,
    operationCount: operations.length,
    durationMs: Math.round(performance.now() - started),
  };
}
