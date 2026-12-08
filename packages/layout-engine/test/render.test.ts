import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, statSync, unlinkSync, utimesSync, writeFileSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { test } from "node:test";
import { textFromRuns } from "@editorial/semantic-schema";
import {
  findProjectRoot,
  planDeckLayouts,
  renderDocument,
  renderDocumentAsync,
  renderMarkdown,
  splitDeckSlides,
  type RenderResult,
} from "../src/index.ts";
import { parseMarkdown } from "../src/markdown.ts";
import { decodePng } from "../src/png.ts";

/** `<document id>-<hash of the output file name>-page-<n>.png`, next to the output. */
function expectedPreviewPath(output: string, documentId: string, page: number): string {
  const suffix = createHash("sha256").update(basename(output)).digest("hex").slice(0, 12);
  return resolve(dirname(output), `${documentId}-${suffix}-page-${page}.png`);
}

test("renders the A4 sample with offline fonts", () => {
  const root = findProjectRoot();
  const markdown = readFileSync(resolve(root, "examples/report.md"), "utf8");
  const result = renderMarkdown(markdown, {}, {
    root,
    assetRoot: resolve(root, "examples"),
    output: resolve(root, ".editorial/test-output/report.pdf"),
    preview: false,
  });
  assert.equal(result.mode, "a4");
  assert.ok(result.pageCount >= 2);
  assert.ok(result.bytes > 10_000);
  assert.ok(existsSync(result.pdfPath));
});

test("renders the deck sample as multiple 16:9 pages", () => {
  const root = findProjectRoot();
  const markdown = readFileSync(resolve(root, "examples/deck.md"), "utf8");
  const result = renderMarkdown(markdown, {}, {
    root,
    assetRoot: resolve(root, "examples"),
    output: resolve(root, ".editorial/test-output/deck.pdf"),
    preview: false,
  });
  assert.equal(result.mode, "deck");
  assert.ok(result.pageCount >= 5);
  assert.equal(result.deckMeasurements?.length, result.pageCount);
  assert.ok(result.measurementPath && existsSync(result.measurementPath));
  assert.ok(result.measurementTypstPath && existsSync(result.measurementTypstPath));
  for (const measurement of result.deckMeasurements ?? []) {
    assert.ok(measurement.titleHeight > 0);
    assert.ok(measurement.bodyHeight >= 0);
    assert.ok(measurement.bodyWidth > 0);
    const expectedWidth = measurement.layout === "evidence" ? 226.667 * 72 / 25.4 : 306.667 * 72 / 25.4;
    assert.ok(Math.abs(measurement.bodyWidth - expectedWidth) < 0.1);
    assert.ok(measurement.fillRatio >= 0);
    assert.ok(measurement.whitespaceRatio >= 0);
    assert.ok(Math.abs(measurement.fillRatio + measurement.whitespaceRatio - 1) < 0.000001 || measurement.overflowPt > 0);
    assert.equal(measurement.layout, planDeckLayouts(splitDeckSlides(parseMarkdown(markdown, { mode: "deck" })))[measurement.slide - 1]);
  }
  const measurementTypst = readFileSync(result.measurementTypstPath!, "utf8");
  assert.ok(measurementTypst.includes("editorial-slide-measurement"));
  assert.ok(measurementTypst.includes('"evidence"'));
  assert.ok(measurementTypst.includes('"standard"'));
});

test("automatically reflows physically overflowing paragraphs", () => {
  const root = findProjectRoot();
  const markdown = `## 自动拆页\n\n${"很长的正文".repeat(300)}`;
  const result = renderMarkdown(markdown, { mode: "deck" }, {
    root,
    assetRoot: root,
    output: resolve(root, ".editorial/test-output/reflow-deck.pdf"),
    preview: false,
  });
  assert.ok(result.reflow?.enabled);
  assert.ok(result.reflow.changed);
  assert.ok(result.reflow.passes >= 1);
  assert.ok(result.reflow.sourceNodeMap);
  assert.ok(Object.keys(result.reflow.sourceNodeMap).length >= 1);
  assert.ok(result.pageCount >= 2);
  assert.equal(result.deckMeasurements?.some((item) => item.overflowPt > 0.01), false);
  assert.ok(readFileSync(result.typstPath, "utf8").includes("续"));
  const ast = JSON.parse(readFileSync(result.astPath, "utf8"));
  assert.deepEqual(JSON.parse(JSON.stringify(result.renderedDocument)), ast);
});

test("automatically reflows styled and linked paragraphs without losing text", () => {
  const root = findProjectRoot();
  const paragraph = `前缀 **${"加粗".repeat(120)}** *${"斜体".repeat(120)}* [${"链接".repeat(120)}](https://example.com) \`${"代码".repeat(120)}\``;
  const markdown = `## 混合样式拆页\n\n${paragraph}`;
  const source = parseMarkdown(markdown, { mode: "deck" }).children.find((node) => node.type === "paragraph");
  assert.ok(source?.type === "paragraph");
  const result = renderMarkdown(markdown, { mode: "deck" }, {
    root,
    assetRoot: root,
    output: resolve(root, ".editorial/test-output/reflow-inline-deck.pdf"),
    preview: false,
  });
  assert.ok(result.pageCount >= 2);
  assert.deepEqual(result.reflow?.unresolved, []);
  assert.equal(result.deckMeasurements?.some((item) => item.overflowPt > 0.01), false);
  const renderedText = result.renderedDocument.children
    .filter((node) => node.type === "paragraph")
    .map((node) => node.type === "paragraph" ? textFromRuns(node.runs) : "")
    .join("");
  assert.equal(renderedText, textFromRuns(source.runs));
  const runs = result.renderedDocument.children.flatMap((node) => node.type === "paragraph" ? node.runs : []);
  for (const type of ["strong", "emphasis", "link", "code"]) {
    assert.ok(runs.some((run) => run.type === type), `missing ${type} runs after reflow`);
  }
  const links = runs.filter((run) => run.type === "link");
  assert.ok(links.length > 0);
  assert.ok(links.every((run) => run.href === "https://example.com"));
});

test("can disable automatic reflow for measurement diagnostics", () => {
  const root = findProjectRoot();
  const result = renderMarkdown(`## 不拆页\n\n${"很长的正文".repeat(300)}`, { mode: "deck" }, {
    root,
    assetRoot: root,
    output: resolve(root, ".editorial/test-output/no-reflow-deck.pdf"),
    preview: false,
    autoSplit: false,
  });
  assert.equal(result.reflow?.enabled, false);
  assert.ok(result.deckMeasurements?.[0]?.overflowPt);
});

test("physical slide measurement detects overflow and computes ratios", () => {
  const root = findProjectRoot();
  const document = parseMarkdown(`## 溢出测试\n\n${"很长的正文".repeat(300)}`, { mode: "deck" });
  const result = renderDocument(document, {
    root,
    assetRoot: root,
    output: resolve(root, ".editorial/test-output/overflow-deck.pdf"),
    preview: false,
    autoSplit: false,
  });
  const measurement = result.deckMeasurements?.[0];
  assert.ok(measurement);
  assert.ok(measurement.bodyHeight > measurement.bodyAvailableHeight);
  assert.ok(measurement.overflowPt > 0);
  assert.equal(measurement.fillRatio, measurement.contentHeight / measurement.availableHeight);
  assert.equal(measurement.whitespaceRatio, 0);
});

test("renders structured Top 5 diagrams from Markdown", () => {
  const root = findProjectRoot();
  const diagrams = [
    { kind: "architecture", layers: [{ label: "输入", items: ["Markdown"] }] },
    { kind: "timeline", events: [{ date: "2026", label: "发布" }] },
    { kind: "steps", items: ["解析", "编译"] },
    { kind: "bars", labels: ["A"], values: [42] },
    { kind: "kpi", metrics: [{ label: "通过率", value: 90, unit: "%" }] },
  ];
  const markdown = diagrams.map((diagram, index) => `## 图解 ${index + 1}\n\n\`\`\`diagram\n${JSON.stringify(diagram)}\n\`\`\``).join("\n\n");
  const result = renderMarkdown(markdown, { mode: "deck" }, {
    root,
    assetRoot: root,
    output: resolve(root, ".editorial/test-output/top5.pdf"),
    preview: false,
  });
  assert.equal(result.pageCount, 5);
  assert.equal(result.reflow?.changed, false);
});

test("deck rhythm never emits three consecutive identical layouts", () => {
  const document = parseMarkdown("## A\n\ntext\n\n## B\n\ntext\n\n## C\n\ntext\n\n## D\n\ntext", { mode: "deck" });
  const layouts = planDeckLayouts(splitDeckSlides(document));
  assert.deepEqual(layouts, ["standard", "standard", "statement", "standard"]);
});

test("automatic reflow preserves layouts of unmodified logical slides", () => {
  const root = findProjectRoot();
  const base = "## A\n\n甲\n\n## B\n\n乙\n\n## C\n\n丙\n\n## D\n\n丁\n\n## E\n\n戊";
  const baseline = renderMarkdown(base, { mode: "deck" }, {
    root,
    assetRoot: root,
    output: resolve(root, ".editorial/test-output/reflow-layouts-base.pdf"),
    preview: false,
  });
  const baselineLayouts = baseline.deckMeasurements?.map((item) => item.layout);
  assert.deepEqual(baselineLayouts, ["standard", "standard", "statement", "standard", "standard"]);
  const overflow = "## A\n\n甲\n\n## B\n\n乙\n\n## C\n\n" + "很长的正文".repeat(300) + "\n\n## D\n\n丁\n\n## E\n\n戊";
  const result = renderMarkdown(overflow, { mode: "deck" }, {
    root,
    assetRoot: root,
    output: resolve(root, ".editorial/test-output/reflow-layouts.pdf"),
    preview: false,
  });
  assert.ok(result.reflow?.changed);
  const layouts = result.deckMeasurements?.map((item) => item.layout) ?? [];
  assert.ok(layouts.length > baselineLayouts!.length);
  assert.equal(layouts[0], baselineLayouts![0]);
  assert.equal(layouts[1], baselineLayouts![1]);
  assert.deepEqual(layouts.slice(-2), baselineLayouts!.slice(-2));
  const continuation = result.renderedDocument.children.find((node) => node.type === "heading" && node.continuation);
  assert.ok(continuation);
});

// --- Per-page PNG previews -------------------------------------------------
// A deck render walks the automatic reflow loop, whose probe passes must not pay for PNG export.
// The converged pass used to be returned as-is, which silently dropped the previews whenever the
// reflow loop was involved (every deck render); the tests below pin the required behaviour.

const previewRoot = findProjectRoot();
const previewDir = resolve(previewRoot, ".editorial/test-output");

/** Parses the five-slide deck sample under a per-test document id. */
function deckDocument(id: string) {
  const markdown = readFileSync(resolve(previewRoot, "examples/deck.md"), "utf8");
  return parseMarkdown(markdown, { id });
}

/** Options of a deck preview render at a cheap resolution (72 ppi keeps the tests short). */
function deckOptions(outputName: string): { root: string; assetRoot: string; output: string; preview: true; ppi: number } {
  mkdirSync(previewDir, { recursive: true });
  return {
    root: previewRoot,
    assetRoot: resolve(previewRoot, "examples"),
    output: resolve(previewDir, outputName),
    preview: true,
    ppi: 72,
  };
}

/** Removes the artifacts of one render: PDF, AST, measurements and every page PNG. */
function cleanupPreviewArtifacts(result: RenderResult): void {
  const artifacts = new Set<string>([
    result.pdfPath,
    result.astPath,
    `${result.pdfPath}.ast.json`,
    `${result.pdfPath}.measurements.json`,
  ]);
  for (const previewPath of result.previewPaths) artifacts.add(previewPath);
  // A failed render can leave PNGs behind that no result references, so sweep the page range too.
  for (let page = 1; page <= 40; page += 1) {
    artifacts.add(resolve(dirname(result.pdfPath), `${result.documentId}-page-${page}.png`));
  }
  for (const artifact of artifacts) {
    try {
      unlinkSync(artifact);
    } catch {
      /* already gone */
    }
  }
}

test("deck render writes one PNG preview per page after the reflow loop converges", () => {
  const document = deckDocument("preview-deck-sync");
  const options = deckOptions("preview-deck-sync.pdf");
  let result: RenderResult | undefined;
  try {
    result = renderDocument(document, options);
    assert.equal(result.mode, "deck");
    assert.equal(result.pageCount, 5);
    // The sample fits its slides, so this result comes from the converged pass of the reflow loop
    // (the exact branch that used to return the preview-less probe result).
    assert.equal(result.reflow?.enabled, true);
    assert.equal(result.reflow?.changed, false);
    assert.equal(result.reflow?.passes, 0);

    assert.equal(
      result.previewPaths.length,
      result.pageCount,
      `expected ${result.pageCount} previews, got [${result.previewPaths.join(", ")}]`,
    );
    const previews: string[] = result.previewPaths;
    for (let page = 1; page <= result.pageCount; page += 1) {
      const previewPath = previews[page - 1];
      assert.ok(previewPath);
      assert.equal(previewPath, expectedPreviewPath(options.output, "preview-deck-sync", page));
      assert.ok(existsSync(previewPath), `missing preview for page ${page}: ${previewPath}`);
      assert.ok(statSync(previewPath).size > 0, `empty preview for page ${page}`);
    }
    // The names depend on the output file name only. The same render at another checkout path
    // (another platform) therefore produces the same names, and the two manifests can be paired.
    const elsewhere = expectedPreviewPath(resolve(dirname(options.output), "other-place", "preview-deck-sync.pdf"), "preview-deck-sync", 1);
    assert.equal(basename(elsewhere), basename(previews[0]!));
    assert.ok(result.previewDurationMs > 0, `expected a real preview duration, got ${result.previewDurationMs}`);
    assert.ok(result.previewDurationMs <= result.durationMs);

    // The returned Typst source is the one the PNGs were rendered from, and matches the AST.
    assert.ok(result.typstPath.endsWith(`${result.documentId}.typ`));
    assert.ok(existsSync(result.typstPath));
    assert.deepEqual(JSON.parse(readFileSync(result.astPath, "utf8")), JSON.parse(JSON.stringify(result.renderedDocument)));

    // Page 1 really is a 16:9 raster with content on it, not a blank placeholder.
    const firstPage = decodePng(new Uint8Array(readFileSync(result.previewPaths[0]!)));
    assert.ok(firstPage.width > firstPage.height, `expected a landscape slide, got ${firstPage.width}x${firstPage.height}`);
    const aspect = firstPage.width / firstPage.height;
    assert.ok(Math.abs(aspect - 16 / 9) < 0.02, `expected a 16:9 slide, got ${firstPage.width}x${firstPage.height}`);
    assert.ok(firstPage.width >= 900, `expected a 72 ppi slide width, got ${firstPage.width}`);
    let inked = 0;
    for (let offset = 0; offset < firstPage.data.length; offset += 4) {
      if (firstPage.data[offset]! < 245 || firstPage.data[offset + 1]! < 245 || firstPage.data[offset + 2]! < 245) {
        inked += 1;
      }
    }
    const pixels = firstPage.width * firstPage.height;
    assert.ok(inked > pixels * 0.001, `preview page 1 looks blank (${inked} of ${pixels} pixels are not white)`);
  } finally {
    if (result) cleanupPreviewArtifacts(result);
  }
});

test("sync and async deck renders preview the same pages", async () => {
  const sync = deckOptions("preview-parity-sync.pdf");
  const async = deckOptions("preview-parity-async.pdf");
  let syncResult: RenderResult | undefined;
  let asyncResult: RenderResult | undefined;
  try {
    syncResult = renderDocument(deckDocument("preview-parity-sync"), sync);
    asyncResult = await renderDocumentAsync(deckDocument("preview-parity-async"), async);

    assert.equal(syncResult.execution, "sync");
    assert.equal(asyncResult.execution, "parallel");
    assert.equal(asyncResult.pageCount, syncResult.pageCount);
    assert.equal(syncResult.previewPaths.length, syncResult.pageCount);
    assert.equal(asyncResult.previewPaths.length, asyncResult.pageCount);
    assert.equal(asyncResult.previewPaths.length, syncResult.previewPaths.length);
    // Same page range, named after each render's own document id.
    syncResult.previewPaths.forEach((previewPath, index) => {
      assert.equal(previewPath, expectedPreviewPath(sync.output, "preview-parity-sync", index + 1));
    });
    asyncResult.previewPaths.forEach((previewPath, index) => {
      assert.equal(previewPath, expectedPreviewPath(async.output, "preview-parity-async", index + 1));
    });
    assert.ok(asyncResult.previewDurationMs > 0);
    for (const previewPath of asyncResult.previewPaths) {
      assert.ok(existsSync(previewPath), `missing async preview: ${previewPath}`);
      assert.ok(statSync(previewPath).size > 0, `empty async preview: ${previewPath}`);
    }
  } finally {
    if (syncResult) cleanupPreviewArtifacts(syncResult);
    if (asyncResult) cleanupPreviewArtifacts(asyncResult);
  }
});

test("a reflow that actually splits pages still previews every resulting page", async () => {
  const markdown = `## 自动拆页\n\n${"很长的正文".repeat(300)}`;
  const output = (name: string) => {
    mkdirSync(previewDir, { recursive: true });
    return resolve(previewDir, name);
  };
  let syncResult: RenderResult | undefined;
  let asyncResult: RenderResult | undefined;
  try {
    syncResult = renderDocument(parseMarkdown(markdown, { id: "preview-split-sync", mode: "deck" }), {
      root: previewRoot, assetRoot: previewRoot, output: output("preview-split-sync.pdf"), preview: true, ppi: 72,
    });
    asyncResult = await renderDocumentAsync(parseMarkdown(markdown, { id: "preview-split-async", mode: "deck" }), {
      root: previewRoot, assetRoot: previewRoot, output: output("preview-split-async.pdf"), preview: true, ppi: 72,
    });

    for (const [label, result] of [["sync", syncResult], ["async", asyncResult]] as const) {
      // The reflow loop really split this slide, so previews must follow the post-split page count.
      assert.ok(result.reflow?.changed, `${label}: expected the reflow to split the overflow slide`);
      assert.ok((result.reflow?.passes ?? 0) >= 1, `${label}: expected at least one split pass`);
      assert.ok(result.pageCount >= 2, `${label}: expected the split deck to have several pages`);
      assert.equal(result.previewPaths.length, result.pageCount, `${label}: preview count must follow the final page count`);
      assert.ok(result.previewDurationMs > 0, `${label}: expected a real preview duration`);
      for (const previewPath of result.previewPaths) {
        assert.ok(existsSync(previewPath), `${label}: missing preview ${previewPath}`);
        assert.ok(statSync(previewPath).size > 0, `${label}: empty preview ${previewPath}`);
      }
    }
    assert.equal(asyncResult.previewPaths.length, syncResult.previewPaths.length);
    assert.equal(asyncResult.pageCount, syncResult.pageCount);
  } finally {
    if (syncResult) cleanupPreviewArtifacts(syncResult);
    if (asyncResult) cleanupPreviewArtifacts(asyncResult);
  }
});

test("no-preview rerenders clear old images, including pages removed by reflow", () => {
  const root = findProjectRoot();
  const output = resolve(root, ".editorial/test-output/preview-lifecycle.pdf");
  const withPreview = renderMarkdown("## 一页\n\n甲\n\n## 二页\n\n乙\n\n## 三页\n\n丙", { id: "preview-lifecycle", mode: "deck" }, {
    root, assetRoot: root, output, preview: true, ppi: 72,
  });
  assert.equal(withPreview.pageCount, 3);
  assert.equal(withPreview.previewPaths.length, 3);
  const withoutPreview = renderMarkdown("## 一页\n\n只保留一页", { id: "preview-lifecycle", mode: "deck" }, {
    root, assetRoot: root, output, preview: false,
  });
  assert.equal(withoutPreview.pageCount, 1);
  assert.deepEqual(withoutPreview.previewPaths, []);
  for (let page = 1; page <= 4; page += 1) {
    assert.equal(existsSync(expectedPreviewPath(output, "preview-lifecycle", page)), false);
  }
});

test("a render owns every preview of its output, whichever document id wrote them", () => {
  const root = findProjectRoot();
  const output = resolve(root, ".editorial/test-output/preview-owner.pdf");
  const neighbour = resolve(root, ".editorial/test-output/preview-owner-neighbour.pdf");
  const render = (markdown: string, id: string, preview: boolean, target = output) => renderMarkdown(markdown, { id, mode: "deck" }, {
    root, assetRoot: root, output: target, preview, ppi: 72,
  });
  // A document id is a content hash by default: an edit alone renames every preview of the output.
  const first = render("## 一页\n\n甲\n\n## 二页\n\n乙", "preview-owner-first", true);
  assert.equal(first.previewPaths.length, 2);
  const second = render("## 一页\n\n改\n\n## 二页\n\n乙\n\n## 三页\n\n丙", "preview-owner-second", true);
  assert.deepEqual(second.previewPaths, [1, 2, 3].map((page) => expectedPreviewPath(output, "preview-owner-second", page)));
  for (let page = 1; page <= 2; page += 1) {
    assert.equal(existsSync(expectedPreviewPath(output, "preview-owner-first", page)), false, "previews of the previous document id are stale");
  }

  // Previews of another output in the same directory are not this render's to remove.
  const other = render("## 邻居\n\n另一个输出", "preview-owner-neighbour", true, neighbour);
  assert.equal(other.previewPaths.length, 1);
  const third = render("## 一页\n\n改\n\n## 二页\n\n乙\n\n## 三页\n\n丙", "preview-owner-second", false);
  assert.deepEqual(third.previewPaths, []);
  for (let page = 1; page <= 3; page += 1) {
    assert.equal(existsSync(expectedPreviewPath(output, "preview-owner-second", page)), false);
  }
  assert.equal(existsSync(other.previewPaths[0]), true, "another output keeps its previews");

  // A preview whose hash belongs to no PDF in the directory (its PDF was renamed or deleted,
  // or it was written under an earlier naming scheme) is an orphan: the next render sweeps it.
  const orphan = resolve(root, ".editorial/test-output/preview-owner-orphan-0123456789ab-page-1.png");
  // A ninth page of the neighbour's naming scheme is not this render's to remove, orphan or not:
  // it only names pages of its own output.
  const neighboursPreview = expectedPreviewPath(neighbour, "preview-owner-neighbour", 9);
  writeFileSync(orphan, "stale");
  const old = new Date(Date.now() - 10 * 60_000);
  utimesSync(orphan, old, old);
  const pending = resolve(root, ".editorial/test-output/preview-pending-0123456789ae-page-1.png");
  writeFileSync(pending, "fresh neighbour page whose PDF is not yet published");
  writeFileSync(neighboursPreview, "another page of the neighbour");
  const fourth = render("## 一页\n\n改\n\n## 二页\n\n乙\n\n## 三页\n\n丙", "preview-owner-second", true);
  assert.equal(fourth.previewPaths.length, 3);
  assert.equal(existsSync(orphan), false, "a preview without a PDF is swept");
  assert.equal(existsSync(neighboursPreview), true, "a preview of a PDF that still exists is not this render's to remove");
  assert.ok(existsSync(pending), "a neighbour preview survives the PDF publication window");
  unlinkSync(pending);
  unlinkSync(neighboursPreview);
  cleanupPreviewArtifacts(other);
});

test("preview: false still renders no PNG at all (deck and a4)", () => {
  const root = findProjectRoot();
  let deck: RenderResult | undefined;
  let a4: RenderResult | undefined;
  try {
    deck = renderMarkdown(readFileSync(resolve(root, "examples/deck.md"), "utf8"), { id: "no-preview-deck" }, {
      root,
      assetRoot: resolve(root, "examples"),
      output: resolve(root, ".editorial/test-output/no-preview-deck.pdf"),
      preview: false,
    });
    // The deck goes through the reflow loop: the branch that used to skip the preview entirely.
    assert.equal(deck.reflow?.enabled, true);
    assert.deepEqual(deck.previewPaths, []);
    assert.equal(deck.previewDurationMs, 0);
    for (let page = 1; page <= deck.pageCount + 2; page += 1) {
      assert.equal(existsSync(expectedPreviewPath(resolve(root, ".editorial/test-output/no-preview-deck.pdf"), "no-preview-deck", page)), false);
    }

    a4 = renderMarkdown(readFileSync(resolve(root, "examples/report.md"), "utf8"), { id: "no-preview-a4" }, {
      root,
      assetRoot: resolve(root, "examples"),
      output: resolve(root, ".editorial/test-output/no-preview-a4.pdf"),
      preview: false,
    });
    assert.equal(a4.mode, "a4");
    assert.deepEqual(a4.previewPaths, []);
    assert.equal(a4.previewDurationMs, 0);
  } finally {
    if (deck) cleanupPreviewArtifacts(deck);
    if (a4) cleanupPreviewArtifacts(a4);
  }
});
