import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { PDFDocument, PDFName } from "pdf-lib";
import { resolve } from "node:path";
import { test } from "node:test";
import { findProjectRoot, renderMarkdown } from "../src/index.ts";

// The Markdown fidelity tests check the AST and the Typst source. This one proves the source
// compiles and paginates: a nested list, a code block and a quote inside an item, adjacent
// inline runs, and the page-break comment, all through the real typesetter.
test("nested list content, adjacent runs and a page-break comment render through Typst", () => {
  const root = findProjectRoot();
  const markdown = [
    "---",
    "title: 保真渲染样例",
    "mode: a4",
    "---",
    "",
    "## 步骤",
    "",
    "- 第一步：解析",
    "  - 词法分析",
    "  - 语法分析",
    "    - 递归下降",
    "- 第二步：排版",
    "",
    "  ```typst",
    "  #set page(width: 210mm)",
    "  ```",
    "",
    "  > 引用第一段",
    "  > 引用第二段",
    "",
    "  第二步的补充说明。",
    "",
    "<!-- pagebreak -->",
    "",
    "第三节：**加粗**紧接`代码`与[链接](https://example.com)。",
    "",
  ].join("\n");
  const result = renderMarkdown(markdown, {}, {
    root,
    assetRoot: resolve(root, "examples"),
    output: resolve(root, ".editorial/test-output/fidelity-nested.pdf"),
  });
  // A cover, the body, and the page the comment starts.
  assert.ok(result.pageCount >= 3, `expected the cover, the body and the broken page, got ${result.pageCount}`);
  assert.equal(result.previewPaths.length, result.pageCount);
  assert.equal(result.renderedDocument.children.filter((node) => node.type === "pagebreak").length, 1);
});

test("a deck measures and renders a slide that carries a nested list", () => {
  const root = findProjectRoot();
  const markdown = "---\nmode: deck\n---\n\n## 排版步骤\n\n- 解析 Markdown\n  - 词法\n  - 语法\n- 测高\n  - 逐页测量\n\n## 下一页\n\n正文\n";
  const result = renderMarkdown(markdown, {}, {
    root,
    assetRoot: resolve(root, "examples"),
    output: resolve(root, ".editorial/test-output/fidelity-nested-deck.pdf"),
    preview: false,
  });
  assert.equal(result.mode, "deck");
  assert.equal(result.pageCount, 2);
  // Nested items count toward the slide: its physical measurement exists for every slide.
  assert.equal(result.deckMeasurements?.length, result.pageCount);
});

test("a linked Markdown image stays visible and clickable in the PDF", async (t) => {
  const root = findProjectRoot();
  const parent = resolve(root, ".editorial/test-output");
  mkdirSync(parent, { recursive: true });
  const directory = mkdtempSync(resolve(parent, "linked-image-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  writeFileSync(resolve(directory, "pixel.png"), Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64",
  ));
  const result = renderMarkdown([
    "[![Architecture](pixel.png)](https://example.com/architecture)",
    "**[![Architecture](pixel.png)](https://example.com/emphasized)**",
    "[**![Architecture](pixel.png)**](https://example.com/linked-emphasis)",
  ].join("\n\n"), {}, {
    root,
    assetRoot: directory,
    output: resolve(directory, "output.pdf"),
    preview: false,
  });
  const pdf = await PDFDocument.load(readFileSync(result.pdfPath));
  assert.ok(pdf.getPages().slice(1).every((page) => page.node.Resources()?.has(PDFName.of("XObject"))),
    "each body page must contain graphical artwork");
  const annotations = pdf.getPages().flatMap((page) => {
    const links = page.node.Annots();
    return links ? Array.from({ length: links.size() }, (_, index) => String(links.lookup(index))) : [];
  });
  for (const path of ["architecture", "emphasized", "linked-emphasis"]) {
    assert.ok(annotations.some((link) => link.includes(`https://example.com/${path}`)), `missing link for ${path}`);
  }
});

test("renders one-column and one-row Markdown tables as real tables", () => {
  const root = findProjectRoot();
  for (const mode of ["a4", "deck"] as const) {
    const result = renderMarkdown("## Table\n\n| Item |\n| --- |\n| One |\n| Two |\n\n| X | Y |\n| --- | --- |\n| One | Two |", { mode }, {
      root,
      output: resolve(root, ".editorial/test-output", `fidelity-table-tuples-${mode}.pdf`),
      preview: false,
    });
    assert.ok(result.pageCount > 0);
  }
});
