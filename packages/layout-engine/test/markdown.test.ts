import assert from "node:assert/strict";
import { test } from "node:test";
import { parseMarkdown } from "../src/markdown.ts";

test("parses frontmatter, headings, lists, tables and diagrams", () => {
  const document = parseMarkdown(
    `---
title: 测试文档
mode: a4
theme: paper
---

## 第一节

正文包含 **粗体** 与 \`code\`。

- 第一项
- 第二项

| 名称 | 数值 |
| --- | --- |
| A | 1 |

\`\`\`diagram
{"kind":"flow","nodes":["A","B"],"edges":[["A","B"]]}
\`\`\`
`,
    { id: "test-doc" },
  );

  assert.equal(document.title, "测试文档");
  assert.equal(document.id, "test-doc");
  assert.deepEqual(document.children.map((node) => node.type), ["heading", "paragraph", "list", "table", "diagram"]);
  const list = document.children[2];
  assert.equal(list.type, "list");
  if (list.type === "list") assert.equal(list.items.length, 2);
  const table = document.children[3];
  assert.equal(table.type, "table");
  if (table.type === "table") assert.deepEqual(table.headers, ["名称", "数值"]);
});

test("does not let a list consume following sections", () => {
  const document = parseMarkdown("## A\n\n- one\n- two\n\n## B\n\nparagraph");
  assert.deepEqual(document.children.map((node) => node.type), ["heading", "list", "heading", "paragraph"]);
});

test("parses all five structured diagram kinds", () => {
  const diagrams = [
    { kind: "architecture", layers: [{ label: "输入", items: ["Markdown"] }] },
    { kind: "timeline", events: [{ date: "2026", label: "发布" }] },
    { kind: "steps", items: ["解析", "编译"] },
    { kind: "bars", labels: ["A"], values: [42] },
    { kind: "kpi", metrics: [{ label: "通过率", value: 90, unit: "%" }] },
  ];
  const document = parseMarkdown(diagrams.map((diagram) => `\`\`\`diagram\n${JSON.stringify(diagram)}\n\`\`\``).join("\n\n"), { mode: "deck" });
  assert.deepEqual(document.children.map((node) => node.type === "diagram" ? node.kind : ""), ["architecture", "timeline", "steps", "bars", "kpi"]);
});

test("keeps node ids stable when unrelated content is inserted", () => {
  const before = parseMarkdown("## A\n\nfirst\n\n## B\n\nsecond");
  const after = parseMarkdown("new opening\n\n## A\n\nfirst\n\n## B\n\nsecond");
  const ids = (document: typeof before) => document.children.map((node) => `${node.type}:${node.id}`);
  assert.deepEqual(ids(after).slice(1), ids(before));
});
