import assert from "node:assert/strict";
import { test } from "node:test";
import { parseMarkdown } from "@editorial/layout-engine";
import { applyJsonPatch, patchDocumentNode } from "../src/index.ts";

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
