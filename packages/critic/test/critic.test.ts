import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { findProjectRoot, parseMarkdown, reflowDeckDocument, type DeckSlideMeasurement } from "@editorial/layout-engine";
import { applyVlmReview, criticDocument, runVlmCritic } from "../src/index.ts";

function overflowingMeasurement(slide: number): DeckSlideMeasurement {
  return {
    slide,
    layout: "standard",
    titleHeight: 20,
    bodyHeight: 600,
    bodyWidth: 400,
    availableHeight: 300,
    bodyAvailableHeight: 280,
    titleOverflowPt: 0,
    contentHeight: 620,
    fillRatio: 2,
    whitespaceRatio: 0,
    overflowPt: 320,
  };
}

test("continuation slides are exempt from the deck rhythm rule", () => {
  const document = parseMarkdown("## A\n\n甲\n\n## B\n\n乙\n\n## C\n\n丙一\n\n丙二\n\n丙三", { mode: "deck" });
  const reflowed = reflowDeckDocument(document, [
    { ...overflowingMeasurement(1), bodyHeight: 100, overflowPt: 0 },
    { ...overflowingMeasurement(2), bodyHeight: 100, overflowPt: 0 },
    overflowingMeasurement(3),
  ]);
  assert.ok(reflowed.changed);
  const report = criticDocument(reflowed.document, { root: process.cwd() });
  assert.deepEqual(report.metrics.slideLayouts, ["standard", "standard", "statement", "statement", "statement"]);
  assert.equal(report.errors.some((item) => item.id === "deck-rhythm"), false);
});

test("flags dense deck slides and remote images", () => {
  const longText = "字".repeat(130);
  const document = parseMarkdown(`## 高密度页面\n\n${longText}\n\n![remote](https://example.com/a.png)`, {
    id: "critic-doc",
    mode: "deck",
  });
  const report = criticDocument(document, { root: process.cwd() });
  assert.ok(report.warnings.some((item) => item.id === "slide-1"));
  assert.ok(report.errors.some((item) => item.message.includes("远程图像")));
  assert.equal(report.status, "fail");
});

test("counts title-only slides and scopes the deterministic score", () => {
  const document = parseMarkdown("## 空白宣言页\n\n## 下一页\n\n内容", { mode: "deck" });
  const report = criticDocument(document, { root: process.cwd() });
  assert.equal(report.metrics.slides, 2);
  assert.equal(report.metrics.slideLayouts.length, 2);
  assert.equal(report.scoreScope, "deterministic-structure");
  assert.equal(report.visualReview.status, "not-run");
  assert.equal(report.publicationReady, false);
});

test("uses physical measurements for overflow and whitespace checks", () => {
  const document = parseMarkdown("## 第一页\n\n内容\n\n## 第二页\n\n内容", { mode: "deck" });
  const base = {
    layout: "standard",
    titleHeight: 40,
    bodyHeight: 450,
    bodyWidth: 640,
    availableHeight: 400,
    bodyAvailableHeight: 350,
    contentHeight: 500,
    fillRatio: 1.25,
    whitespaceRatio: 0,
    titleOverflowPt: 0,
    overflowPt: 100,
  };
  const report = criticDocument(document, {
    root: process.cwd(),
    deckMeasurements: {
      version: 1,
      source: "typst-context-measure",
      protocol: "eval",
      unit: "pt",
      minWhitespaceRatio: 0.45,
      measurementDurationMs: 1,
      slides: [
        { slide: 1, ...base },
        { slide: 2, ...base, bodyHeight: 250, contentHeight: 300, fillRatio: 0.75, whitespaceRatio: 0.25, overflowPt: 0 },
      ],
    },
  });
  assert.equal(report.metrics.physicalMeasurement.status, "complete");
  assert.equal(report.metrics.slideMeasurements[0].titleHeight, 40);
  assert.ok(report.errors.some((item) => item.id === "slide-overflow-1"));
  assert.ok(report.warnings.some((item) => item.id === "slide-whitespace-2"));
  assert.equal(report.status, "fail");
  assert.equal(report.publicationReady, false);
});

test("validates imagery inside advanced layout nodes", () => {
  const root = findProjectRoot();
  const document = (src: string) => parseMarkdown(
    `\`\`\`layout\n${JSON.stringify({
      type: "feature-spread",
      kicker: "K",
      title: "T",
      body: [{ type: "text", text: "B" }],
      image: { src, fit: "cover" },
    })}\n\`\`\``,
    { id: "advanced-critic", mode: "a4" },
  );
  const local = criticDocument(document("assets/architecture.svg"), { root, assetRoot: resolve(root, "examples") });
  assert.equal(local.errors.length, 0);
  assert.ok(local.checks.some((item) => item.id.startsWith("image-") && item.status === "pass"));
  const remote = criticDocument(document("https://example.com/a.png"), { root, assetRoot: resolve(root, "examples") });
  assert.ok(remote.errors.some((item) => item.message.includes("远程图像")));
});

test("VLM rejects invalid scores and page limits", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "editorial-vlm-validation-"));
  try {
    const preview = join(directory, "page-1.png");
    writeFileSync(preview, "mock image");
    let body = JSON.stringify({ score: 1000, issues: [], summary: "invalid" });
    t.mock.method(globalThis, "fetch", async () => new Response(
      JSON.stringify({ choices: [{ message: { content: body } }] }),
      { status: 200 },
    ));
    const document = parseMarkdown("# 标题");
    const config = { baseUrl: "http://localhost", model: "mock", expectedPageCount: 1 };
    await assert.rejects(runVlmCritic(document, [preview], config), /score/);
    body = '{"score":1e400,"issues":[],"summary":"invalid"}';
    await assert.rejects(runVlmCritic(document, [preview], config), /score/);
    for (const maxPages of [0, 1.5, Number.POSITIVE_INFINITY]) {
      await assert.rejects(runVlmCritic(document, [preview], { ...config, maxPages }), /positive integer/);
    }
    body = JSON.stringify({ score: 100, issues: [{ page: 0, severity: "high", message: "invalid" }] });
    await assert.rejects(runVlmCritic(document, [preview], config), /invalid issue/);
    for (const expectedPageCount of [0, 1.5, Number.POSITIVE_INFINITY]) {
      await assert.rejects(
        runVlmCritic(document, [preview], { ...config, expectedPageCount }),
        /PDF page count must be a positive integer/,
      );
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("VLM validates PDF coverage and ordered preview filenames before fetching", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "editorial-vlm-pages-"));
  try {
    const previews = [1, 2, 3].map((page) => join(directory, `page-${page}.png`));
    previews.forEach((path) => writeFileSync(path, "mock image"));
    let fetchCount = 0;
    t.mock.method(globalThis, "fetch", async () => {
      fetchCount += 1;
      return new Response(
        JSON.stringify({ choices: [{ message: { content: JSON.stringify({ score: 100, issues: [], summary: "pass" }) } }] }),
        { status: 200 },
      );
    });
    const document = parseMarkdown("# 标题");
    const config = { baseUrl: "http://localhost", model: "mock", expectedPageCount: 3 };
    const cases = [
      { paths: previews.slice(0, 2), expectedPageCount: 3, error: /2 previews.*3/ },
      { paths: [previews[0], previews[2]], expectedPageCount: 2, error: /page-2\.png/ },
      { paths: [previews[0], previews[0]], expectedPageCount: 2, error: /page-2\.png/ },
      { paths: [previews[1], previews[0]], expectedPageCount: 2, error: /page-1\.png/ },
      { paths: [previews[0], join(directory, "other-2.png")], expectedPageCount: 2, error: /page-2\.png/ },
    ];
    for (const item of cases) {
      await assert.rejects(
        runVlmCritic(document, item.paths, { ...config, expectedPageCount: item.expectedPageCount }),
        item.error,
      );
    }
    assert.equal(fetchCount, 0, "invalid preview sets must not call the remote VLM");
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("only full VLM coverage can mark a document publication ready", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "editorial-vlm-coverage-"));
  try {
    const previews = [join(directory, "page-1.png"), join(directory, "page-2.png")];
    previews.forEach((path) => writeFileSync(path, "mock image"));
    t.mock.method(globalThis, "fetch", async () => new Response(
      JSON.stringify({ choices: [{ message: { content: JSON.stringify({ score: 100, issues: [], summary: "pass" }) } }] }),
      { status: 200 },
    ));
    const document = parseMarkdown("## 一\n\n甲\n\n## 二\n\n乙", { mode: "deck" });
    const root = findProjectRoot();
    const config = { baseUrl: "http://localhost", model: "mock", expectedPageCount: 2 };

    const partial = await runVlmCritic(document, previews, { ...config, maxPages: 1 });
    assert.equal(partial.reviewedPages, 1);
    assert.equal(partial.totalPages, 2);
    const partialCritic = criticDocument(document, { root, assetRoot: root });
    applyVlmReview(partialCritic, partial);
    assert.equal(partialCritic.visualReview.status, "partial");
    assert.equal(partialCritic.publicationReady, false);

    const complete = await runVlmCritic(document, previews, { ...config, maxPages: 2 });
    assert.equal(complete.reviewedPages, 2);
    assert.equal(complete.totalPages, 2);
    const completeCritic = criticDocument(document, { root, assetRoot: root });
    applyVlmReview(completeCritic, complete);
    assert.equal(completeCritic.visualReview.status, "complete");
    assert.equal(completeCritic.publicationReady, true);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("applyVlmReview rejects forged or invalid full-coverage claims", () => {
  const document = parseMarkdown("## 一\n\n甲\n\n## 二\n\n乙", { mode: "deck" });
  const root = findProjectRoot();
  const critic = criticDocument(document, { root, assetRoot: root });
  critic.metrics.pageCount = 2;
  const forged = { score: 100, issues: [], summary: "forged", reviewedPages: 1, totalPages: 1 };
  applyVlmReview(critic, forged);
  assert.equal(critic.visualReview.status, "partial");
  assert.equal(critic.publicationReady, false);

  for (const [reviewedPages, totalPages] of [[0, 0], [-1, -1], [1.5, 1.5], [Number.NaN, Number.NaN]]) {
    const invalid = criticDocument(document, { root, assetRoot: root });
    invalid.metrics.pageCount = 2;
    applyVlmReview(invalid, { ...forged, reviewedPages, totalPages });
    assert.equal(invalid.visualReview.status, "partial");
    assert.equal(invalid.publicationReady, false);
  }
});
