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

/**
 * `__proto__`, `constructor` and `prototype` are never data. Following them would hand the
 * patch the global prototypes (`add /__proto__/x` writes to every object in the process).
 */
const FORBIDDEN_SEGMENT = new Set(["__proto__", "constructor", "prototype"]);
/** RFC 6901 array indices are non-negative integers in canonical form. */
const ARRAY_INDEX = /^(0|[1-9]\d*)$/;

function parsePath(path: string): string[] {
  if (path === "") return [];
  if (!path.startsWith("/")) throw new Error(`JSON Patch path must start with '/': ${path}`);
  return path
    .slice(1)
    .split("/")
    .map((part) => part.replaceAll("~1", "/").replaceAll("~0", "~"))
    .map((part) => {
      if (FORBIDDEN_SEGMENT.has(part)) throw new Error(`JSON Patch path must not address "${part}": ${path}`);
      return part;
    });
}

function isContainer(value: unknown): value is Record<string, unknown> | unknown[] {
  return value !== null && typeof value === "object";
}

/** Own members only: inherited ones belong to the prototypes, not to the patched document. */
function hasMember(container: Record<string, unknown>, key: string): boolean {
  return Object.hasOwn(container, key);
}

function arrayIndex(key: string, path: string, exclusiveEnd: number): number {
  const index = ARRAY_INDEX.test(key) ? Number(key) : Number.NaN;
  if (!Number.isInteger(index) || index < 0 || index >= exclusiveEnd) throw new Error(`Array index out of bounds: ${path}`);
  return index;
}

function childOf(current: unknown, part: string, path: string): unknown {
  if (Array.isArray(current)) return current[arrayIndex(part, path, current.length)];
  if (isContainer(current)) {
    const record = current as Record<string, unknown>;
    if (!hasMember(record, part)) throw new Error(`Path does not exist: ${path}`);
    return record[part];
  }
  throw new Error(`Cannot traverse scalar at path: ${path}`);
}

function getAtPath(root: unknown, path: string): unknown {
  let current = root;
  for (const part of parsePath(path)) current = childOf(current, part, path);
  return current;
}

function parentAtPath(root: unknown, path: string): { parent: Record<string, unknown> | unknown[]; key: string } {
  const parts = parsePath(path);
  if (parts.length === 0) throw new Error("Root patch must use replace, remove, add or test");
  const key = parts.pop()!;
  let parent = root;
  for (const part of parts) parent = childOf(parent, part, path);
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
    parent.splice(arrayIndex(key, path, parent.length + 1), 0, value);
  } else {
    parent[key] = value;
  }
  return root;
}

function removeAtPath(root: unknown, path: string): { root: unknown; removed: unknown } {
  if (path === "") return { root: undefined, removed: root };
  const { parent, key } = parentAtPath(root, path);
  if (Array.isArray(parent)) return { root, removed: parent.splice(arrayIndex(key, path, parent.length), 1)[0] };
  if (!hasMember(parent, key)) throw new Error(`Path does not exist: ${path}`);
  const removed = parent[key];
  delete parent[key];
  return { root, removed };
}

function replaceAtPath(root: unknown, path: string, value: unknown): unknown {
  if (path === "") return value;
  const { parent, key } = parentAtPath(root, path);
  if (Array.isArray(parent)) {
    parent[arrayIndex(key, path, parent.length)] = value;
  } else {
    if (!hasMember(parent, key)) throw new Error(`Path does not exist: ${path}`);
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
