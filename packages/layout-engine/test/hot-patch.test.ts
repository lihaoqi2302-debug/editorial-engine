import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import { PDFDocument, PDFRawStream } from "pdf-lib";
import type { EditorialDocument } from "@editorial/semantic-schema";
import { findProjectRoot, renderDocument, renderDocumentAsync, replaceDeckSlide } from "../src/index.ts";
import { parseMarkdown } from "../src/markdown.ts";

async function pageContentHashes(pdfPath: string): Promise<string[]> {
  const document = await PDFDocument.load(readFileSync(pdfPath));
  return document.getPages().map((page) => {
    const hash = createHash("sha256");
    const contents = page.node.normalizedEntries().Contents;
    if (contents) {
      for (let index = 0; index < contents.size(); index += 1) {
        const stream = document.context.lookup(contents.get(index));
        if (stream instanceof PDFRawStream) hash.update(stream.contents);
      }
    }
    return hash.digest("hex");
  });
}

function replaceParagraphText(document: EditorialDocument, oldText: string, newText: string): EditorialDocument {
  const next = structuredClone(document);
  const paragraph = next.children.find(
    (node) => node.type === "paragraph" && node.runs[0]?.type === "text" && node.runs[0].text === oldText,
  );
  if (paragraph?.type !== "paragraph" || paragraph.runs[0].type !== "text") {
    throw new Error(`Paragraph not found: ${oldText}`);
  }
  paragraph.runs[0].text = newText;
  return next;
}

const sample = "## 第一页\n\n简短一\n\n> 带可选字段的引用\n\n## 第二页\n\n简短二\n\n## 第三页\n\n简短三";

test("hot replacement keeps page order, untouched pages and a bounded file size", async () => {
  const root = findProjectRoot();
  const document = parseMarkdown(sample, { id: "hot-stable", mode: "deck" });
  const output = resolve(root, ".editorial/test-output/hot-stable.pdf");
  const full = renderDocument(document, { root, assetRoot: root, output, preview: false });
  const before = await pageContentHashes(output);
  assert.equal(before.length, 3);

  const patched = replaceParagraphText(full.renderedDocument, "简短二", "替换后的第二页正文");
  const result = await replaceDeckSlide(patched, 2, { root, assetRoot: root, output, preview: false });
  assert.equal(result.hotPatch?.applied, true);
  assert.equal(result.pageScope, "slide");
  assert.equal(result.slideIndex, 2);
  assert.equal(result.pageCount, full.pageCount);
  assert.equal(result.measurementPath, `${output}.measurements.json`);
  assert.ok(existsSync(result.measurementPath!), "hot patch must expose the final document measurements");
  assert.equal(JSON.parse(readFileSync(result.measurementPath!, "utf8")).slides.length, result.pageCount);

  const after = await pageContentHashes(output);
  assert.equal(after.length, before.length);
  assert.equal(after[0], before[0], "first page must be untouched");
  assert.equal(after[2], before[2], "third page must be untouched");
  assert.notEqual(after[1], before[1], "patched page must change");
  assert.ok(result.bytes < full.bytes * 2, `hot patch PDF ${result.bytes} vs full render ${full.bytes}`);
  assert.ok(result.reassembleDurationMs >= 0);
});

test("hot replacement falls back when the output belongs to another source document", async () => {
  const root = findProjectRoot();
  const documentA = parseMarkdown(sample, { id: "hot-source-a", mode: "deck" });
  const documentB = parseMarkdown(sample.replace("简短一", "B 的第一页").replace("简短三", "B 的第三页"), { id: "hot-source-b", mode: "deck" });
  const output = resolve(root, ".editorial/test-output/hot-source.pdf");
  const fullA = renderDocument(documentA, { root, assetRoot: root, output, preview: false });
  renderDocument(documentB, { root, assetRoot: root, output, preview: false });

  const patched = replaceParagraphText(fullA.renderedDocument, "简短二", "A 替换后的第二页");
  const result = await replaceDeckSlide(patched, 2, { root, assetRoot: root, output, preview: false });
  assert.equal(result.hotPatch?.applied, false);
  assert.equal(result.hotPatch?.reason, "source-mismatch");
  assert.equal(result.pageScope, "document");
  const ast = JSON.parse(readFileSync(result.astPath, "utf8")) as EditorialDocument;
  const paragraphs = ast.children.flatMap((node) => node.type === "paragraph" && node.runs[0]?.type === "text" ? [node.runs[0].text] : []);
  assert.deepEqual(paragraphs, ["简短一", "A 替换后的第二页", "简短三"]);
});

test("hot replacement falls back to a full render when the patched slide overflows", async () => {
  const root = findProjectRoot();
  const document = parseMarkdown(sample, { id: "hot-fallback", mode: "deck" });
  const output = resolve(root, ".editorial/test-output/hot-fallback.pdf");
  const full = renderDocument(document, { root, assetRoot: root, output, preview: false });
  const patched = replaceParagraphText(full.renderedDocument, "简短二", "超长内容".repeat(1000));
  const result = await replaceDeckSlide(patched, 2, { root, assetRoot: root, output, preview: false });
  assert.equal(result.hotPatch?.applied, false);
  assert.equal(result.hotPatch?.reason, "target-overflow");
  assert.equal(result.pageScope, "document");
  assert.ok(result.reflow?.changed);
  assert.ok(result.pageCount > full.pageCount);
  assert.equal(result.deckMeasurements?.length, result.pageCount);
  assert.equal(result.deckMeasurements?.some((item) => item.overflowPt > 0.01), false);
  const ast = JSON.parse(readFileSync(result.astPath, "utf8")) as EditorialDocument;
  assert.deepEqual(JSON.parse(JSON.stringify(result.renderedDocument)), ast);
  assert.ok(result.renderedDocument.children.some((node) => node.type === "heading" && node.runs[0]?.type === "text" && node.runs[0].text.includes("续 1")));
});

test("hot replacement falls back when neighboring slide layouts would drift", async () => {
  const root = findProjectRoot();
  const markdown = "## A\n\n甲\n\n## B\n\n乙\n\n## C\n\n丙\n\n## D\n\n丁";
  const document = parseMarkdown(markdown, { id: "hot-drift", mode: "deck" });
  const output = resolve(root, ".editorial/test-output/hot-drift.pdf");
  const full = renderDocument(document, { root, assetRoot: root, output, preview: false });
  assert.deepEqual(full.renderedDocument.children.filter((node) => node.type === "paragraph").length, 4);

  const patched = structuredClone(full.renderedDocument);
  const index = patched.children.findIndex(
    (node) => node.type === "paragraph" && node.runs[0]?.type === "text" && node.runs[0].text === "乙",
  );
  const target = patched.children[index];
  assert.ok(target);
  patched.children[index] = { id: target.id, type: "quote", runs: [{ type: "text", text: "乙" }] };
  const result = await replaceDeckSlide(patched, 2, { root, assetRoot: root, output, preview: false });
  assert.equal(result.hotPatch?.applied, false);
  assert.equal(result.hotPatch?.reason, "layout-drift");
  assert.equal(result.pageScope, "document");
});

test("hot replacement keeps the page previews truthful with and without preview rendering", async () => {
  const root = findProjectRoot();
  const document = parseMarkdown(sample, { id: "hot-preview", mode: "deck" });
  const output = resolve(root, ".editorial/test-output/hot-preview.pdf");
  const full = await renderDocumentAsync(document, { root, assetRoot: root, output });
  assert.equal(full.previewPaths.length, full.pageCount);
  const digest = (path: string) => createHash("sha256").update(readFileSync(path)).digest("hex");
  const untouchedBefore = [full.previewPaths[0], full.previewPaths[2]].map(digest);
  const replacedBefore = digest(full.previewPaths[1]);

  // No preview rendering: the replaced page's old PNG would keep showing the previous slide.
  const patched = replaceParagraphText(full.renderedDocument, "简短二", "替换后的第二页正文");
  const withoutPreview = await replaceDeckSlide(patched, 2, { root, assetRoot: root, output, preview: false });
  assert.equal(withoutPreview.hotPatch?.applied, true);
  assert.deepEqual(withoutPreview.previewPaths, []);
  assert.equal(existsSync(full.previewPaths[1]), false, "the replaced page's stale preview must not survive");
  [full.previewPaths[0], full.previewPaths[2]].forEach((path) => assert.ok(existsSync(path), "untouched pages keep their previews"));

  // With preview rendering: only the replaced page gets a new PNG, the other two are byte-identical.
  const withPreview = await replaceDeckSlide(patched, 2, { root, assetRoot: root, output });
  assert.equal(withPreview.hotPatch?.applied, true);
  assert.equal(withPreview.previewPaths.length, 1);
  assert.equal(withPreview.previewPaths[0], full.previewPaths[1]);
  assert.notEqual(digest(withPreview.previewPaths[0]), replacedBefore, "the replaced page preview must show the new slide");
  assert.deepEqual([full.previewPaths[0], full.previewPaths[2]].map(digest), untouchedBefore);
});
