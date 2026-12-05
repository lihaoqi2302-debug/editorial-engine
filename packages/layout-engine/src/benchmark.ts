import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { spawnSync } from "node:child_process";
import type { EditorialDocument } from "@editorial/semantic-schema";
import { parseMarkdown } from "./markdown.ts";
import { findProjectRoot, renderDocumentAsync, replaceDeckSlide, type RenderOptions, type RenderResult } from "./render.ts";
import { splitDeckSlides } from "./typst.ts";

export const BENCHMARK_PAGE_COUNT = 20;
export const DEFAULT_BENCHMARK_OPTIONS = {
  warmup: 1,
  iterations: 3,
  hotSlide: 10,
} as const;

export interface BenchmarkOptions {
  root?: string;
  outputDir?: string;
  warmup?: number;
  iterations?: number;
  hotSlide?: number;
}

export interface RenderTimingSample {
  phase: "warmup" | "iteration";
  iteration: number;
  compileDurationMs: number;
  measurementDurationMs: number;
  durationMs: number;
  pageCount: number;
  bytes: number;
  previewDurationMs: number;
  pdfPath: string;
}

export interface HotReplacementSample extends RenderTimingSample {
  targetSlide: number;
  reassembleDurationMs: number;
}

export interface CorpusInput {
  mode: "deck" | "a4";
  path: string;
  sha256: string;
  document: EditorialDocument;
}

interface FullRenderSamples {
  deck: RenderTimingSample[];
  a4: RenderTimingSample[];
}

export interface TimingSummary {
  count: number;
  minMs: number;
  maxMs: number;
  meanMs: number;
  medianMs: number;
  p95Ms: number;
}

export interface BenchmarkReport {
  schemaVersion: 1;
  createdAt: string;
  parameters: {
    warmup: number;
    iterations: number;
    hotSlide: number;
    preview: false;
    expectedPageCount: 20;
    outputDir: string;
  };
  environment: {
    platform: NodeJS.Platform;
    arch: string;
    node: string;
    typst: string;
    note: string;
  };
  corpus: Array<{ mode: "deck" | "a4"; path: string; sha256: string; bytes: number }>;
  fullRender: {
    deck: { warmup: RenderTimingSample[]; iterations: RenderTimingSample[]; summary: Record<string, TimingSummary> };
    a4: { warmup: RenderTimingSample[]; iterations: RenderTimingSample[]; summary: Record<string, TimingSummary> };
  };
  hotReplacement: {
    warmup: HotReplacementSample[];
    iterations: HotReplacementSample[];
    summary: Record<string, TimingSummary>;
    reassemblyInstrumentation: {
      available: true;
      field: "reassembleDurationMs";
      reason: string;
    };
  };
  totalDurationMs: number;
}

export interface BenchmarkDependencies {
  /**
   * Full-document render. May be synchronous or asynchronous: the benchmark awaits it, so a
   * synchronous mock keeps working (`await` on a plain value is allowed).
   */
  renderDocument: (document: EditorialDocument, options?: RenderOptions) => RenderResult | Promise<RenderResult>;
  replaceDeckSlide: typeof replaceDeckSlide;
  now: () => number;
}

const defaultDependencies: BenchmarkDependencies = {
  // The benchmark measures the fastest supported full render: measurement and compilation overlap.
  renderDocument: renderDocumentAsync,
  replaceDeckSlide,
  now: () => performance.now(),
};

function checkedInteger(value: number, name: string, minimum: number): number {
  if (!Number.isSafeInteger(value) || value < minimum) throw new Error(`${name} must be an integer >= ${minimum}`);
  return value;
}

export function loadBenchmarkCorpus(root: string): { deck: CorpusInput; a4: CorpusInput } {
  return {
    deck: corpusFromPath("deck", resolve(root, "benchmarks/corpus/deck-20.md")),
    a4: corpusFromPath("a4", resolve(root, "benchmarks/corpus/a4-20.md")),
  };
}

function corpusFromPath(mode: "deck" | "a4", path: string): CorpusInput {
  const source = readFileSync(path);
  const document = parseMarkdown(source.toString("utf8"));
  if (document.mode !== mode) throw new Error(`${path} declares mode ${document.mode}, expected ${mode}`);
  if (mode === "deck" && splitDeckSlides(document).length !== BENCHMARK_PAGE_COUNT) {
    throw new Error(`Deck corpus must contain exactly ${BENCHMARK_PAGE_COUNT} slides`);
  }
  return { mode, path, sha256: createHash("sha256").update(source).digest("hex"), document };
}

function timingSample(
  result: RenderResult,
  phase: "warmup" | "iteration",
  iteration: number,
): RenderTimingSample {
  if (result.pageCount !== BENCHMARK_PAGE_COUNT) {
    throw new Error(`Expected ${BENCHMARK_PAGE_COUNT} PDF pages, received ${result.pageCount}: ${result.pdfPath}`);
  }
  if (result.previewPaths.length !== 0 || result.previewDurationMs !== 0) {
    throw new Error("Benchmark requires preview:false and no PNG rendering");
  }
  return {
    phase,
    iteration,
    compileDurationMs: result.compileDurationMs,
    measurementDurationMs: result.measurementDurationMs,
    durationMs: result.durationMs,
    pageCount: result.pageCount,
    bytes: result.bytes,
    previewDurationMs: result.previewDurationMs,
    pdfPath: result.pdfPath,
  };
}

function hotSample(result: RenderResult, phase: "warmup" | "iteration", iteration: number, targetSlide: number): HotReplacementSample {
  if (result.pageScope !== "slide" || result.slideIndex !== targetSlide) {
    throw new Error(`Hot replacement did not render target slide ${targetSlide}: ${result.hotPatch?.reason ?? "unknown reason"}`);
  }
  const reassembleDurationMs = result.reassembleDurationMs;
  if (!Number.isFinite(reassembleDurationMs) || reassembleDurationMs < 0) {
    throw new Error("reassembleDurationMs must be a non-negative finite number");
  }
  return { ...timingSample(result, phase, iteration), targetSlide, reassembleDurationMs };
}

function percentile(sorted: number[], fraction: number): number {
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * fraction) - 1))];
}

function summarizeMetric(samples: RenderTimingSample[], metric: "compileDurationMs" | "measurementDurationMs" | "durationMs"): TimingSummary {
  if (samples.length === 0) throw new Error("At least one measured iteration is required");
  const sorted = samples.map((sample) => sample[metric]).sort((a, b) => a - b);
  return {
    count: sorted.length,
    minMs: sorted[0],
    maxMs: sorted.at(-1)!,
    meanMs: Math.round((sorted.reduce((sum, value) => sum + value, 0) / sorted.length) * 100) / 100,
    medianMs: percentile(sorted, 0.5),
    p95Ms: percentile(sorted, 0.95),
  };
}

export function summarizeDurations(samples: Array<{ durationMs: number }>): TimingSummary {
  return summarizeMetric(samples.map(({ durationMs }) => ({
    phase: "iteration", iteration: 1, compileDurationMs: 0, measurementDurationMs: 0,
    durationMs, pageCount: 0, bytes: 0, previewDurationMs: 0, pdfPath: "",
  })), "durationMs");
}

function summarizeSamples(samples: RenderTimingSample[]): Record<string, TimingSummary> {
  return {
    compileDurationMs: summarizeMetric(samples, "compileDurationMs"),
    measurementDurationMs: summarizeMetric(samples, "measurementDurationMs"),
    durationMs: summarizeMetric(samples, "durationMs"),
  };
}

function patchedDeck(document: EditorialDocument, targetSlide: number, run: number): EditorialDocument {
  const slides = splitDeckSlides(document);
  const titleId = slides[targetSlide - 1]?.titleNode?.id;
  if (!titleId) throw new Error(`Deck slide ${targetSlide} has no stable title node`);
  return {
    ...structuredClone(document),
    children: document.children.map((node) => node.id === titleId && node.type === "heading"
      ? { ...node, runs: [{ type: "text" as const, text: `热替换基准 · 第 ${targetSlide} 页 · 样本 ${run}` }] }
      : structuredClone(node)),
  };
}

export async function runBenchmark(
  options: BenchmarkOptions = {},
  dependencies: BenchmarkDependencies = defaultDependencies,
): Promise<BenchmarkReport> {
  const started = dependencies.now();
  const root = findProjectRoot(options.root);
  const warmup = checkedInteger(options.warmup ?? DEFAULT_BENCHMARK_OPTIONS.warmup, "warmup", 0);
  const iterations = checkedInteger(options.iterations ?? DEFAULT_BENCHMARK_OPTIONS.iterations, "iterations", 1);
  const hotSlide = checkedInteger(options.hotSlide ?? DEFAULT_BENCHMARK_OPTIONS.hotSlide, "hotSlide", 1);
  const outputDir = resolve(options.outputDir ?? resolve(root, ".editorial/benchmark"));
  const corpus = loadBenchmarkCorpus(root);
  if (hotSlide > splitDeckSlides(corpus.deck.document).length) throw new Error(`hotSlide must be <= ${BENCHMARK_PAGE_COUNT}`);
  mkdirSync(outputDir, { recursive: true });

  const full: FullRenderSamples = { deck: [], a4: [] };
  const hot: HotReplacementSample[] = [];
  const common = { root, assetRoot: resolve(root, "benchmarks/corpus"), preview: false as const };
  const renderFull = async (mode: "deck" | "a4", phase: "warmup" | "iteration", iteration: number) => {
    const result = await dependencies.renderDocument(corpus[mode].document, {
      ...common,
      output: resolve(outputDir, `${mode}-20.pdf`),
    });
    full[mode].push(timingSample(result, phase, iteration));
  };
  const renderHot = async (phase: "warmup" | "iteration", iteration: number) => {
    const result = await dependencies.replaceDeckSlide(patchedDeck(corpus.deck.document, hotSlide, iteration), hotSlide, {
      ...common,
      output: resolve(outputDir, "deck-20.pdf"),
    });
    hot.push(hotSample(result, phase, iteration, hotSlide));
  };

  for (let iteration = 1; iteration <= warmup; iteration += 1) {
    await renderFull("deck", "warmup", iteration);
    await renderFull("a4", "warmup", iteration);
    await renderHot("warmup", iteration);
  }
  const measuredStart = full.deck.length;
  const hotMeasuredStart = hot.length;
  for (let iteration = 1; iteration <= iterations; iteration += 1) {
    await renderFull("deck", "iteration", iteration);
    await renderFull("a4", "iteration", iteration);
    await renderHot("iteration", iteration);
  }

  const deckIterations = full.deck.slice(measuredStart);
  const a4Iterations = full.a4.slice(measuredStart);
  const hotIterations = hot.slice(hotMeasuredStart);
  const typstVersion = spawnSync("typst", ["--version"], { encoding: "utf8" });
  return {
    schemaVersion: 1,
    createdAt: new Date().toISOString(),
    parameters: { warmup, iterations, hotSlide, preview: false, expectedPageCount: BENCHMARK_PAGE_COUNT, outputDir },
    environment: {
      platform: process.platform,
      arch: process.arch,
      node: process.version,
      typst: typstVersion.status === 0 ? typstVersion.stdout.trim() : "unavailable",
      note: "本报告仅描述当前进程和当前机器上的实测，不构成跨平台性能声明。",
    },
    corpus: (["deck", "a4"] as const).map((mode) => ({
      mode,
      path: corpus[mode].path,
      sha256: corpus[mode].sha256,
      bytes: readFileSync(corpus[mode].path).byteLength,
    })),
    fullRender: {
      deck: { warmup: full.deck.slice(0, measuredStart), iterations: deckIterations, summary: summarizeSamples(deckIterations) },
      a4: { warmup: full.a4.slice(0, measuredStart), iterations: a4Iterations, summary: summarizeSamples(a4Iterations) },
    },
    hotReplacement: {
      warmup: hot.slice(0, hotMeasuredStart),
      iterations: hotIterations,
      summary: summarizeSamples(hotIterations),
      reassemblyInstrumentation: {
        available: true,
        field: "reassembleDurationMs",
        reason: "Measured from copying the replacement page, removing/inserting it at the target index, saving and writing the final PDF; loading the original and the single-page PDF happens before the timer starts. Target compilation and measurement remain separate.",
      },
    },
    totalDurationMs: Math.round(dependencies.now() - started),
  };
}

function cliInteger(raw: string | undefined, fallback: number, name: string, minimum: number): number {
  if (raw === undefined) return fallback;
  if (!/^\d+$/.test(raw)) throw new Error(`--${name} must be an integer >= ${minimum}`);
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < minimum) throw new Error(`--${name} must be an integer >= ${minimum}`);
  return value;
}

export async function main(argv = process.argv.slice(2)): Promise<void> {
  const { values } = parseArgs({
    args: argv,
    options: {
      warmup: { type: "string" },
      iterations: { type: "string" },
      "hot-slide": { type: "string" },
      "output-dir": { type: "string" },
      json: { type: "string" },
    },
  });
  const report = await runBenchmark({
    warmup: cliInteger(values.warmup, DEFAULT_BENCHMARK_OPTIONS.warmup, "warmup", 0),
    iterations: cliInteger(values.iterations, DEFAULT_BENCHMARK_OPTIONS.iterations, "iterations", 1),
    hotSlide: cliInteger(values["hot-slide"], DEFAULT_BENCHMARK_OPTIONS.hotSlide, "hot-slide", 1),
    outputDir: values["output-dir"],
  });
  const json = `${JSON.stringify(report, null, 2)}\n`;
  if (values.json) {
    const jsonPath = resolve(values.json);
    mkdirSync(resolve(jsonPath, ".."), { recursive: true });
    writeFileSync(jsonPath, json, "utf8");
  }
  process.stdout.write(json);
}

const invokedPath = process.argv[1] ? resolve(process.argv[1]) : undefined;
if (invokedPath && fileURLToPath(import.meta.url) === invokedPath) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
