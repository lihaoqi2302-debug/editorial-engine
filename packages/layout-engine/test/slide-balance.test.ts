/**
 * Slide balance and A4 page numbering regression tests.
 *
 * Layout contract under test
 * --------------------------
 * 1. A deck slide keeps its title + body together as ONE content group and that
 *    group is distributed vertically inside the slide's content area. Before the
 *    fix the body cell was `1fr`, so it stretched to the full page height while
 *    the text stayed top-aligned inside it: short slides (examples/deck.md page 4,
 *    an evidence page with a four-row table) filled only 18% of the page and left
 *    one 77%-tall hole at the bottom.
 * 2. The physical measurement (`editorial-slide-measurement`) is an independent
 *    measuring document: its numbers must be byte-for-byte identical before and
 *    after the distribution change, so the guard test below hardcodes the values
 *    measured from the pre-fix primitives.
 * 3. Slides that already fill or overflow the page must behave exactly as before
 *    (start at the top margin, keep overflowing, keep being detected).
 * 4. A4 page numbers are "current / total" and appear exactly once, in the header.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { findProjectRoot, renderMarkdown, type RenderResult } from "../src/index.ts";
import { decodePng, type DecodedPng } from "../src/png.ts";

const testDirectory = dirname(fileURLToPath(import.meta.url));
const root = findProjectRoot(testDirectory);
const outputRoot = resolve(root, ".editorial/test-output/slide-balance");

/** Channel-sum difference from the background that counts as "ink". */
const INK_THRESHOLD = 30;

interface InkBounds {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

function backgroundOf(png: DecodedPng): [number, number, number] {
  // The theme background is a flat fill, so the top-left pixel is the reference.
  return [png.data[0], png.data[1], png.data[2]];
}

function isInk(png: DecodedPng, background: readonly number[], x: number, y: number): boolean {
  const offset = (y * png.width + x) * 4;
  const difference =
    Math.abs(png.data[offset]! - background[0]!) +
    Math.abs(png.data[offset + 1]! - background[1]!) +
    Math.abs(png.data[offset + 2]! - background[2]!);
  return difference > INK_THRESHOLD;
}

/** Bounding box of every non-background pixel, or `undefined` for a blank page. */
function inkBounds(png: DecodedPng): InkBounds | undefined {
  const background = backgroundOf(png);
  let top = -1;
  let bottom = -1;
  let left = png.width;
  let right = -1;
  for (let y = 0; y < png.height; y += 1) {
    for (let x = 0; x < png.width; x += 1) {
      if (!isInk(png, background, x, y)) continue;
      if (top < 0) top = y;
      bottom = y;
      if (x < left) left = x;
      if (x > right) right = x;
    }
  }
  return top < 0 ? undefined : { top, bottom, left, right };
}

/** Rows (from the top) that carry ink, used to locate the title / body clusters. */
function inkRows(png: DecodedPng, from: number, to: number): number[] {
  const background = backgroundOf(png);
  const rows: number[] = [];
  for (let y = from; y <= to; y += 1) {
    for (let x = 0; x < png.width; x += 1) {
      if (isInk(png, background, x, y)) {
        rows.push(y);
        break;
      }
    }
  }
  return rows;
}

/**
 * The widest horizontal whitespace band strictly inside the content group: with
 * `editorial-slide` that band is the 6mm title/body gutter, so measuring it proves
 * the group was moved as a whole instead of the body being pushed away from a
 * top-anchored title.
 */
function largestInnerGap(png: DecodedPng, bounds: InkBounds): number {
  const rows = inkRows(png, bounds.top, bounds.bottom);
  let largest = 0;
  for (let index = 1; index < rows.length; index += 1) {
    largest = Math.max(largest, rows[index]! - rows[index - 1]! - 1);
  }
  return largest;
}

function renderInto(name: string, markdown: string, options: { autoSplit?: boolean } = {}): RenderResult {
  mkdirSync(outputRoot, { recursive: true });
  return renderMarkdown(markdown, { mode: "deck" }, {
    root,
    assetRoot: root,
    output: resolve(outputRoot, `${name}.pdf`),
    preview: true,
    ppi: 72,
    ...(options.autoSplit === false ? { autoSplit: false } : {}),
  });
}

function firstPreview(result: RenderResult): DecodedPng {
  assert.ok(result.previewPaths[0], `render produced no PNG preview (${result.pdfPath})`);
  return decodePng(readFileSync(result.previewPaths[0]!));
}

/** Four-row evidence table: the shape of examples/deck.md page 4. */
const EVIDENCE_DECK = `## 四周 MVP

| 周次 | 目标 | 硬性交付 |
| --- | --- | --- |
| Week 1 | 审美基线 | 5 页 A4 标准样张 |
| Week 2 | 高频图解 | 3 类 CeTZ + 2 类 SVG |
| Week 3 | 双轨闭环 | 离线管线 + 质检报告 |
| Week 4 | 热修补 | MCP + Patch + GitHub v0.1.0 |`;

/** Short standard-layout slide: the shape of examples/deck.md page 1. */
const STANDARD_DECK = `## 为什么重做排版底座

传统文档流程把结构、样式与导出耦合在一起，任何一次修改都可能引发整篇重排。

- 语义与版面绑定，内容无法跨渠道复用
- 字体与图像依赖作者机器，输出不可复现
- 修改一个数字需要重新生成整份 PDF
- 视觉质检发生在导出之后，修复成本高`;

test("a short evidence slide centres its title+body group instead of hugging the top", () => {
  const result = renderInto("short-evidence", EVIDENCE_DECK);
  assert.equal(result.pageCount, 1);
  assert.equal(result.deckMeasurements?.[0]?.layout, "evidence");
  const png = firstPreview(result);
  const bounds = inkBounds(png);
  assert.ok(bounds, "the evidence slide rendered no ink at all");
  const topMargin = bounds.top;
  const bottomMargin = png.height - 1 - bounds.bottom;
  const describe = `top=${topMargin}px bottom=${bottomMargin}px page=${png.height}px`;
  // Centre within 6% of the page height: the whole group is distributed, so the
  // two margins must match. (Before the fix: top=6.7%, bottom=77.4%.)
  assert.ok(
    Math.abs(topMargin - bottomMargin) <= png.height * 0.06,
    `evidence slide is not vertically centred (${describe})`,
  );
  // And the hole at the bottom is gone. Before the fix the content hugged the top
  // margin and left ~0.77 of the page empty, i.e. virtually the whole leftover
  // height sat below the group; centring splits that leftover evenly.
  assert.ok(bottomMargin < png.height * 0.5, `evidence slide still strands a hole at the bottom (${describe})`);
  const span = bounds.bottom - bounds.top;
  const leftover = png.height - span;
  assert.ok(
    bottomMargin <= leftover * 0.6,
    `the leftover height still sits below the group: bottom=${bottomMargin}px of ${leftover}px leftover (${describe})`,
  );
  // The group must stay a group: its ink height is the content height, not the page.
  assert.ok(span < png.height * 0.6, `the content group was stretched to the page (span=${span}px, ${describe})`);
});

test("a short standard slide keeps the 6mm title/body gutter while moving as one group", () => {
  const result = renderInto("short-standard", STANDARD_DECK);
  assert.equal(result.pageCount, 1);
  assert.equal(result.deckMeasurements?.[0]?.layout, "standard");
  const png = firstPreview(result);
  const bounds = inkBounds(png);
  assert.ok(bounds, "the standard slide rendered no ink at all");
  const topMargin = bounds.top;
  const bottomMargin = png.height - 1 - bounds.bottom;
  const describe = `top=${topMargin}px bottom=${bottomMargin}px page=${png.height}px`;
  assert.ok(Math.abs(topMargin - bottomMargin) <= png.height * 0.06, `standard slide is not vertically centred (${describe})`);
  assert.ok(bottomMargin < png.height * 0.5, `standard slide still strands a hole at the bottom (${describe})`);
  // ppi 72 on a 338.667mm wide deck means 1px = 1pt, and the title/body gutter is
  // 6mm = 17pt. The measured ink gap adds the title descender and the body's
  // leading, so allow 12..32px (17pt..45pt): the point is that the gutter exists
  // and was neither collapsed nor inflated.
  const gap = largestInnerGap(png, bounds);
  assert.ok(gap >= 12 && gap <= 32, `title/body gutter changed: ${gap}px between the title and the body ink`);
  // Horizontal geometry is untouched: the accent rule sits on the 16mm text margin.
  const expectedLeft = ((16 / 338.667) * png.width);
  assert.ok(
    Math.abs(bounds.left - expectedLeft) <= png.width * 0.02,
    `content left edge moved off the 16mm margin: left=${bounds.left}px expected≈${expectedLeft.toFixed(1)}px`,
  );
});

test("an overflowing slide still starts at the top margin and keeps overflowing", () => {
  const result = renderInto("overflow", `## 溢出测试\n\n${"很长的正文".repeat(400)}`, { autoSplit: false });
  assert.equal(result.pageCount, 1, "an overflowing slide must still compile to a single overfull page");
  const measurement = result.deckMeasurements?.[0];
  assert.ok(measurement && measurement.overflowPt > 0, "overflow must still be detected by the measurement document");
  const png = firstPreview(result);
  const bounds = inkBounds(png);
  assert.ok(bounds, "the overflowing slide rendered no ink at all");
  // Vertical spacing must not re-centre overflowing content above the top margin.
  assert.ok(
    bounds.top <= png.height * 0.1,
    `overflowing content no longer starts at the top margin: top=${bounds.top}px of ${png.height}px`,
  );
  const bottomMargin = png.height - 1 - bounds.bottom;
  assert.ok(bottomMargin <= png.height * 0.02, `overflowing content no longer reaches the page edge: bottom=${bottomMargin}px`);
});

/**
 * Physical measurement guard rail.
 *
 * These are the numbers the pre-fix primitives produced for examples/deck.md
 * (captured before the vertical distribution change, `.editorial/backup/before/
 * deck.measurements.before.json`). `editorial-slide-measurement` is a separate
 * measuring document that never goes through `editorial-slide`, so a layout-only
 * change must not move a single one of them.
 */
const DECK_BASELINE = [
  {
    slide: 1, layout: "standard",
    titleHeight: 38.94429133858269, bodyHeight: 119.25000000000001, bodyWidth: 869.2922834645669,
    availableHeight: 466.2992125984252, bodyAvailableHeight: 410.3470472440945,
    titleOverflowPt: 0, overflowPt: 0, whitespaceRatio: 0.5407531239446133,
  },
  {
    slide: 2, layout: "evidence",
    titleHeight: 44.61358267716536, bodyHeight: 174.83831102362203, bodyWidth: 642.5206299212598,
    availableHeight: 466.2992125984252, bodyAvailableHeight: 466.2992125984252,
    titleOverflowPt: 0, overflowPt: 0, whitespaceRatio: 0.6250512411347517,
  },
  {
    slide: 3, layout: "standard",
    titleHeight: 38.94429133858269, bodyHeight: 117.81000000000002, bodyWidth: 869.2922834645669,
    availableHeight: 466.2992125984252, bodyAvailableHeight: 410.3470472440945,
    titleOverflowPt: 0, overflowPt: 0, whitespaceRatio: 0.5438412698412698,
  },
  {
    slide: 4, layout: "evidence",
    titleHeight: 44.61358267716536, bodyHeight: 84.00862204724409, bodyWidth: 642.5206299212598,
    availableHeight: 466.2992125984252, bodyAvailableHeight: 466.2992125984252,
    titleOverflowPt: 0, overflowPt: 0, whitespaceRatio: 0.8198396656534954,
  },
  {
    slide: 5, layout: "standard",
    titleHeight: 38.94429133858269, bodyHeight: 117.81000000000002, bodyWidth: 869.2922834645669,
    availableHeight: 466.2992125984252, bodyAvailableHeight: 410.3470472440945,
    titleOverflowPt: 0, overflowPt: 0, whitespaceRatio: 0.5438412698412698,
  },
] as const;

let deckSampleResult: RenderResult | undefined;

/** examples/deck.md rendered once and shared by the measurement and page-count guards. */
function deckSample(): RenderResult {
  if (deckSampleResult === undefined) {
    const markdown = readFileSync(resolve(root, "examples/deck.md"), "utf8");
    mkdirSync(outputRoot, { recursive: true });
    deckSampleResult = renderMarkdown(markdown, { mode: "deck" }, {
      root,
      assetRoot: resolve(root, "examples"),
      output: resolve(outputRoot, "deck-sample.pdf"),
      preview: false,
    });
  }
  return deckSampleResult;
}

test("the vertical distribution leaves every measured field untouched", () => {
  const measurements = deckSample().deckMeasurements ?? [];
  assert.equal(measurements.length, DECK_BASELINE.length);
  for (const baseline of DECK_BASELINE) {
    const measured = measurements[baseline.slide - 1];
    assert.ok(measured, `slide ${baseline.slide} is missing a measurement`);
    assert.equal(measured.layout, baseline.layout);
    // Exact equality: the measuring document was not touched, so not one field moved.
    assert.equal(measured.titleHeight, baseline.titleHeight, `slide ${baseline.slide} titleHeight moved`);
    assert.equal(measured.bodyHeight, baseline.bodyHeight, `slide ${baseline.slide} bodyHeight moved`);
    assert.equal(measured.bodyWidth, baseline.bodyWidth, `slide ${baseline.slide} bodyWidth moved`);
    assert.equal(measured.availableHeight, baseline.availableHeight, `slide ${baseline.slide} availableHeight moved`);
    assert.equal(measured.bodyAvailableHeight, baseline.bodyAvailableHeight, `slide ${baseline.slide} bodyAvailableHeight moved`);
    assert.equal(measured.overflowPt, baseline.overflowPt, `slide ${baseline.slide} overflowPt moved`);
    assert.equal(measured.titleOverflowPt, baseline.titleOverflowPt, `slide ${baseline.slide} titleOverflowPt moved`);
    assert.equal(measured.whitespaceRatio, baseline.whitespaceRatio, `slide ${baseline.slide} whitespaceRatio moved`);
  }
  // The whitespace metric still reports the real hole on the short evidence page:
  // the slide only looks balanced because the group is centred, not because the
  // density metric was massaged.
  const shortEvidence = measurements[3]!;
  assert.ok(
    Math.abs(shortEvidence.whitespaceRatio - 0.82) < 0.005,
    `slide 4 whitespaceRatio should still be ≈0.82, got ${shortEvidence.whitespaceRatio}`,
  );
});

test("examples/deck.md still renders five pages with zero overflow", () => {
  const result = deckSample();
  assert.equal(result.pageCount, 5);
  assert.equal(result.deckMeasurements?.length, 5);
  assert.deepEqual(result.deckMeasurements?.map((item) => item.slide), [1, 2, 3, 4, 5]);
  for (const measurement of result.deckMeasurements ?? []) {
    assert.equal(measurement.overflowPt, 0, `slide ${measurement.slide} overflows by ${measurement.overflowPt}pt`);
    assert.equal(measurement.titleOverflowPt, 0, `slide ${measurement.slide} title overflows by ${measurement.titleOverflowPt}pt`);
  }
});

interface HeaderProbe {
  /** Width in px of the right-aligned page-number cluster in the header. */
  pageNumberWidth: number;
  /** The page-number cluster pixels, for comparing pages against each other. */
  pageNumberPixels: string;
  /** Number of ink pixels inside the bottom band (a footer page number would show up here). */
  footerInk: number;
}

function probeHeader(png: DecodedPng): HeaderProbe {
  const background = backgroundOf(png);
  // Everything above the first rule-like row (a row inking most of the width) is
  // the header text band; the rule and the body below it are excluded.
  let ruleRow = png.height;
  for (let y = 0; y < Math.floor(png.height * 0.1); y += 1) {
    let count = 0;
    for (let x = 0; x < png.width; x += 1) if (isInk(png, background, x, y)) count += 1;
    if (count > png.width * 0.5) {
      ruleRow = y;
      break;
    }
  }
  const columns: number[] = [];
  for (let x = 0; x < png.width; x += 1) {
    let count = 0;
    for (let y = 0; y < ruleRow; y += 1) if (isInk(png, background, x, y)) count += 1;
    columns.push(count);
  }
  const inkedColumns = columns.map((count, x) => [x, count] as const).filter(([, count]) => count > 0);
  assert.ok(inkedColumns.length > 0, "the header rendered no ink at all");
  const clusters: Array<[number, number]> = [];
  let start = inkedColumns[0]![0];
  let previous = start;
  for (const [x] of inkedColumns.slice(1)) {
    if (x - previous > 12) {
      clusters.push([start, previous]);
      start = x;
    }
    previous = x;
  }
  clusters.push([start, previous]);
  const [pageLeft, pageRight] = clusters[clusters.length - 1]!;
  const pixels: string[] = [];
  for (let y = 0; y < ruleRow; y += 1) {
    for (let x = pageLeft; x <= pageRight; x += 1) pixels.push(isInk(png, background, x, y) ? "1" : "0");
  }
  let footerInk = 0;
  for (let y = Math.ceil(png.height * 0.94); y < png.height; y += 1) {
    for (let x = 0; x < png.width; x += 1) if (isInk(png, background, x, y)) footerInk += 1;
  }
  return { pageNumberWidth: pageRight - pageLeft + 1, pageNumberPixels: pixels.join(""), footerInk };
}

/** Compiles a plain A4 Typst fixture (a document of `pages` pages) to per-page PNGs. */
function compileA4Pages(name: string, pages: number): DecodedPng[] {
  const directory = resolve(outputRoot, name);
  mkdirSync(directory, { recursive: true });
  const sourcePath = resolve(directory, "sample.typ");
  const source = [
    "#import \"/packages/tokens/tokens.typ\": *",
    "",
    "#apply-editorial-base(theme: \"paper\", mode: \"a4\")[",
    "#for index in range(" + pages + ") {",
    "  if index > 0 { pagebreak() }",
    "  [第 #(index + 1) 页正文。]",
    "}",
    "]",
    "",
  ].join("\n");
  writeFileSync(sourcePath, source, "utf8");
  const result = spawnSync("typst", [
    "compile",
    "--root", root,
    "--font-path", resolve(root, "fonts"),
    "--package-path", resolve(root, "vendor/typst"),
    "--package-cache-path", resolve(root, "vendor/typst"),
    "--ignore-system-fonts",
    "--creation-timestamp", "0",
    "--format", "png",
    "--ppi", "144",
    sourcePath,
    resolve(directory, "page-{p}.png"),
  ], { encoding: "utf8", cwd: root, maxBuffer: 8 * 1024 * 1024 });
  assert.equal(result.error, undefined);
  assert.equal(result.status, 0, [result.stdout, result.stderr].filter(Boolean).join("\n"));
  return Array.from({ length: pages }, (_, index) => decodePng(readFileSync(resolve(directory, `page-${index + 1}.png`))));
}

test("A4 headers carry 'current / total' once, and the footer carries no page number", () => {
  const pages = compileA4Pages("pagenum-3", 3);
  assert.equal(pages.length, 3);
  const probes = pages.map((png) => probeHeader(png));
  // Exactly one page number per page, in the header: the footer band stays empty.
  for (const [index, probe] of probes.entries()) {
    assert.equal(probe.footerInk, 0, `page ${index + 1} renders a page number outside the header (footer ink=${probe.footerInk})`);
    assert.ok(probe.pageNumberWidth >= 20, `page ${index + 1} header page number is too narrow to be "N / total"`);
  }
  // The header number is the current page: every page prints a different glyph run.
  assert.notEqual(probes[0]!.pageNumberPixels, probes[1]!.pageNumberPixels, "pages 1 and 2 print the same page number");
  assert.notEqual(probes[1]!.pageNumberPixels, probes[2]!.pageNumberPixels, "pages 2 and 3 print the same page number");

  // The total is the real page count: adding a digit to the total widens the
  // header cluster. A `display("1 / N")`-style bug (same number twice) or a bare
  // current-page number cannot scale with the document length.
  const longDocument = compileA4Pages("pagenum-12", 12);
  const shortHeader = probes[0]!;
  const longHeader = probeHeader(longDocument[0]!);
  assert.ok(
    longHeader.pageNumberWidth >= shortHeader.pageNumberWidth + 5,
    `the header page number does not include the total page count: 3-page header=${shortHeader.pageNumberWidth}px, 12-page header=${longHeader.pageNumberWidth}px`,
  );
});

test("tokens.typ page-number contract holds at the source level", () => {
  // Source-level contract test. The Typst HTML export drops `set page(...)`, so
  // page headers cannot be read back as text; the rendered evidence is the pixel
  // test above, and this test pins the source shape that produced it.
  const tokens = readFileSync(resolve(root, "packages/tokens/tokens.typ"), "utf8");
  assert.ok(!tokens.includes('display("1 / 1")'), "the broken `display(\"1 / 1\")` page-number format is back");
  assert.ok(tokens.includes("counter(page).final()"), "the header must read the total page count from counter(page).final()");
  assert.ok(tokens.includes('numbering("1", counter(page)'), "the header must number the current page with numbering(\"1\", ...)");
  assert.ok(!tokens.includes('counter(page).display("1")'), "the footer still renders a second page number");
  assert.match(tokens, /footer:\s*none/, "the A4 footer must be `none`: page numbers live in the header only");
  // The brand text and its rule stay in the header.
  assert.ok(tokens.includes("[EDITORIAL ENGINE]"), "the header brand text was removed");
  assert.ok(tokens.includes("line(length: 100%, stroke: 0.5pt + t.rule)"), "the header rule was removed");
  // Deck mode still has no header and no footer at all.
  const deckHeader = tokens.match(/header: if is-deck \{\s*none\s*\}/);
  assert.ok(deckHeader, "deck mode must keep `header: none`");
});
