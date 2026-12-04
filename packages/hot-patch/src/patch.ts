import {
  editorialDocumentSchema,
  findNode,
  type EditorialDocument,
  type EditorialNode,
} from "@editorial/semantic-schema";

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

function parsePath(path: string): string[] {
  if (path === "") return [];
  if (!path.startsWith("/")) throw new Error(`JSON Patch path must start with '/': ${path}`);
  return path
    .slice(1)
    .split("/")
    .map((part) => part.replaceAll("~1", "/").replaceAll("~0", "~"));
}

function isContainer(value: unknown): value is Record<string, unknown> | unknown[] {
  return value !== null && typeof value === "object";
}

function getAtPath(root: unknown, path: string): unknown {
  let current = root;
  for (const part of parsePath(path)) {
    if (Array.isArray(current)) {
      const index = Number(part);
      if (!Number.isInteger(index) || index < 0 || index >= current.length) throw new Error(`Array index out of bounds: ${path}`);
      current = current[index];
    } else if (isContainer(current)) {
      if (!(part in current)) throw new Error(`Path does not exist: ${path}`);
      current = (current as Record<string, unknown>)[part];
    } else {
      throw new Error(`Cannot traverse scalar at path: ${path}`);
    }
  }
  return current;
}

function parentAtPath(root: unknown, path: string): { parent: Record<string, unknown> | unknown[]; key: string } {
  const parts = parsePath(path);
  if (parts.length === 0) throw new Error("Root patch must use replace, remove, add or test");
  const key = parts.pop()!;
  let parent = root;
  for (const part of parts) {
    if (Array.isArray(parent)) {
      const index = Number(part);
      if (!Number.isInteger(index) || index < 0 || index >= parent.length) throw new Error(`Array index out of bounds: ${path}`);
      parent = parent[index];
    } else if (isContainer(parent)) {
      if (!(part in parent)) throw new Error(`Path does not exist: ${path}`);
      parent = (parent as Record<string, unknown>)[part];
    } else {
      throw new Error(`Cannot traverse scalar at path: ${path}`);
    }
  }
  if (!isContainer(parent)) throw new Error(`Patch parent is not a container: ${path}`);
  return { parent, key };
}

function addAtPath(root: unknown, path: string, value: unknown): unknown {
  if (path === "") return value;
  const { parent, key } = parentAtPath(root, path);
  if (Array.isArray(parent)) {
    if (key === "-") {
      parent.push(value);
      return root;
    }
    const index = Number(key);
    if (!Number.isInteger(index) || index < 0 || index > parent.length) throw new Error(`Array index out of bounds: ${path}`);
    parent.splice(index, 0, value);
  } else {
    parent[key] = value;
  }
  return root;
}

function removeAtPath(root: unknown, path: string): { root: unknown; removed: unknown } {
  if (path === "") return { root: undefined, removed: root };
  const { parent, key } = parentAtPath(root, path);
  if (Array.isArray(parent)) {
    const index = Number(key);
    if (!Number.isInteger(index) || index < 0 || index >= parent.length) throw new Error(`Array index out of bounds: ${path}`);
    return { root, removed: parent.splice(index, 1)[0] };
  }
  if (!(key in parent)) throw new Error(`Path does not exist: ${path}`);
  const removed = parent[key];
  delete parent[key];
  return { root, removed };
}

function replaceAtPath(root: unknown, path: string, value: unknown): unknown {
  if (path === "") return value;
  const { parent, key } = parentAtPath(root, path);
  if (Array.isArray(parent)) {
    const index = Number(key);
    if (!Number.isInteger(index) || index < 0 || index >= parent.length) throw new Error(`Array index out of bounds: ${path}`);
    parent[index] = value;
  } else {
    if (!(key in parent)) throw new Error(`Path does not exist: ${path}`);
    parent[key] = value;
  }
  return root;
}

function applyOperation(root: unknown, operation: JsonPatchOperation): unknown {
  switch (operation.op) {
    case "add":
      return addAtPath(root, operation.path, structuredClone(operation.value));
    case "remove":
      return removeAtPath(root, operation.path).root;
    case "replace":
      getAtPath(root, operation.path);
      return replaceAtPath(root, operation.path, structuredClone(operation.value));
    case "test":
      if (JSON.stringify(getAtPath(root, operation.path)) !== JSON.stringify(operation.value)) {
        throw new Error(`JSON Patch test failed at ${operation.path}`);
      }
      return root;
    case "move": {
      if (operation.path.startsWith(`${operation.from}/`)) throw new Error("Cannot move a value into its own child");
      const moved = getAtPath(root, operation.from);
      const removed = removeAtPath(root, operation.from).root;
      return addAtPath(removed, operation.path, structuredClone(moved));
    }
    case "copy":
      return addAtPath(root, operation.path, structuredClone(getAtPath(root, operation.from)));
    default:
      throw new Error("Unsupported JSON Patch operation");
  }
}

export function applyJsonPatch<T>(value: T, operations: JsonPatchOperation[]): T {
  if (!Array.isArray(operations)) throw new Error("patch_json must be an array");
  let result: unknown = structuredClone(value);
  for (const operation of operations) {
    if (!operation || typeof operation !== "object" || typeof (operation as { op?: unknown }).op !== "string") {
      throw new Error("Invalid JSON Patch operation");
    }
    result = applyOperation(result, operation);
  }
  return result as T;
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
