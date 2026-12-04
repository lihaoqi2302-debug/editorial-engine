import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import { PDFDocument, PDFRawStream, decodePDFRawStream } from "pdf-lib";
import {
  findProjectRoot,
  renderDocument,
  renderDocumentAsync,
  type RenderResult,
} from "../src/index.ts";
import { parseMarkdown } from "../src/markdown.ts";

// Every artifact has to stay inside the workspace (the layout engine resolves the real path of
// the output), so all fixtures and renders live under `.editorial/test-output/render-async`.
const root = findProjectRoot();
const baseDir = resolve(root, ".editorial/test-output/render-async");

function outputPath(name: string): string {
  mkdirSync(baseDir, { recursive: true });
  return resolve(baseDir, name);
}

function readJson<T>(path: string): T {
  return JSON.parse(readFileSync(path, "utf8")) as T;
}

interface PdfFacts {
  pages: number;
  /** Pages whose content stream still contains text-showing operators. */
  textPages: number;
}

/** Page count plus a text-extractability proxy: at least one Tj/TJ operator per text page. */
async function pdfFacts(pdfPath: string): Promise<PdfFacts> {
  const document = await PDFDocument.load(readFileSync(pdfPath));
  const pages = document.getPages();
  let textPages = 0;
  for (const page of pages) {
    const contents = page.node.normalizedEntries().Contents;
    if (!contents) continue;
    let streamText = "";
    for (let index = 0; index < contents.size(); index += 1) {
      const stream = document.context.lookup(contents.get(index));
      if (stream instanceof PDFRawStream) {
        streamText += Buffer.from(decodePDFRawStream(stream).decode()).toString("latin1");
      }
    }
    if (/\bTj\b|\bTJ\b/.test(streamText)) textPages += 1;
  }
  return { pages: pages.length, textPages };
}

/**
 * The measurement report without its timing field: the two execution modes write the same
 * physical measurements, only `measurementDurationMs` is inherently different.
 */
function measurementSnapshot(path: string | undefined): unknown {
  assert.ok(path, "render result must expose a measurement path");
  assert.ok(existsSync(path), `measurement file must exist: ${path}`);
  const report = readJson<Record<string, unknown>>(path);
  return {
    version: report.version,
    source: report.source,
    unit: report.unit,
    minWhitespaceRatio: report.minWhitespaceRatio,
    slides: report.slides,
  };
}

/** Asserts that the asynchronous render produced the same artifacts as the synchronous one. */
async function assertEquivalent(syncResult: RenderResult, asyncResult: RenderResult): Promise<void> {
  assert.equal(syncResult.execution, "sync");
  assert.equal(asyncResult.execution, "parallel");
  assert.equal(asyncResult.mode, syncResult.mode);
  assert.equal(asyncResult.documentId, syncResult.documentId);

  // Written AST: byte-identical, and identical to the in-memory document.
  const syncAst = readFileSync(syncResult.astPath, "utf8");
  const asyncAst = readFileSync(asyncResult.astPath, "utf8");
  assert.equal(asyncAst, syncAst, "the written .ast.json must be byte-identical");
  assert.deepEqual(readJson(asyncResult.astPath), JSON.parse(JSON.stringify(asyncResult.renderedDocument)));
  assert.deepEqual(asyncResult.renderedDocument, syncResult.renderedDocument);

  // Physical measurements (timing field excluded).
  if (syncResult.mode === "deck") {
    assert.deepEqual(measurementSnapshot(asyncResult.measurementPath), measurementSnapshot(syncResult.measurementPath));
    assert.deepEqual(asyncResult.deckMeasurements, syncResult.deckMeasurements);
  }

  // PDF: page count and text extractability agree. Byte identity is not asserted on purpose
  // (object ordering inside the PDF files is not part of the contract).
  const syncPdf = await pdfFacts(syncResult.pdfPath);
  const asyncPdf = await pdfFacts(asyncResult.pdfPath);
  assert.equal(asyncResult.pageCount, syncResult.pageCount);
  assert.equal(asyncPdf.pages, syncPdf.pages);
  assert.equal(asyncPdf.textPages, syncPdf.textPages);
  assert.equal(syncPdf.textPages, syncPdf.pages, "every page of the sync render must carry extractable text");
  assert.ok(asyncResult.bytes > 10_000);
}

test("async deck render matches the sync render (deck-20 corpus)", async () => {
  const markdown = readFileSync(resolve(root, "benchmarks/corpus/deck-20.md"), "utf8");
  const document = parseMarkdown(markdown);
  assert.equal(document.mode, "deck");
  const common = { root, assetRoot: resolve(root, "benchmarks/corpus"), preview: false as const };

  const syncResult = renderDocument(document, { ...common, output: outputPath("deck-sync.pdf") });
  const asyncResult = await renderDocumentAsync(document, { ...common, output: outputPath("deck-async.pdf") });

  assert.equal(asyncResult.pageCount, 20);
  await assertEquivalent(syncResult, asyncResult);

  // The two Typst commands of a pass overlap, so their own durations add up to more than the
  // wall clock of the whole render. This is the direct observable of the parallel executor.
  const commandSumMs = (asyncResult.compileDurationMs ?? 0) + asyncResult.measurementDurationMs;
  assert.ok(
    commandSumMs > asyncResult.durationMs,
    `expected overlapping commands (compile ${asyncResult.compileDurationMs} ms + measure ${asyncResult.measurementDurationMs} ms) to exceed the wall clock ${asyncResult.durationMs} ms`,
  );
});

test("async A4 render matches the sync render (examples/report.md)", async () => {
  const markdown = readFileSync(resolve(root, "examples/report.md"), "utf8");
  const document = parseMarkdown(markdown);
  assert.equal(document.mode, "a4");
  const common = { root, assetRoot: resolve(root, "examples"), preview: false as const };

  const syncResult = renderDocument(document, { ...common, output: outputPath("a4-sync.pdf") });
  const asyncResult = await renderDocumentAsync(document, { ...common, output: outputPath("a4-async.pdf") });

  assert.ok(syncResult.pageCount >= 2);
  await assertEquivalent(syncResult, asyncResult);
  // A4 documents have no physical measurement, so the async path is a plain sequential compile.
  assert.equal(asyncResult.measurementDurationMs, 0);
});

test("async auto reflow splits exactly like the sync reflow (25-auto-split corpus)", async () => {
  const markdown = readFileSync(resolve(root, "benchmarks/quality-corpus/25-auto-split.md"), "utf8");
  const document = parseMarkdown(markdown, { id: "async-auto-split" });
  assert.equal(document.mode, "deck");
  const common = { root, assetRoot: resolve(root, "examples"), preview: false as const };

  const syncResult = renderDocument(document, { ...common, output: outputPath("split-sync.pdf") });
  const asyncResult = await renderDocumentAsync(document, { ...common, output: outputPath("split-async.pdf") });

  // Reflow actually happened, so the comparison below is about the split loop, not a plain pass.
  assert.ok(syncResult.reflow?.enabled);
  assert.ok(syncResult.reflow.changed, `expected the sync render to split pages (passes: ${syncResult.reflow.passes})`);
  assert.ok((syncResult.reflow.passes ?? 0) > 0);
  assert.ok(syncResult.pageCount > 1);

  // Assertions are relative (sync vs async), never against fixed continuation titles: the split
  // headings are being reworked in parallel and must not make this test brittle.
  await assertEquivalent(syncResult, asyncResult);
  assert.deepEqual(asyncResult.reflow, syncResult.reflow);
  assert.equal(asyncResult.deckMeasurements?.length, syncResult.deckMeasurements?.length);
  assert.deepEqual(asyncResult.reflow?.unresolved, syncResult.reflow?.unresolved);
  assert.deepEqual(asyncResult.reflow?.sourceNodeMap, syncResult.reflow?.sourceNodeMap);

  const continuationTitles = asyncResult.renderedDocument.children
    .filter((node) => node.type === "heading" && node.continuation !== undefined)
    .map((node) => node.type === "heading" ? node.runs : []);
  assert.ok(continuationTitles.length > 0, "auto-split must create continuation headings");
  assert.deepEqual(
    continuationTitles,
    syncResult.renderedDocument.children
      .filter((node) => node.type === "heading" && node.continuation !== undefined)
      .map((node) => node.type === "heading" ? node.runs : []),
  );
});

test("same-output async renders cannot mix PDF, AST, sources or generated assets", async () => {
  const output = outputPath("same-output-queue.pdf");
  const first = parseMarkdown("## 第一版\n\n原始正文", { id: "same-output-queue", mode: "deck" });
  const second = parseMarkdown("## 第二版\n\n最终正文", { id: "same-output-queue", mode: "deck" });
  const [left, right] = await Promise.all([
    renderDocumentAsync(first, { root, assetRoot: root, output, preview: false }),
    renderDocumentAsync(second, { root, assetRoot: root, output, preview: false }),
  ]);
  // Queue order follows call order, so the second request is the committed state.
  assert.deepEqual(left.renderedDocument, first);
  assert.deepEqual(right.renderedDocument, second);
  assert.equal(right.pageCount, 1);
  assert.deepEqual(readJson(output + ".ast.json"), JSON.parse(JSON.stringify(second)));
  assert.ok(right.typstPath.endsWith("same-output-queue.typ"));
  assert.notEqual(left.typstPath, right.typstPath, "each call owns its source snapshot");
  assert.ok(readFileSync(left.typstPath, "utf8").replaceAll("\u2060", "").includes("第一版"));
  assert.ok(readFileSync(right.typstPath, "utf8").replaceAll("\u2060", "").includes("第二版"));
  assert.ok(readFileSync(right.typstPath, "utf8").includes("最终正文"));
});

test("a single-slide async render takes the output queue of the full document", async () => {
  const document = parseMarkdown("## 一\n\n甲\n\n## 二\n\n乙\n\n## 三\n\n丙", { id: "slide-queue", mode: "deck" });
  const output = outputPath("slide-queue.pdf");
  const [full, slide] = await Promise.all([
    renderDocumentAsync(document, { root, assetRoot: root, output, preview: false }),
    renderDocumentAsync(document, { root, assetRoot: root, output, preview: false, deckSlide: 2 }),
  ]);
  // Queue order follows call order: the probe requested second is the committed state, on its own.
  assert.equal(full.pageScope, "document");
  assert.equal(full.pageCount, 3);
  assert.equal(slide.pageScope, "slide");
  assert.equal(slide.pageCount, 1);
  assert.equal((await pdfFacts(output)).pages, 1, "the single-slide PDF must be the last writer of the shared output");
  assert.deepEqual(readJson(output + ".ast.json"), JSON.parse(JSON.stringify(slide.renderedDocument)));
});

test("same document id can render different outputs concurrently without sharing sources", async () => {
  const first = parseMarkdown("## 输出甲\n\n甲内容\n\n```diagram\n{\"kind\":\"flow\",\"nodes\":[\"甲\"],\"edges\":[]}\n```", { id: "same-id-two-outputs", mode: "deck" });
  const second = parseMarkdown("## 输出乙\n\n乙内容\n\n```diagram\n{\"kind\":\"flow\",\"nodes\":[\"乙\"],\"edges\":[]}\n```", { id: "same-id-two-outputs", mode: "deck" });
  const [left, right] = await Promise.all([
    renderDocumentAsync(first, { root, assetRoot: root, output: outputPath("same-id-a.pdf"), preview: true, ppi: 72 }),
    renderDocumentAsync(second, { root, assetRoot: root, output: outputPath("same-id-b.pdf"), preview: true, ppi: 72 }),
  ]);
  assert.notEqual(left.typstPath, right.typstPath);
  assert.notEqual(left.previewPaths[0], right.previewPaths[0]);
  for (const result of [left, right]) {
    assert.equal(result.previewPaths.length, result.pageCount);
    for (const preview of result.previewPaths) assert.ok(existsSync(preview));
  }
  const source = (result: RenderResult) => readFileSync(result.typstPath, "utf8").replaceAll("\u2060", "");
  assert.ok(source(left).includes("输出甲"));
  assert.ok(source(right).includes("输出乙"));
  const diagram = (result: RenderResult) => {
    const match = source(result).match(/"(\/.editorial\/assets\/[^\"]+\.svg)"/);
    assert.ok(match?.[1]);
    return readFileSync(resolve(root, match[1].slice(1)), "utf8");
  };
  assert.ok(diagram(left).includes("甲"));
  assert.ok(diagram(right).includes("乙"));
  assert.deepEqual(readJson(left.astPath), JSON.parse(JSON.stringify(left.renderedDocument)));
  assert.deepEqual(readJson(right.astPath), JSON.parse(JSON.stringify(right.renderedDocument)));
});

test("async render surfaces a compilation failure instead of swallowing it", async () => {
  const document = parseMarkdown("## 一页\n\n第一段正文\n\n## 二页\n\n第二段正文", { id: "async-fail-compile", mode: "deck" });
  // An output path that exists as a directory: the measurement command succeeds, the compile
  // command cannot write the PDF. The sibling success must not hide the failure.
  const blockedOutput = outputPath("compile-target-is-a-directory");
  mkdirSync(blockedOutput, { recursive: true });
  const options = { root, assetRoot: root, output: blockedOutput, preview: false as const };

  assert.throws(() => renderDocument(document, options), /Typst command failed/);
  await assert.rejects(async () => await renderDocumentAsync(document, options), /Typst command failed/);
});

test("async Typst executor retries an EPERM pipe through a scratch file", () => {
  const result = spawnSync(process.execPath, [
    "--experimental-strip-types",
    "packages/layout-engine/test/fixtures/eperm-child.ts",
  ], { cwd: root, encoding: "utf8", timeout: 30_000 });
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  assert.match(result.stdout, /EPERM file fallback preserved child output/);
});

test("async render reports the same measurement failure as the sync render", async () => {
  // A corrupt image makes both commands fail; the sync path reports the measurement error because
  // it runs first, and the parallel path must prefer it too instead of racing the two errors.
  const assetRoot = outputPath("broken-assets");
  mkdirSync(assetRoot, { recursive: true });
  writeFileSync(resolve(assetRoot, "broken.png"), "this is not a png", "utf8");
  const document = parseMarkdown("## 图片页\n\n![坏图](broken.png)", { id: "async-fail-measure", mode: "deck" });
  const options = { root, assetRoot, output: outputPath("broken-image.pdf"), preview: false as const };

  let syncMessage = "";
  try {
    renderDocument(document, options);
    assert.fail("the sync render must fail on a corrupt image");
  } catch (error) {
    syncMessage = (error as Error).message;
  }
  await assert.rejects(async () => await renderDocumentAsync(document, options), (error: unknown) => {
    const message = (error as Error).message;
    assert.match(message, /Typst command failed/);
    // Same failing command (the measurement one) and the same diagnostic detail.
    assert.ok(message.includes("broken.png"), `expected the image error to be reported, got: ${message}`);
    // Per-call source directories differ by design; the compiler diagnostic itself must not.
    const normalize = (value: string) => value.replace(/\.editorial[\\/]tmp[\\/][0-9a-f]{20}[\\/]/g, ".editorial/tmp/<task>/");
    assert.equal(normalize(message), normalize(syncMessage));
    return true;
  });
});
