import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { PDFDocument } from "pdf-lib";
import { dirname, resolve } from "node:path";
import { test, type TestContext } from "node:test";
import { decodePng } from "../src/png.ts";
import { describeTemplate, findProjectRoot, parseMarkdown, parseMarkdownWithSources, renderDocument, renderMarkdown } from "../src/index.ts";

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


test("an imbalanced A4 table uses its available width while authored proportions take precedence", (t) => {
  const repeated = "该服务在工作日内需要逐项核对备份记录并标记处理负责人。".repeat(130);
  const markdown = `# 复查记录

| 项目 | 检查内容 |
| --- | --- |
| 文档留存 | ${repeated} |
`;
  const doc = parseMarkdown(markdown, { template: "knowledge-book" });
  const output = temporaryOutput(t);
  const adaptive = renderDocument(doc, { root, output, preview: false });
  assert.equal(adaptive.pageCount, 2);
  const table = doc.children.find((node) => node.type === "table");
  assert.ok(table);
  assert.equal(table.widths, undefined, "inferred widths must not change the source AST");

  table.widths = [1, 1];
  const fixed = renderDocument(doc, { root, output: resolve(dirname(output), "equal-columns.pdf"), preview: false });
  assert.equal(fixed.pageCount, 3);
  assert.match(readFileSync(fixed.typstPath, "utf8"), /widths: \(1, 1\)/);
});

test("editorial-role comments lay out custom headings without changing their text or order", (t) => {
  const markdown = sample.replace("## 最小行动", "<!-- editorial-role: actions -->\n## 接下来做什么")
    .replace("## 产出", "<!-- editorial-role: deliverable -->\n## 最终应提交什么")
    .replace("## 完成标准", "<!-- editorial-role: acceptance-criteria -->\n## 如何判定完成");
  const { document, sources } = parseMarkdownWithSources(markdown, { template: "knowledge-book" });
  const roles = document.children.filter((node) => node.type === "heading").filter((node) => node.sectionRole !== undefined);
  assert.deepEqual(roles.map((node) => node.sectionRole), ["actions", "deliverable", "acceptance-criteria"]);
  for (const heading of roles) {
    const [first, last] = sources[heading.id];
    assert.match(markdown.split("\n")[first - 1], /<!-- editorial-role:/);
    assert.match(markdown.split("\n")[last - 1], /^## /);
  }
  const result = renderDocument(document, { root, output: temporaryOutput(t), preview: false });
  assert.equal(result.pageCount, 1);
  assert.ok(result.templatePlan?.entries.some((entry) => entry.role === "actions"));
  assert.ok(result.templatePlan?.entries.some((entry) => entry.role === "paired-outcomes"));
  assert.deepEqual(result.templatePlan?.entries.flatMap((entry) => entry.nodeIds), document.children.map((node) => node.id));
  const typst = readFileSync(result.typstPath, "utf8");
  assert.match(typst, /最终应提交什么/);
  assert.match(typst, /如何判定完成/);
  assert.doesNotMatch(typst, /editorial-role:/);

  const conflictingTitles = markdown.replace("## 最终应提交什么", "## 完成标准").replace("## 如何判定完成", "## 产出");
  const explicit = describeTemplate(parseMarkdown(conflictingTitles, { template: "knowledge-book" }));
  assert.ok(explicit?.entries.some((entry) => entry.role === "paired-outcomes"));

  const long = markdown.replace("一份可读的记录。", "还有很多细节需要逐一复查。".repeat(30));
  const fallback = describeTemplate(parseMarkdown(long, { template: "knowledge-book" }));
  assert.equal(fallback?.entries.some((entry) => entry.role === "paired-outcomes"), false);
});

test("invalid or misplaced editorial-role comments produce a source error", () => {
  const parse = (markdown: string) => parseMarkdown(markdown, { template: "knowledge-book" });
  assert.throws(() => parse("# 章名\n\n<!-- editorial-role: typo -->\n## 标题"), /Unknown editorial role .*line 3/);
  assert.throws(() => parse("# 章名\n\n<!-- editorial-role: actions -->\n\n正文。"), /must precede .*heading.*line 3/);
});


test("a long explicitly marked title stays in continuous flow", (t) => {
  const title = "原示例说明这个标题特别长需要确认".repeat(45);
  const markdown = [
    "# 校样", "", "<!-- editorial-role: deliverable -->", `## ${title}`, "", "提交记录。", "",
    "<!-- editorial-role: acceptance-criteria -->", "## 核验日期", "", "日期正确。",
  ].join("\n");
  const result = renderMarkdown(markdown, { template: "knowledge-book" }, {
    root, output: temporaryOutput(t), preview: false,
  });
  assert.equal(result.templatePlan?.entries.some((entry) => entry.role === "paired-outcomes"), false);
  assert.ok(result.renderedDocument.children.some((node) => node.type === "heading"
    && node.runs.some((run) => run.type === "text" && run.text === title)));
});


test("adaptive columns cannot narrow a readable identifier into the next cell", (t) => {
  const prose = "东方反复换行的测试说明需要核对资料确保顺利";
  const markdown = [
    "# 任务清单", "", "| ID | A | B | C | D | E |", "| --- | --- | --- | --- | --- | --- |",
    `| 0123456789 | ${Array(5).fill(prose).join(" | ")} |`,
  ].join("\n");
  const document = parseMarkdown(markdown, { template: "knowledge-book" });
  const output = temporaryOutput(t);
  const adaptive = renderDocument(document, { root, output, ppi: 72 });
  const table = document.children.find((node) => node.type === "table");
  assert.ok(table);
  table.widths = [1, 1, 1, 1, 1, 1];
  const equal = renderDocument(document, { root, output: resolve(dirname(output), "table-equal.pdf"), ppi: 72 });
  assert.equal(adaptive.previewPaths.length, equal.previewPaths.length);
  assert.ok(adaptive.previewPaths.every((path, index) => readFileSync(path).equals(readFileSync(equal.previewPaths[index]))),
    "columns should stay evenly spaced when the narrower layout would overlap an identifier");
});


test("short marked sections with long unbroken text avoid side-by-side layout", () => {
  const title = "RELEASE_CANDIDATE_MANIFEST_IDENTIFIER_2026";
  for (const [heading, body] of [[title, "提交记录。"], ["提交哪些材料", title]]) {
    const markdown = [
      "# 校样", "", "<!-- editorial-role: deliverable -->", `## ${heading}`, "", body, "",
      "<!-- editorial-role: acceptance-criteria -->", "## 核验日期", "", "日期正确。",
    ].join("\n");
    const plan = describeTemplate(parseMarkdown(markdown, { template: "knowledge-book" }));
    assert.equal(plan?.entries.some((entry) => entry.role === "paired-outcomes"), false);
  }
});
