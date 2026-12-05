import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { PDFDocument } from "pdf-lib";
import { dirname, resolve } from "node:path";
import { test, type TestContext } from "node:test";
import { decodePng } from "../src/png.ts";
import { findProjectRoot, parseMarkdown, renderMarkdown } from "../src/index.ts";

const root = findProjectRoot();
function temporaryOutput(t: TestContext): string {
  const parent = resolve(root, ".editorial/test-output");
  mkdirSync(parent, { recursive: true });
  const dir = mkdtempSync(resolve(parent, "knowledge-book-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return resolve(dir, "sample.pdf");
}

const sample = [
  "# 熟悉你的工具", "", "## 何时用", "", "把耗时的重复动作记录下来。", "",
  "## 最小行动", "", "- 写下今天的第一步。", "- 隔天复查。", "",
  "## 产出", "", "一份可读的记录。", "", "## 完成标准", "", "记录包含时间与结果。", "",
  "## 对照表", "", "| 动作 | 证据 |", "| --- | --- |", "| 记录 | 有日期 |",
].join("\n");

test("one A4 knowledge-book template composes ordinary Markdown and preserves source order", (t) => {
  const baseline = parseMarkdown(sample);
  const result = renderMarkdown(sample, { template: "knowledge-book" }, {
    root, output: temporaryOutput(t),
  });
  assert.equal(result.pageCount, 1, "a short chapter starts on the first page with its body");
  assert.equal(result.renderedDocument.template, "knowledge-book");
  assert.deepEqual(result.renderedDocument.children, baseline.children);
  assert.equal(result.templatePlan?.template, "knowledge-book");
  assert.ok(result.templatePlan?.entries.some((entry) => entry.role === "chapter-lead"));
  assert.ok(result.templatePlan?.entries.some((entry) => entry.role === "actions"));
  assert.ok(result.templatePlan?.entries.some((entry) => entry.role === "paired-outcomes" && entry.nodeIds.length === 4));
  assert.ok(result.templatePlan?.entries.some((entry) => entry.role === "table"));
  assert.deepEqual(result.templatePlan?.entries.flatMap((entry) => entry.nodeIds), baseline.children.map((node) => node.id));
  const source = readFileSync(result.typstPath, "utf8");
  assert.match(source, /#knowledge-book-outcomes\(/);
});

test("book figures fit inside the page and keep their original figure caption", (t) => {
  const result = renderMarkdown("# 图解\n\n![流程图](assets/architecture.svg \"系统图\")", { template: "knowledge-book" }, {
    root, assetRoot: resolve(root, "examples"), output: temporaryOutput(t),
  });
  assert.equal(result.pageCount, 1);
  assert.ok(result.templatePlan?.entries.some((entry) => entry.role === "figure"));
  const source = readFileSync(result.typstPath, "utf8");
  assert.match(source, /#figure\(knowledge-book-artwork/);
  assert.match(source, /caption: text\("系统图"\)/);
  assert.ok(result.reportLayoutPath, "A4 diagnostics must still locate the figure");
});

test("a long outcome stays in normal flow and a book template cannot render a deck", (t) => {
  const long = sample.replace("一份可读的记录。", "篇幅较长的产出说明。".repeat(40));
  const result = renderMarkdown(long, { template: "knowledge-book" }, {
    root, output: temporaryOutput(t), preview: false,
  });
  assert.equal(result.templatePlan?.entries.some((entry) => entry.role === "paired-outcomes"), false);
  assert.throws(() => parseMarkdown(sample, { mode: "deck", template: "knowledge-book" }), /template.*requires A4/i);
});

test("the public CLI lists a whole-document template", () => {
  const result = spawnSync(process.execPath, ["--experimental-strip-types", "packages/layout-engine/src/cli.ts", "--list-templates"], {
    cwd: root, encoding: "utf8",
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).find((template: { id: string }) => template.id === "knowledge-book")?.mode, "a4");
});


test("an outcome with a short opening and a longer continuation stays in one column", (t) => {
  const continued = sample.replace("记录包含时间与结果。", "记录包含时间与结果。\n\n" + "复查时逐项核对后续记录。".repeat(30));
  const result = renderMarkdown(continued, { template: "knowledge-book" }, {
    root, output: temporaryOutput(t), preview: false,
  });
  assert.equal(result.templatePlan?.entries.some((entry) => entry.role === "paired-outcomes"), false);
});

test("a tall technical figure retains the visible marks at both ends", (t) => {
  const output = temporaryOutput(t);
  writeFileSync(resolve(dirname(output), "tall.svg"), `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 1200">
    <rect width="100" height="1200" fill="white"/>
    <rect x="0" y="0" width="100" height="50" fill="#ff0000"/>
    <rect x="0" y="1150" width="100" height="50" fill="#00ff00"/>
  </svg>`);
  const result = renderMarkdown("# 双端标记\n\n![明示上下边界](tall.svg \"顶部和底部都必须可见\")\n\n图后说明。", { template: "knowledge-book" }, {
    root, assetRoot: dirname(output), output, ppi: 72,
  });
  assert.equal(result.pageCount, 1);
  const screenshot = decodePng(readFileSync(result.previewPaths[0]));
  let red = 0;
  let green = 0;
  for (let channel = 0; channel < screenshot.data.length; channel += 4) {
    const r = screenshot.data[channel];
    const g = screenshot.data[channel + 1];
    const b = screenshot.data[channel + 2];
    if (r >= 230 && g < 40 && b < 40) red++;
    if (g >= 230 && r < 40 && b < 40) green++;
  }
  assert.ok(red > 50 && green > 50, `both end marks should be visible, red=${red}, green=${green}`);
});


test("a linked tall image still fits in a chapter and preserves the PDF link", async (t) => {
  const output = temporaryOutput(t);
  writeFileSync(resolve(dirname(output), "portrait.svg"),
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 500"><rect width="100" height="500" fill="navy"/></svg>');
  const result = renderMarkdown("# 肖像说明\n\n[![原图](portrait.svg)](https://example.com/portrait)\n\n图后正文。", { template: "knowledge-book" }, {
    root, assetRoot: dirname(output), output, preview: false,
  });
  assert.equal(result.pageCount, 1);
  const pdf = await PDFDocument.load(readFileSync(result.pdfPath));
  const annotations = pdf.getPages()[0].node.Annots();
  assert.ok(annotations);
  assert.ok(annotations.size() > 0);
  assert.match(String(annotations.lookup(0)), /https:\/\/example.com\/portrait/);
});

test("a time with an ASCII colon remains a single chapter title", (t) => {
  const result = renderMarkdown("# 12:30 前完成设备巡检\n\n先记录设备状态。", { template: "knowledge-book" }, {
    root, output: temporaryOutput(t), preview: false,
  });
  assert.match(readFileSync(result.typstPath, "utf8"), /knowledge-book-chapter\("12:30 /);
});
