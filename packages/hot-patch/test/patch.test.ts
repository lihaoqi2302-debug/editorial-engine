import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { parseMarkdown } from "@editorial/layout-engine";
import { textFromRuns, type InlineRun } from "@editorial/semantic-schema";
import { DocumentStore, applyJsonPatch, patchDocumentNode } from "../src/index.ts";

test("patches a semantic node by stable id", () => {
  const document = parseMarkdown("## 标题\n\n原始正文", { id: "patch-doc" });
  const paragraph = document.children.find((node) => node.type === "paragraph");
  assert.ok(paragraph);
  const result = patchDocumentNode(document, paragraph.id, [
    { op: "replace", path: "/runs/0/text", value: "替换后的正文" },
  ]);
  const updated = result.document.children.find((node) => node.id === paragraph.id);
  assert.equal(updated?.type, "paragraph");
  if (updated?.type === "paragraph") assert.equal(updated.runs[0].type, "text");
  if (updated?.type === "paragraph" && updated.runs[0].type === "text") assert.equal(updated.runs[0].text, "替换后的正文");
  assert.equal(result.operationCount, 1);
});

test("supports array add and test operations", () => {
  const value = { items: ["a"] };
  const patched = applyJsonPatch(value, [
    { op: "test", path: "/items/0", value: "a" },
    { op: "add", path: "/items/-", value: "b" },
  ]);
  assert.deepEqual(patched, { items: ["a", "b"] });
});

test("rejects patches to unknown nodes", () => {
  const document = parseMarkdown("正文", { id: "patch-doc-2" });
  assert.throws(() => patchDocumentNode(document, "missing", [{ op: "replace", path: "/runs/0/text", value: "x" }]), /not found/);
});

test("a patch can never reach the prototypes", () => {
  // `__proto__` is an accessor on every object. Following it with `add` used to write onto the
  // global `Object.prototype`, and every document handled afterwards inherited the value.
  const probe = {} as Record<string, unknown>;
  for (const [operation, pattern] of [
    [{ op: "add", path: "/__proto__/pollutedByPatch", value: "yes" }, /must not address "__proto__"/],
    [{ op: "remove", path: "/__proto__/toString" }, /must not address "__proto__"/],
    [{ op: "add", path: "/constructor/prototype/pollutedByPatch", value: "yes" }, /must not address "constructor"/],
    // `toString` is inherited, not a member of the node: it cannot be traversed either.
    [{ op: "replace", path: "/toString/x", value: 1 }, /Path does not exist/],
  ] as const) {
    assert.throws(() => applyJsonPatch({ a: 1 }, [operation]), pattern);
  }
  assert.equal(probe.pollutedByPatch, undefined);
  assert.equal(Object.hasOwn(Object.prototype, "toString"), true);
  // The same through the document-level entry point: nothing leaks into the next document.
  const document = parseMarkdown("正文", { id: "patch-proto" });
  const paragraph = document.children[0];
  assert.ok(paragraph);
  assert.throws(() => patchDocumentNode(document, paragraph.id, [{ op: "add", path: "/__proto__/mode", value: "deck" }]), /must not address/);
  assert.equal(parseMarkdown("正文").mode, "a4");
});

test("remove, copy and move operate on the node and leave the original document untouched", () => {
  const document = parseMarkdown("甲 **乙** 丙", { id: "patch-ops" });
  const paragraph = document.children[0];
  assert.ok(paragraph?.type === "paragraph");
  const patched = (operations: Parameters<typeof applyJsonPatch>[1]) => {
    const result = patchDocumentNode(document, paragraph.id, operations);
    const node = result.document.children[0];
    assert.ok(node?.type === "paragraph");
    return node.runs;
  };
  const text = (runs: readonly unknown[]) => (runs as InlineRun[]).map((run) => textFromRuns([run])).join("|");
  // The source runs are "甲 ", "乙" and " 丙": the spaces are part of the text runs.
  assert.equal(text(patched([{ op: "remove", path: "/runs/0" }])), "乙| 丙");
  assert.equal(text(patched([{ op: "copy", from: "/runs/0", path: "/runs/-" }])), "甲 |乙| 丙|甲 ");
  assert.equal(text(patched([{ op: "move", from: "/runs/2", path: "/runs/0" }])), " 丙|甲 |乙");
  assert.equal(text(document.children[0].type === "paragraph" ? document.children[0].runs : []), "甲 |乙| 丙");
  assert.throws(() => patchDocumentNode(document, paragraph.id, [{ op: "move", from: "/runs", path: "/runs/0/x" }]), /into its own child/);
});

test("array indices are canonical and bounded", () => {
  const value = { items: ["a", "b"] };
  for (const path of ["/items/0x1", "/items/1.0", "/items/ 1", "/items/1e0", "/items/+1", "/items/-0", "/items/2", "/items/-"]) {
    assert.throws(() => applyJsonPatch(value, [{ op: "replace", path, value: "x" }]), /Array index out of bounds/, path);
  }
  assert.deepEqual(applyJsonPatch(value, [{ op: "replace", path: "/items/1", value: "x" }]), { items: ["a", "x"] });
  assert.deepEqual(value, { items: ["a", "b"] });
  assert.throws(() => applyJsonPatch(value, [{ op: "replace", path: "/missing", value: "x" }]), /Path does not exist/);
  assert.throws(() => applyJsonPatch(value, [{ op: "test", path: "/items/0", value: "b" }]), /test failed/);
  assert.throws(() => applyJsonPatch(value, [{ op: "noop", path: "/items/0" } as never]), /Unsupported JSON Patch operation/);
  assert.throws(() => applyJsonPatch(value, [{ op: "add", path: "items/0", value: "b" } as never]), /must start with '\/'/);
  // Replacing a node with something that is not one is refused by the schema.
  const document = parseMarkdown("正文", { id: "patch-schema" });
  const paragraph = document.children[0];
  assert.ok(paragraph);
  assert.throws(() => patchDocumentNode(document, paragraph.id, [{ op: "replace", path: "/type", value: "list" }]), /Invalid|expected|Required/i);
});

test("decodes JSON Pointer tokens and rejects malformed escapes", () => {
  const value = { "": { "段/落~1": [1, 2] }, "~2": true };
  assert.deepEqual(applyJsonPatch(value, [
    { op: "replace", path: "//段~1落~01/1", value: 3 },
  ]), { "": { "段/落~1": [1, 3] }, "~2": true });
  for (const path of ["/~2", "/dangling~"]) {
    assert.throws(() => applyJsonPatch(value, [{ op: "add", path, value: false }]), /Invalid JSON Pointer escape/);
    assert.throws(() => applyJsonPatch(value, [{ op: "copy", from: path, path: "/destination" }]), /Invalid JSON Pointer escape/);
  }
  for (const index of ["01", "2147483648", "99999999999999999999999999999999999999999999999"]) {
    assert.throws(() => applyJsonPatch([1], [{ op: "add", path: `/${index}`, value: 2 }]), /Array index out of bounds/);
  }
});

test("tests object values independent of property order and leaves the input untouched on failure", () => {
  const value = { item: { a: 1, b: [2, 3] } };
  assert.deepEqual(applyJsonPatch(value, [{ op: "test", path: "/item", value: { b: [2, 3], a: 1 } }]), value);
  assert.throws(() => applyJsonPatch(value, [
    { op: "replace", path: "/item/a", value: 5 },
    { op: "test", path: "/item/b", value: [3, 2] },
  ]), /JSON Patch test failed at \/item\/b/);
  assert.deepEqual(value, { item: { a: 1, b: [2, 3] } });
});

test("supports removing and replacing the root and preserves copied JSON data", () => {
  const value = JSON.parse('{"item":{"__proto__":{"x":1},"constructor":2,"prototype":3,"nested":[4]}}');
  assert.equal(applyJsonPatch(value, [{ op: "remove", path: "" }]), undefined);
  assert.equal(applyJsonPatch(value, [{ op: "remove", path: "" }, { op: "add", path: "", value: null }]), null);
  const patched = applyJsonPatch(value, [
    { op: "copy", from: "/item", path: "" },
    { op: "replace", path: "/nested/0", value: 5 },
  ]);
  assert.deepEqual(patched, JSON.parse('{"__proto__":{"x":1},"constructor":2,"prototype":3,"nested":[5]}'));
  assert.deepEqual(value.item.nested, [4]);
});

test("the document store keeps split maps apart from the documents", () => {
  const workspace = mkdtempSync(join(tmpdir(), "editorial-store-"));
  try {
    const store = new DocumentStore(workspace);
    const document = (id: string) => parseMarkdown("正文", { id });
    store.save(document("a"));
    // `a.reflow` is a valid document id, and it used to be the file name of a's split map.
    store.save(document("a.reflow"));
    const mapPath = store.saveReflowMap("a", { "list-1": ["list-1-a", "list-1-b"] });
    assert.ok(mapPath?.endsWith(join("documents", "reflow", "a.json")), mapPath);
    assert.deepEqual(store.loadReflowMap("a"), { "list-1": ["list-1-a", "list-1-b"] });
    // Clearing the map of `a` used to delete the stored AST of the document `a.reflow`.
    store.clearReflowMap("a");
    assert.equal(store.loadReflowMap("a"), undefined);
    assert.equal(store.load("a.reflow").id, "a.reflow");
    // A file that is not a split map is reported as absent rather than trusted.
    store.saveReflowMap("a", { x: ["y"] });
    writeFileSync(mapPath!, JSON.stringify({ children: { not: "an array" } }), "utf8");
    assert.equal(store.loadReflowMap("a"), undefined);
    writeFileSync(mapPath!, "[]", "utf8");
    assert.equal(store.loadReflowMap("a"), undefined);
    assert.throws(() => store.load("../escape"), /Invalid document id/);
    assert.throws(() => store.load("missing"), /not found/);
  } finally {
    rmSync(workspace, { recursive: true, force: true });
  }
});
