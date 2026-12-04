import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import type { EditorialDocument } from "@editorial/semantic-schema";
import {
  DEFAULT_BENCHMARK_OPTIONS,
  loadBenchmarkCorpus,
  runBenchmark,
  summarizeDurations,
  type BenchmarkDependencies,
} from "../src/benchmark.ts";
import { findProjectRoot, splitDeckSlides, type RenderResult } from "../src/index.ts";

function fakeResult(document: EditorialDocument, slideIndex?: number): RenderResult {
  const isHot = slideIndex !== undefined;
  return {
    documentId: document.id,
    mode: document.mode,
    theme: document.theme,
    renderedDocument: document,
    pdfPath: "unused.pdf",
    astPath: "unused.pdf.ast.json",
    typstPath: "unused.typ",
    previewPaths: [],
    pageCount: 20,
    bytes: isHot ? 120_000 : 100_000,
    durationMs: isHot ? 42 : 100,
    compileDurationMs: isHot ? 15 : 80,
    previewDurationMs: 0,
    measurementDurationMs: isHot ? 12 : document.mode === "deck" ? 10 : 0,
    reassembleDurationMs: isHot ? 4 : 0,
    pageScope: isHot ? "slide" : "document",
    slideIndex,
  };
}

test("fixed Chinese corpora have stable hashes and exactly twenty deck slides", () => {
  const root = findProjectRoot();
  const corpus = loadBenchmarkCorpus(root);
  assert.equal(corpus.deck.document.mode, "deck");
  assert.equal(corpus.a4.document.mode, "a4");
  assert.equal(splitDeckSlides(corpus.deck.document).length, 20);
  assert.match(corpus.deck.sha256, /^[a-f0-9]{64}$/);
  assert.match(corpus.a4.sha256, /^[a-f0-9]{64}$/);
  assert.deepEqual(loadBenchmarkCorpus(root).deck.sha256, corpus.deck.sha256);
  assert.ok(existsSync(corpus.deck.path));
  assert.ok(existsSync(corpus.a4.path));
});

test("duration summaries include min, max, mean, median and nearest-rank p95", () => {
  assert.deepEqual(summarizeDurations([{ durationMs: 40 }, { durationMs: 10 }, { durationMs: 20 }, { durationMs: 30 }]), {
    count: 4,
    minMs: 10,
    maxMs: 40,
    meanMs: 25,
    medianMs: 20,
    p95Ms: 40,
  });
  assert.throws(() => summarizeDurations([]), /At least one/);
});

test("orchestrates warmup and iterations without invoking Typst in unit tests", async () => {
  const root = findProjectRoot();
  const fullCalls: Array<{ mode: string; preview?: boolean; output?: string }> = [];
  const hotCalls: Array<{ slide: number; preview?: boolean; title: string }> = [];
  let clock = 0;
  const dependencies: BenchmarkDependencies = {
    renderDocument(document, options = {}) {
      fullCalls.push({ mode: document.mode, preview: options.preview, output: options.output });
      return fakeResult(document);
    },
    async replaceDeckSlide(document, slide, options) {
      const title = splitDeckSlides(document)[slide - 1].title;
      hotCalls.push({ slide, preview: options.preview, title });
      return fakeResult(document, slide);
    },
    now: () => ++clock,
  };
  const outputDir = resolve(root, ".editorial/test-output/benchmark-unit");
  const report = await runBenchmark({ root, outputDir, warmup: 2, iterations: 3, hotSlide: 7 }, dependencies);

  assert.equal(fullCalls.length, 10);
  assert.equal(hotCalls.length, 5);
  assert.ok(fullCalls.every((call) => call.preview === false));
  assert.ok(hotCalls.every((call) => call.preview === false && call.slide === 7));
  assert.ok(hotCalls.every((call) => call.title.includes("第 7 页")));
  assert.equal(report.fullRender.deck.warmup.length, 2);
  assert.equal(report.fullRender.deck.iterations.length, 3);
  assert.equal(report.fullRender.a4.iterations.length, 3);
  assert.equal(report.hotReplacement.iterations.length, 3);
  assert.equal(report.fullRender.deck.iterations[0].compileDurationMs, 80);
  assert.equal(report.hotReplacement.iterations[0].measurementDurationMs, 12);
  assert.equal(report.hotReplacement.iterations[0].reassembleDurationMs, 4);
  assert.equal(report.hotReplacement.summary.durationMs.meanMs, 42);
  assert.equal(report.parameters.preview, false);
});

test("accepts an upstream reassembly timer and rejects invalid benchmark options", async () => {
  const root = findProjectRoot();
  const dependencies: BenchmarkDependencies = {
    renderDocument: (document) => fakeResult(document),
    replaceDeckSlide: async (document, slide) => ({
      ...fakeResult(document, slide),
      reassembleDurationMs: 4,
    } as RenderResult),
    now: () => 0,
  };
  const report = await runBenchmark({ root, warmup: 0, iterations: 1 }, dependencies);
  assert.equal(report.hotReplacement.iterations[0].reassembleDurationMs, 4);
  await assert.rejects(runBenchmark({ root, iterations: 0 }, dependencies), /iterations/);
  await assert.rejects(runBenchmark({ root, hotSlide: 21 }, dependencies), /hotSlide/);
  assert.equal(DEFAULT_BENCHMARK_OPTIONS.iterations, 3);
});
