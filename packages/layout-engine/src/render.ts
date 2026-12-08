import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, rmSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { PDFDocument, ParseSpeeds } from "pdf-lib";
import { basename, dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { renderDeckFlowSvg, renderDiagramSvg, renderFlowSvg, type Diagram } from "@editorial/charts";
import {
  editorialDocumentSchema,
  type EditorialDocument,
  type EditorialNode,
} from "@editorial/semantic-schema";
import { describeTemplate, type TemplatePlan } from "./templates.ts";
import { parseMarkdown, type MarkdownParseOptions } from "./markdown.ts";
import { publishOutputChanges, type OutputChange } from "./publication.ts";
import { needsReportLayout, reportLayoutPath, reportLayoutQuery, reportLayoutSchema } from "./report-layout.ts";
import { reflowDeckDocument, type DeckReflowChange } from "./deck-reflow.ts";
import { assertWithinWorkspace, realPathOfNearestExisting } from "./paths.ts";
import {
  deckMeasurementsPath,
  mergeDeckMeasurementReports,
  normalizeDeckMeasurements,
  writeDeckMeasurements,
  type DeckMeasurementReport,
  type DeckSlideMeasurement,
} from "./measure.ts";
import {
  deckSlideDocument,
  generateDeckMeasurementTypst,
  generateTypst,
  planDeckLayouts,
  splitDeckSlides,
  type TypstRenderOptions,
} from "./typst.ts";

export type HotPatchFallbackReason = "source-mismatch" | "slide-count-changed" | "layout-drift" | "target-overflow";

/**
 * How the Typst commands of one render pass were scheduled.
 * `sync` runs physical measurement and compilation one after the other (`renderDocument`),
 * `parallel` launches both at the same instant (`renderDocumentAsync`).
 */
export type RenderExecutionMode = "sync" | "parallel";

export interface RenderOptions {
  /** Test-only process transport; production callers must leave this unset. */
  typstSpawn?: typeof spawn;
  root?: string;
  assetRoot?: string;
  output?: string;
  preview?: boolean;
  ppi?: number;
  deckSlide?: number;
  autoSplit?: boolean;
  maxReflowPasses?: number;
}

export interface RenderResult {
  documentId: string;
  mode: EditorialDocument["mode"];
  theme: EditorialDocument["theme"];
  /** Final document after automatic reflow; the written AST, critic and MCP store must all use this. */
  renderedDocument: EditorialDocument;
  templatePlan?: TemplatePlan;
  pdfPath: string;
  astPath: string;
  typstPath: string;
  previewPaths: string[];
  pageCount: number;
  bytes: number;
  durationMs: number;
  compileDurationMs: number;
  previewDurationMs: number;
  measurementDurationMs: number;
  reassembleDurationMs: number;
  measurementPath?: string;
  reportLayoutPath?: string;
  reportLayoutDurationMs?: number;
  measurementTypstPath?: string;
  deckMeasurements?: DeckSlideMeasurement[];
  reflow?: {
    enabled: boolean;
    passes: number;
    changed: boolean;
    changes: DeckReflowChange[];
    unresolved: number[];
    sourceNodeMap: Record<string, string[]>;
  };
  hotPatch?: {
    applied: boolean;
    reason?: HotPatchFallbackReason;
  };
  pageScope: "document" | "slide";
  slideIndex?: number;
  /** Diagnostics only: which scheduling mode produced this result. Never affects the measured fields. */
  execution?: RenderExecutionMode;
}

/** Lexical containment check. Cheap fast path only: never a security boundary (see ./paths.ts). */
function isWithin(parent: string, child: string): boolean {
  const path = relative(parent, child);
  return path === "" || (!path.startsWith(`..${sep}`) && path !== ".." && !isAbsolute(path));
}

// realpath is a syscall and a deck render enters renderDocumentPass once per reflow pass, while the
// workspace root cannot move during a process, so memoize the resolved root per lexical root.
const REAL_ROOT_CACHE = new Map<string, string>();
/** Same-output async operations are serialized; different outputs may render concurrently. */
const OUTPUT_QUEUES = new Map<string, Promise<void>>();

/** Resolves the workspace root through realpath once per root, then reuses it. */
function realWorkspaceRoot(root: string): string {
  const cached = REAL_ROOT_CACHE.get(root);
  if (cached !== undefined) return cached;
  const real = realPathOfNearestExisting(root);
  REAL_ROOT_CACHE.set(root, real);
  return real;
}

export function findProjectRoot(start = process.cwd()): string {
  let current = resolve(start);
  for (;;) {
    if (existsSync(resolve(current, "packages/tokens/tokens.typ")) && existsSync(resolve(current, "fonts"))) {
      return current;
    }
    const parent = dirname(current);
    if (parent === current) throw new Error(`Could not locate editorial-engine project root from ${start}`);
    current = parent;
  }
}

function runTypst(args: string[]): string {
  const result = spawnSync("typst", args, { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
  if (result.error) throw new Error(`Failed to start Typst: ${result.error.message}`);
  if (result.status !== 0) {
    const detail = [result.stdout, result.stderr].filter(Boolean).join("\n").trim();
    throw new Error(`Typst command failed (exit ${result.status}):\n${detail}`);
  }
  return result.stdout;
}

/** Error text for a Typst invocation that exited non-zero: stdout + stderr summary, as in the sync path. */
function typstFailure(exitCode: number | null, stdout: string, stderr: string): Error {
  const detail = [stdout, stderr].filter(Boolean).join("\n").trim();
  return new Error(`Typst command failed (exit ${exitCode}):\n${detail}`);
}

/** Keeps the "could not start the process" wording (and errno) so callers can distinguish it. */
function typstStartFailure(error: NodeJS.ErrnoException): Error {
  const failure = new Error(`Failed to start Typst: ${error.message}`);
  (failure as NodeJS.ErrnoException).code = error.code;
  return failure;
}

/**
 * Launches one Typst command without blocking the event loop, so two independent commands can
 * overlap. stdout is piped because the measurement command returns JSON on it.
 */
function spawnTypstPiped(args: string[], launch: typeof spawn = spawn): Promise<string> {
  return new Promise((resolvePromise, reject) => {
    const child = launch("typst", args, { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    let stdout = "";
    let stderr = "";
    let settled = false;
    const settle = (value: string | Error) => {
      if (settled) return;
      settled = true;
      if (value instanceof Error) reject(value);
      else resolvePromise(value);
    };
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => { stdout += chunk; });
    child.stderr.on("data", (chunk: string) => { stderr += chunk; });
    child.on("error", (error) => settle(typstStartFailure(error)));
    child.on("close", (code) => settle(code === 0 ? stdout : typstFailure(code, stdout, stderr)));
  });
}

/**
 * Fallback for hosts where a piped child process cannot be created (a sandbox that forbids
 * named pipes reports EPERM). Both streams are redirected to one scratch file under
 * `.editorial/tmp`, read back after the process closes, and the file is removed again.
 */
function spawnTypstToFile(args: string[], scratchDir: string, launch: typeof spawn = spawn): Promise<string> {
  return new Promise((resolvePromise, reject) => {
    mkdirSync(scratchDir, { recursive: true });
    const logPath = resolve(scratchDir, `typst-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.log`);
    const fd = openSync(logPath, "w");
    let closed = false;
    const release = () => {
      if (closed) return;
      closed = true;
      try { closeSync(fd); } catch { /* the descriptor is already gone */ }
    };
    const cleanup = () => {
      release();
      try { unlinkSync(logPath); } catch { /* best effort */ }
    };
    let settled = false;
    const settle = (value: string | Error) => {
      if (settled) return;
      settled = true;
      if (value instanceof Error) reject(value);
      else resolvePromise(value);
    };
    // The child inherits the descriptor; the parent copy is only closed once the child is gone.
    const child = launch("typst", args, { stdio: ["ignore", fd, fd], windowsHide: true });
    child.on("error", (error) => {
      release();
      const output = existsSync(logPath) ? readFileSync(logPath, "utf8") : "";
      cleanup();
      settle(output ? typstFailure(null, output, "") : typstStartFailure(error));
    });
    child.on("close", (code) => {
      release();
      const output = existsSync(logPath) ? readFileSync(logPath, "utf8") : "";
      cleanup();
      settle(code === 0 ? output : typstFailure(code, output, ""));
    });
  });
}

/** Async Typst invocation; retries through a scratch file when piped stdio is unavailable. */
function runTypstAsync(args: string[], scratchDir: string, launch: typeof spawn = spawn): Promise<string> {
  return spawnTypstPiped(args, launch).catch((error: unknown) => {
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    if (code !== "EPERM" && code !== "EACCES") throw error;
    return spawnTypstToFile(args, scratchDir, launch);
  });
}

/** The Typst commands of one render pass. Measurement and compilation read/write disjoint files. */
interface PassCommands {
  /** Physical slide measurement (`typst eval ... --in <id>.measure.typ`); deck documents only. */
  measure?: string[];
  compile: string[];
  /** PNG preview render; only when previews are enabled. */
  preview?: string[];
}

interface CommandTimings {
  /** Wall time of the measurement command alone. */
  measurementDurationMs: number;
  /** Wall time of the compile command alone. */
  compileDurationMs: number;
  /** Wall time of the preview command alone. */
  previewDurationMs: number;
}

interface PassExecution {
  /** Raw stdout of the measurement command (JSON array), when one ran. */
  measurementStdout?: string;
  timings: CommandTimings;
}

/**
 * Executes the Typst commands of a prepared pass. The sync executor runs them one after the
 * other and returns directly; the parallel executor launches measurement and compilation
 * together and resolves after both finished.
 */
interface TypstExecutor {
  readonly mode: RenderExecutionMode;
  runPass(commands: PassCommands): PassExecution | Promise<PassExecution>;
}

const syncTypstExecutor: TypstExecutor = {
  mode: "sync",
  runPass({ measure, compile, preview }) {
    const timings: CommandTimings = { measurementDurationMs: 0, compileDurationMs: 0, previewDurationMs: 0 };
    let measurementStdout: string | undefined;
    if (measure) {
      const measurementStarted = performance.now();
      measurementStdout = runTypst(measure);
      timings.measurementDurationMs = Math.round(performance.now() - measurementStarted);
    }
    const compileStarted = performance.now();
    runTypst(compile);
    timings.compileDurationMs = Math.round(performance.now() - compileStarted);
    if (preview) {
      const previewStarted = performance.now();
      runTypst(preview);
      timings.previewDurationMs = Math.round(performance.now() - previewStarted);
    }
    return { measurementStdout, timings };
  },
};

/** Builds the executor that overlaps the measurement and compile commands of one pass. */
function parallelTypstExecutor(scratchDir: string, launch: typeof spawn = spawn): TypstExecutor {
  return {
    mode: "parallel",
    async runPass({ measure, compile, preview }) {
      const timings: CommandTimings = { measurementDurationMs: 0, compileDurationMs: 0, previewDurationMs: 0 };
      const timed = async (args: string[]): Promise<{ stdout: string; durationMs: number }> => {
        const started = performance.now();
        const stdout = await runTypstAsync(args, scratchDir, launch);
        return { stdout, durationMs: Math.round(performance.now() - started) };
      };
      let measurementStdout: string | undefined;
      if (measure) {
        // Both commands are independent: the measurement reads `<id>.measure.typ` and prints JSON,
        // the compilation reads `<id>.typ` and writes the PDF. They share only read-only font and
        // package directories, so they are launched at the same instant. `allSettled` keeps a
        // failure from leaving a still-running sibling behind, and the measurement error wins,
        // which is the order the synchronous executor reports them in.
        const [measurement, compilation] = await Promise.allSettled([timed(measure), timed(compile)]);
        if (measurement.status === "fulfilled") timings.measurementDurationMs = measurement.value.durationMs;
        if (compilation.status === "fulfilled") timings.compileDurationMs = compilation.value.durationMs;
        if (measurement.status === "rejected") throw measurement.reason;
        if (compilation.status === "rejected") throw compilation.reason;
        measurementStdout = measurement.value.stdout;
      } else {
        // A4 documents have nothing to measure: a single sequential compile, as in the sync path.
        timings.compileDurationMs = (await timed(compile)).durationMs;
      }
      if (preview) timings.previewDurationMs = (await timed(preview)).durationMs;
      return { measurementStdout, timings };
    },
  };
}

/** Drives a sync executor; a parallel executor cannot be awaited from the synchronous pipeline. */
function runPassSync(executor: TypstExecutor, commands: PassCommands): PassExecution {
  const execution = executor.runPass(commands);
  if (execution instanceof Promise) throw new Error("The synchronous render path requires a synchronous Typst executor");
  return execution;
}

async function runPassAsync(executor: TypstExecutor, commands: PassCommands): Promise<PassExecution> {
  return await executor.runPass(commands);
}

function countPdfPages(pdfPath: string): number {
  const buffer = readFileSync(pdfPath);
  const matches = buffer.toString("latin1").match(/\/Type\s*\/Page\b/g);
  return matches?.length ?? 0;
}

/** Page PNG template written next to the PDF; `{p}` is expanded to the 1-based page number. */
function previewTemplatePath(pdfPath: string, documentId: string): string {
  return resolve(dirname(pdfPath), `${documentId}-page-{p}.png`);
}

/**
 * `typst compile` arguments exporting every page of `typstPath` as PNG. Shared by the preview
 * command of a render pass and by the one-off preview of a converged reflow render, so both write
 * the same file names next to `context.pdfPath`.
 */
function previewCommandArgs(context: RenderContext, documentId: string, typstPath: string): string[] {
  return [
    ...context.commonArgs,
    "--format",
    "png",
    "--ppi",
    String(context.options.ppi ?? 144),
    typstPath,
    previewTemplatePath(context.pdfPath, context.previewId),
  ];
}

/** The page PNGs that exist for one document, pages 1..pageCount, in page order. */
function collectPreviewPaths(pdfPath: string, documentId: string, pageCount: number): string[] {
  const paths: string[] = [];
  for (let page = 1; page <= pageCount; page += 1) {
    const previewPath = resolve(dirname(pdfPath), `${documentId}-page-${page}.png`);
    if (!existsSync(previewPath)) throw new Error(`Preview is missing for PDF page ${page}: ${previewPath}`);
    paths.push(previewPath);
  }
  return paths;
}

/**
 * Hash segment shared by every preview name of one output; see `previewId` in `createRenderContext`.
 *
 * It is derived from the output's file name, not from its absolute path. Previews sit next to
 * their PDF, so within one directory the file name alone tells outputs apart. Hashing the
 * absolute path made the same render produce differently named PNGs on two machines (or at two
 * checkout paths), so the manifests of the cross-platform pixel comparison could never be paired.
 */
function outputPreviewHash(pdfPath: string): string {
  return createHash("sha256").update(basename(pdfPath)).digest("hex").slice(0, 12);
}

/**
 * Visits the preview files of one output, `<document id>-<output hash>-page-<n>.png`, whichever
 * document id wrote them, and the orphans of its directory. A document id is a content hash by
 * default, so an edit alone renames every preview, and the previous names would otherwise outlive
 * the PDF they depict. Files kept are those of `keep.documentId` up to `keep.maxPage`; every
 * other preview of the output is stale.
 *
 * A preview whose hash segment belongs to no PDF in the directory is stale as well: its PDF
 * was renamed or deleted, or it was written under an earlier naming scheme.
 */
function forEachOutputPreview(
  pdfPath: string,
  keep: { documentId: string; maxPage: number } | undefined,
  remove: (path: string) => void,
): void {
  const directory = dirname(pdfPath);
  if (!existsSync(directory)) return;
  const names = readdirSync(directory);
  const current = outputPreviewHash(pdfPath);
  const live = new Set(names.filter((name) => name.toLowerCase().endsWith(".pdf")).map((name) => outputPreviewHash(resolve(directory, name))));
  const pattern = /^(.+)-([0-9a-f]{12})-page-(\d+)\.png$/;
  for (const name of names) {
    const match = pattern.exec(name);
    if (!match) continue;
    if (match[2] === current) {
      if (keep && match[1] === keep.documentId && Number(match[3]) <= keep.maxPage) continue;
    } else {
      if (live.has(match[2])) continue;
      // Another process publishes its fresh previews before renaming its PDF. Its
      // pages must not be mistaken for an orphan during that short transaction.
      const stat = statSync(resolve(directory, name), { throwIfNoEntry: false });
      if (!stat || Date.now() - stat.mtimeMs < 5 * 60_000) continue;
    }
    remove(resolve(directory, name));
  }
}

interface AssetBoundary {
  /** Lexical asset root, used to build candidate paths exactly as before. */
  assetRoot: string;
  /** Real (junction/symlink free) asset root. */
  assetRootReal: string;
  /** Real workspace root. */
  workspaceReal: string;
  /** Per-render cache so one realpath per distinct asset is enough across reflow passes. */
  cache: Map<string, string>;
}

function safeAssetPath(boundary: AssetBoundary, src: string): string {
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(src)) {
    throw new Error(`Remote assets are not allowed in the offline editorial pipeline: ${src}`);
  }
  const candidate = resolve(boundary.assetRoot, src);
  const cached = boundary.cache.get(candidate);
  if (cached !== undefined) return cached;
  // Fast lexical rejection: keeps plain `../` escapes away from the filesystem entirely.
  if (!isWithin(boundary.assetRoot, candidate)) {
    throw new Error(`Asset escapes asset root: ${src}`);
  }
  if (!existsSync(candidate)) throw new Error(`Asset not found: ${candidate}`);
  // Boundary decisions below use the resolved real target, so a junction or symlink cannot smuggle
  // a file from outside the workspace in. (existsSync above only produces the not-found error.)
  const realAsset = realPathOfNearestExisting(candidate);
  assertWithinWorkspace(boundary.assetRootReal, realAsset, "Asset", ({ target, realPath }) =>
    `Asset escapes asset root: ${target} (resolved real path: ${realPath})`);
  const withinWorkspace = assertWithinWorkspace(boundary.workspaceReal, realAsset, "Asset", ({ realPath }) =>
    `Asset must stay inside the editorial-engine workspace: ${realPath}`);
  boundary.cache.set(candidate, withinWorkspace);
  return withinWorkspace;
}

function mergeSourceNodeMaps(
  base: Record<string, string[]>,
  next: Record<string, string[]>,
): Record<string, string[]> {
  const merged: Record<string, string[]> = {};
  for (const [key, values] of Object.entries(base)) {
    merged[key] = [...new Set(values.flatMap((value) => next[value] ?? [value]))];
  }
  for (const [key, values] of Object.entries(next)) {
    merged[key] = [...new Set([...(merged[key] ?? []), ...values])];
  }
  return merged;
}

function readDeckMeasurementReport(pdfPath: string): DeckMeasurementReport | undefined {
  const path = deckMeasurementsPath(pdfPath);
  if (!existsSync(path)) return undefined;
  return JSON.parse(readFileSync(path, "utf8")) as DeckMeasurementReport;
}

function existingDeckMatches(pdfPath: string, document: EditorialDocument, targetSlide: number): boolean {
  let existing: EditorialDocument;
  try {
    existing = editorialDocumentSchema.parse(JSON.parse(readFileSync(`${pdfPath}.ast.json`, "utf8")));
  } catch {
    return false;
  }
  if (existing.id !== document.id
    || existing.title !== document.title
    || existing.subtitle !== document.subtitle
    || existing.author !== document.author
    || existing.mode !== document.mode
    || existing.theme !== document.theme
    || existing.language !== document.language) return false;
  const existingSlides = splitDeckSlides(existing);
  const candidateSlides = splitDeckSlides(JSON.parse(JSON.stringify(document)) as EditorialDocument);
  return existingSlides.length === candidateSlides.length
    && candidateSlides.every((slide, index) => index === targetSlide - 1 || isDeepStrictEqual(existingSlides[index], slide));
}

// Parsing a whole PDF with the default parse speed yields to the event loop every
// 100 objects (setTimeout(0) per tick, several ms each on Windows). The hot patch
// path parses the deck twice per run, so parse without cooperative yielding.
const FAST_PDF_LOAD = { parseSpeed: ParseSpeeds.Fastest, updateMetadata: false } as const;
// Saving with the default objectsPerTick (50) and updateFieldAppearances also forces
// periodic macrotask yields plus an AcroForm lookup; these PDFs carry no form fields.
const FAST_PDF_SAVE = { objectsPerTick: Number.POSITIVE_INFINITY, updateFieldAppearances: false } as const;

function defaultOutput(root: string, document: EditorialDocument, deckSlide?: number): string {
  const name = deckSlide === undefined ? document.id : `${document.id}-slide-${deckSlide}`;
  return resolve(root, "dist", `${name}.pdf`);
}

function outputQueueKey(root: string, output: string): string {
  const key = realPathOfNearestExisting(resolve(root, output));
  return `output:${process.platform === "win32" ? key.toLowerCase() : key}`;
}

/**
 * Renders a document, returning synchronously. Physical slide measurement and compilation run one
 * after the other; use `renderDocumentAsync` to overlap them.
 */
export function renderDocument(documentInput: EditorialDocument, options: RenderOptions = {}): RenderResult {
  const started = performance.now();
  const document = editorialDocumentSchema.parse(documentInput);
  const root = realWorkspaceRoot(findProjectRoot(options.root ?? process.cwd()));
  const publication = preparePublication(root, document, options);
  if (OUTPUT_QUEUES.has(outputQueueKey(root, publication.finalPdf))) {
    throw new Error(`Output is busy with an asynchronous render: ${publication.finalPdf}`);
  }
  const result = renderPassSync(document, { ...options, root, output: publication.stagedPdf }, options.deckSlide !== undefined);
  return publishRender(root, publication, result, started);
}

/**
 * Asynchronous twin of `renderDocument`: same parameters, same `RenderResult`, same error messages.
 * The single difference is that the two independent Typst commands of a pass (physical slide
 * measurement and PDF compilation) are launched at the same instant instead of one after the other,
 * which removes roughly one Typst process startup (~70-90 ms) from a deck render.
 */
export async function renderDocumentAsync(
  documentInput: EditorialDocument,
  options: RenderOptions = {},
): Promise<RenderResult> {
  const document = editorialDocumentSchema.parse(documentInput);
  const root = realWorkspaceRoot(findProjectRoot(options.root ?? process.cwd()));
  const output = options.output ?? defaultOutput(root, document, options.deckSlide);
  // A single-slide render writes the same output PDF, AST and preview names as a full render, so it
  // takes the same queue. `replaceDeckSlide` renders its private probe through `renderPassAsync`
  // instead: it already holds the queue of the document it patches.
  return await withOutputQueue(root, output, () => renderThenPublish(document, root, { ...options, output }));
}

interface RenderPublication {
  finalPdf: string;
  stagedPdf: string;
  backupDirectory: string;
}

function preparePublication(root: string, document: EditorialDocument, options: RenderOptions): RenderPublication {
  const finalPdf = assertWithinWorkspace(root, options.output ?? defaultOutput(root, document, options.deckSlide), "output");
  const taskId = newRenderTaskId(document, { ...options, output: finalPdf });
  const directory = assertWithinWorkspace(root, resolve(root, ".editorial/tmp", taskId), "temporary directory");
  return { finalPdf, stagedPdf: resolve(directory, basename(finalPdf)), backupDirectory: resolve(directory, "previous") };
}

function publishRender(root: string, publication: RenderPublication, result: RenderResult, started: number): RenderResult {
  const { finalPdf: pdfPath, backupDirectory } = publication;
  const outputDirectory = dirname(pdfPath);
  const astPath = `${pdfPath}.ast.json`;
  const measurementPath = deckMeasurementsPath(pdfPath);
  const stagedMeasurement = result.measurementPath && existsSync(result.measurementPath) ? result.measurementPath : undefined;
  const previewPaths = result.previewPaths.map((path) => resolve(outputDirectory, basename(path)));
  const changes: OutputChange[] = [
    ...result.previewPaths.map((staged, index) => ({ staged, target: previewPaths[index] })),
    { staged: result.astPath, target: astPath },
    { staged: stagedMeasurement, target: measurementPath },
    { staged: result.reportLayoutPath, target: reportLayoutPath(pdfPath) },
  ];
  const currentPreviews = new Set(previewPaths);
  forEachOutputPreview(pdfPath, undefined, (target) => {
    if (!currentPreviews.has(target)) changes.push({ target });
  });
  changes.push({ staged: result.pdfPath, target: pdfPath });
  mkdirSync(assertWithinWorkspace(root, outputDirectory, "output directory"), { recursive: true });
  publishOutputChanges(root, backupDirectory, changes);
  return {
    ...result, pdfPath, astPath, previewPaths, durationMs: Math.round(performance.now() - started),
    measurementPath: stagedMeasurement ? measurementPath : undefined,
    reportLayoutPath: result.reportLayoutPath ? reportLayoutPath(pdfPath) : undefined,
  };
}

async function renderThenPublish(document: EditorialDocument, root: string, options: RenderOptions): Promise<RenderResult> {
  const started = performance.now();
  const publication = preparePublication(root, document, options);
  const result = await renderPassAsync(document, { ...options, root, output: publication.stagedPdf }, options.deckSlide !== undefined);
  return publishRender(root, publication, result, started);
}

/** Serializes work sharing a final output, including its previews and AST sidecars. */
async function withOutputQueue<T>(root: string, output: string, work: () => Promise<T>): Promise<T> {
  const key = outputQueueKey(root, output);
  const previous = OUTPUT_QUEUES.get(key) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolvePromise) => { release = resolvePromise; });
  OUTPUT_QUEUES.set(key, current);
  await previous;
  try {
    return await work();
  } finally {
    release();
    if (OUTPUT_QUEUES.get(key) === current) OUTPUT_QUEUES.delete(key);
  }
}

/** Serializes one document's complete load/render/store transaction at the product boundary. */
export async function withDocumentQueue<T>(root: string, documentId: string, work: () => Promise<T>): Promise<T> {
  const key = `document:${realWorkspaceRoot(root)}:${documentId}`;
  const previous = OUTPUT_QUEUES.get(key) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolvePromise) => { release = resolvePromise; });
  OUTPUT_QUEUES.set(key, current);
  await previous;
  try {
    return await work();
  } finally {
    release();
    if (OUTPUT_QUEUES.get(key) === current) OUTPUT_QUEUES.delete(key);
  }
}

/** Automatic deck reflow bookkeeping, shared by every pass of one render call. */
interface ReflowState {
  enabled: boolean;
  maxPasses: number;
  passes: number;
  changes: DeckReflowChange[];
  unresolved: number[];
  sourceNodeMap: Record<string, string[]>;
}

/** Everything one render needs before the first Typst command starts: boundaries, paths, sources. */
interface RenderContext {
  started: number;
  parsedDocument: EditorialDocument;
  document: EditorialDocument;
  options: RenderOptions;
  root: string;
  pdfPath: string;
  tempDir: string;
  generatedDir: string;
  /** Uniqueness scope of generated source files; shared only by nested reflow passes. */
  taskId: string;
  /** Preview files are namespaced by final output, not only by document id. */
  previewId: string;
  fonts: string;
  packagePath: string;
  typstOptions: TypstRenderOptions;
  /** `typst compile` arguments shared by the PDF command and the PNG preview command. */
  commonArgs: string[];
  reflow: ReflowState;
  /** Source/sidecar paths from the converged probe, exposed by the outer reflow result. */
  convergedTypstPath?: string;
  convergedMeasurementTypstPath?: string;
  convergedMeasurementPath?: string;
}

function newRenderTaskId(document: EditorialDocument, options: RenderOptions): string {
  const output = resolve(options.output ?? `dist/${document.id}.pdf`);
  const scope = `${document.id}\0${output}\0${options.deckSlide ?? "document"}\0${process.pid}\0${Date.now()}\0${Math.random()}`;
  // Source files are immutable per call, even after the final output queue advances.
  return createHash("sha256").update(scope).digest("hex").slice(0, 20);
}

/**
 * A render leaves its Typst source behind so that a failure can be read back through
 * `typstPath`. Without a limit the two task directories would grow with every call and every
 * reflow pass, so a new task directory removes the ones last changed longer ago than this. A
 * render takes seconds; nothing still in use is a day old.
 */
export const TASK_DIRECTORY_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const TASK_DIRECTORY_SWEEP_INTERVAL_MS = 60 * 60 * 1000;
const TASK_DIRECTORIES = [".editorial/tmp", ".editorial/assets"] as const;
const TASK_ID_PATTERN = /^[0-9a-f]{20}$/;
const TASK_DIRECTORY_SWEEPS = new Map<string, number>();

/**
 * Removes the expired task directories under `root` and returns how many were removed. Only a
 * real directory named like a task id is a candidate: loose files, other names and links are
 * left alone, and so is a parent that resolves outside the workspace. Removal is best effort; a
 * directory that cannot be removed now is left for a later sweep.
 */
export function sweepTaskDirectories(root: string, now = Date.now(), maxAgeMs = TASK_DIRECTORY_MAX_AGE_MS): number {
  let removed = 0;
  for (const name of TASK_DIRECTORIES) {
    const parent = resolve(root, name);
    try {
      if (!existsSync(parent)) continue;
      assertWithinWorkspace(root, parent, "task directory root");
      for (const entry of readdirSync(parent, { withFileTypes: true })) {
        // A link is never `isDirectory()`, so this scan follows nothing and only stats a real
        // task directory. One real-path check right before the removal catches a directory that
        // was replaced by a link between the two calls; that check is only paid for what goes.
        if (!TASK_ID_PATTERN.test(entry.name) || !entry.isDirectory()) continue;
        const directory = resolve(parent, entry.name);
        try {
          if (now - statSync(directory).mtimeMs <= maxAgeMs) continue;
          assertWithinWorkspace(root, directory, "task directory");
          rmSync(directory, { recursive: true, force: true });
          removed += 1;
        } catch {
          // In use by another render, or not removable right now: the next sweep tries again.
        }
      }
    } catch {
      // No task directory root here, or it sits outside the workspace: nothing to sweep.
    }
  }
  return removed;
}

/** A per-call source namespace prevents independent tasks with the same document id from mixing. */
function taskSourceId(context: RenderContext, document: EditorialDocument): string {
  // Preserve public per-document source names for full renders. A single-slide probe
  // has its own name and therefore cannot overwrite the parent full-render source.
  return `${document.id}${context.options.deckSlide === undefined ? "" : `-slide-${context.options.deckSlide}`}`;
}

function createRenderContext(documentInput: EditorialDocument, options: RenderOptions, disableReflow: boolean): RenderContext {
  const started = performance.now();
  const parsedDocument = editorialDocumentSchema.parse(documentInput);
  if (options.deckSlide !== undefined && parsedDocument.mode !== "deck") {
    throw new Error("deckSlide can only be used with deck documents");
  }
  const document = options.deckSlide === undefined
    ? parsedDocument
    : deckSlideDocument(parsedDocument, options.deckSlide);
  // Resolve the workspace through realpath once per pass; reflow re-enters this function, so the
  // result is also memoized in REAL_ROOT_CACHE. Every boundary decision below uses this value.
  const root = realWorkspaceRoot(findProjectRoot(options.root ?? process.cwd()));
  const assetRoot = assertWithinWorkspace(root, resolve(options.assetRoot ?? root), "assetRoot");
  const assetBoundary: AssetBoundary = {
    assetRoot,
    assetRootReal: realPathOfNearestExisting(assetRoot),
    workspaceReal: root,
    cache: new Map<string, string>(),
  };
  const fonts = resolve(root, "fonts");
  const packagePath = resolve(root, "vendor/typst");
  if (!existsSync(fonts)) throw new Error(`Offline font directory not found: ${fonts}`);
  if (!existsSync(packagePath)) throw new Error(`Offline Typst package directory not found: ${packagePath}`);

  const taskId = newRenderTaskId(parsedDocument, options);
  const tempDir = assertWithinWorkspace(root, resolve(root, ".editorial/tmp", taskId), "temporary directory");
  const generatedDir = assertWithinWorkspace(root, resolve(root, ".editorial/assets", taskId), "generated assets directory");
  mkdirSync(tempDir, { recursive: true });
  mkdirSync(generatedDir, { recursive: true });
  // Recheck after mkdir: the operation must not have traversed a newly installed link.
  assertWithinWorkspace(root, tempDir, "temporary directory");
  assertWithinWorkspace(root, generatedDir, "generated assets directory");
  // The new directories above are fresh, so they are never a candidate. Reflow re-enters this
  // function several times per render, hence the interval.
  const sweptAt = TASK_DIRECTORY_SWEEPS.get(root);
  if (sweptAt === undefined || started - sweptAt >= TASK_DIRECTORY_SWEEP_INTERVAL_MS) {
    TASK_DIRECTORY_SWEEPS.set(root, started);
    sweepTaskDirectories(root);
  }
  // The output may not exist yet, so the check resolves its nearest existing ancestor: that is what
  // catches `.editorial/tmp/<junction>/out.pdf`. Validate before mkdir so nothing is created outside.
  const pdfPath = assertWithinWorkspace(root, resolve(options.output ?? resolve(root, "dist", `${document.id}.pdf`)), "output");
  const previewId = `${document.id}-${outputPreviewHash(pdfPath)}`;
  const outputDirectory = assertWithinWorkspace(root, dirname(pdfPath), "output directory");
  mkdirSync(outputDirectory, { recursive: true });
  assertWithinWorkspace(root, pdfPath, "output");
  const sourcePath = (absolutePath: string) => relative(tempDir, absolutePath).replaceAll("\\", "/");
  // Typst resolves string paths relative to the file that contains image(), not
  // necessarily the generated source. Root-relative paths are stable through
  // imported primitives and per-call temporary directories.
  const assetPath = (absolutePath: string) => `/${relative(root, absolutePath).replaceAll("\\", "/")}`;

  const resolveImage = (src: string) => assetPath(assertWithinWorkspace(root, safeAssetPath(assetBoundary, src), "Asset"));
  // The generated SVG names use the document id. Every pass of a render (including the reflow
  // passes, which only rewrite `children`) keeps this id, so one captured copy is enough.
  const resolveDiagram = (node: Extract<EditorialNode, { type: "diagram" }>) => {
    if (node.kind === "svg") {
      if (!node.src) throw new Error(`SVG diagram ${node.id} requires src`);
      return assetPath(safeAssetPath(assetBoundary, node.src));
    }
    const svgPath = resolve(generatedDir, `${document.id}-${node.id}.svg`);
    if (node.kind === "flow") {
      if (!node.nodes?.length) throw new Error(`Flow diagram ${node.id} requires nodes`);
      const renderer = document.mode === "deck" ? renderDeckFlowSvg : renderFlowSvg;
      writeFileSync(assertWithinWorkspace(root, svgPath, "generated asset"), renderer({ nodes: node.nodes, edges: node.edges ?? [] }, document.theme), "utf8");
    } else {
      const diagram = {
        kind: node.kind,
        title: node.title,
        layers: node.layers,
        events: node.events,
        items: node.kind === "kpi" ? node.metrics : node.items,
        labels: node.labels,
        values: node.values,
        unit: node.unit,
      };
      writeFileSync(assertWithinWorkspace(root, svgPath, "generated asset"), renderDiagramSvg(diagram as Diagram, document.theme), "utf8");
    }
    return assetPath(svgPath);
  };

  const tokensPath = sourcePath(resolve(root, "packages/tokens/tokens.typ"));
  const primitivesPath = sourcePath(resolve(root, "packages/primitives/primitives.typ"));
  const deckLayout = options.deckSlide === undefined
    ? undefined
    : planDeckLayouts(splitDeckSlides(parsedDocument))[options.deckSlide - 1];
  const typstOptions: TypstRenderOptions = {
    tokensPath,
    primitivesPath,
    resolveImage,
    resolveDiagram,
    deckLayout,
    deckSlides: options.deckSlide === undefined ? undefined : [options.deckSlide],
  };
  const canReflow = !disableReflow && document.mode === "deck" && options.deckSlide === undefined && options.autoSplit !== false;
  return {
    started,
    parsedDocument,
    document,
    options,
    root,
    pdfPath,
    tempDir,
    generatedDir,
    taskId,
    previewId,
    fonts,
    packagePath,
    typstOptions,
    commonArgs: [
      "compile",
      "--root",
      root,
      "--font-path",
      fonts,
      "--package-path",
      packagePath,
      "--package-cache-path",
      packagePath,
      "--ignore-system-fonts",
      "--creation-timestamp",
      "0",
    ],
    reflow: {
      enabled: canReflow,
      maxPasses: Math.max(1, Math.min(12, options.maxReflowPasses ?? 6)),
      passes: 0,
      changes: [],
      unresolved: [],
      sourceNodeMap: {},
    },
  };
}

/** Outcome of feeding one measured pass into the automatic reflow loop. */
type ReflowStep =
  /** No overflow left: the measured pass is the final render. */
  | { kind: "rendered"; result: RenderResult }
  /** The document changed; render the next candidate and measure again. */
  | { kind: "next"; candidate: EditorialDocument }
  /** Stop splitting and render this document as the final one. */
  | { kind: "stop"; candidate: EditorialDocument };

/**
 * Advances the automatic reflow loop by one pass. Shared by the synchronous and the asynchronous
 * pipeline so both split pages identically, honour the same pass limit and stop for the same
 * reasons; only the rendering of the measured pass itself differs.
 */
function advanceReflow(state: ReflowState, candidate: EditorialDocument, measured: RenderResult): ReflowStep {
  const overflow = measured.deckMeasurements?.some((item) => item.overflowPt > 0.01 || item.titleOverflowPt > 0.01) ?? false;
  if (!overflow) {
    measured.reflow = {
      enabled: true,
      passes: state.passes,
      changed: state.passes > 0,
      changes: state.changes,
      unresolved: state.unresolved,
      sourceNodeMap: state.sourceNodeMap,
    };
    return { kind: "rendered", result: measured };
  }
  const reflowed = reflowDeckDocument(candidate, measured.deckMeasurements ?? []);
  state.unresolved = reflowed.unresolved;
  if (!reflowed.changed) return { kind: "stop", candidate };
  state.changes.push(...reflowed.changes);
  state.sourceNodeMap = mergeSourceNodeMaps(state.sourceNodeMap, reflowed.sourceNodeMap);
  state.passes += 1;
  // An unsplittable slide is reported on its own; it must not stop other changed
  // slides from being measured and split again. Only a completely static round stops.
  if (!reflowed.canContinue) return { kind: "stop", candidate: reflowed.document };
  return { kind: "next", candidate: reflowed.document };
}

/** A pass whose sources are written and whose Typst commands are ready to run. */
interface PreparedPass {
  document: EditorialDocument;
  typstPath: string;
  measurementTypstPath: string;
  astPath: string;
  /** True when a PNG preview command is scheduled. */
  preview: boolean;
  commands: PassCommands;
}

/**
 * Writes the Typst sources and the AST of one pass and returns the commands to execute.
 * Both pipelines call this, so the writes happen in the same order (deck `.typ`, AST,
 * `.measure.typ`) and the synchronous render keeps producing byte-identical artifacts.
 */
function preparePass(context: RenderContext, document: EditorialDocument): PreparedPass {
  const { tempDir, pdfPath, commonArgs, root, fonts, packagePath, options } = context;
  const sourceId = taskSourceId(context, document);
  const typstPath = assertWithinWorkspace(root, resolve(tempDir, `${sourceId}.typ`), "Typst source");
  const measurementTypstPath = assertWithinWorkspace(root, resolve(tempDir, `${sourceId}.measure.typ`), "measurement source");
  const typstSource = generateTypst(document, context.typstOptions);
  writeFileSync(assertWithinWorkspace(root, typstPath, "Typst source"), typstSource, "utf8");

  // Revalidate every derived write, including files whose parent existed at context creation.
  const astPath = assertWithinWorkspace(root, `${pdfPath}.ast.json`, "AST output");
  writeFileSync(astPath, JSON.stringify(document, null, 2), "utf8");

  const commands: PassCommands = { compile: [...commonArgs, typstPath, assertWithinWorkspace(root, pdfPath, "output")] };
  if (document.mode === "deck") {
    const measurementSource = generateDeckMeasurementTypst(document, context.typstOptions);
    writeFileSync(assertWithinWorkspace(root, measurementTypstPath, "measurement source"), measurementSource, "utf8");
    commands.measure = [
      "eval",
      "query(<editorial-slide-measure>).map(it => it.value)",
      "--in",
      measurementTypstPath,
      "--root",
      root,
      "--font-path",
      fonts,
      "--package-path",
      packagePath,
      "--package-cache-path",
      packagePath,
      "--ignore-system-fonts",
      "--creation-timestamp",
      "0",
    ];
  } else if (needsReportLayout(document.children)) {
    commands.measure = [
      "eval", reportLayoutQuery, "--in", typstPath,
      ...commonArgs.slice(1),
    ];
  }
  const preview = options.preview !== false;
  if (preview) {
    commands.preview = previewCommandArgs(context, document.id, typstPath);
  } else {
    // A successful no-preview render must not leave stale evidence of an earlier render.
    forEachOutputPreview(pdfPath, undefined, (path) => unlinkSync(assertWithinWorkspace(root, path, "preview output")));
  }
  return { document, typstPath, measurementTypstPath, astPath, preview, commands };
}

/** A failed render leaves no preview behind: none of them depicts the PDF that is on disk now. */
function clearDocumentPreviews(context: RenderContext): void {
  forEachOutputPreview(context.pdfPath, undefined, (path) => unlinkSync(assertWithinWorkspace(context.root, path, "preview output")));
}

/** Records the outcome of the one-off preview command run for a converged reflow render. */
function recordReflowPreview(context: RenderContext, result: RenderResult, previewStarted: number): RenderResult {
  if (result.pageCount < 1) throw new Error(`Cannot preview an empty PDF: ${context.pdfPath}`);
  forEachOutputPreview(context.pdfPath, { documentId: context.document.id, maxPage: result.pageCount }, (path) =>
    unlinkSync(assertWithinWorkspace(context.root, path, "preview output")));
  // The outer context only tracks the whole-call timer and original preview option.
  // All paths and measurements belong to the converged pass that actually wrote them.
  const durationMs = Math.round(performance.now() - context.started);
  result.typstPath = context.convergedTypstPath ?? result.typstPath;
  result.measurementTypstPath = context.convergedMeasurementTypstPath ?? result.measurementTypstPath;
  result.measurementPath = context.convergedMeasurementPath ?? result.measurementPath;
  result.previewDurationMs = Math.round(performance.now() - previewStarted);
  result.previewPaths = collectPreviewPaths(context.pdfPath, context.previewId, result.pageCount);
  // The converged pass only measured itself; the render as a whole also contains the reflow
  // probes and this preview command, so `durationMs` covers the whole call.
  result.durationMs = Math.round(performance.now() - context.started);
  return result;
}

/**
 * Completes a converged reflow result with the PNG previews the caller asked for.
 *
 * The reflow loop renders every candidate with `preview: false` (a probe must not pay for a PNG
 * export), so its converged pass never ran the preview command and used to be returned as-is,
 * which silently dropped every preview of a deck render. When previews are wanted, the single
 * missing command runs here on the `.typ` that pass already wrote — the same file `typstPath`
 * points at, and the same document the result carries. No PDF is recompiled: the only added cost
 * is the one PNG export. With `preview: false` the result is returned untouched.
 */
function completeReflowPreviewSync(context: RenderContext, result: RenderResult): RenderResult {
  if (context.options.preview === false) return result;
  const previewStarted = performance.now();
  try {
    runTypst(previewCommandArgs(context, result.documentId, result.typstPath));
  } catch (error) {
    clearDocumentPreviews(context);
    throw error;
  }
  return recordReflowPreview(context, result, previewStarted);
}

/** Asynchronous twin of `completeReflowPreviewSync`; see its contract. */
async function completeReflowPreviewAsync(context: RenderContext, result: RenderResult): Promise<RenderResult> {
  if (context.options.preview === false) return result;
  const previewStarted = performance.now();
  try {
    await runTypstAsync(previewCommandArgs(context, result.documentId, result.typstPath), context.tempDir, context.options.typstSpawn);
  } catch (error) {
    clearDocumentPreviews(context);
    throw error;
  }
  return recordReflowPreview(context, result, previewStarted);
}

/** Synchronous pipeline: one pass, then the automatic reflow loop, all with blocking Typst calls. */
function renderPassSync(documentInput: EditorialDocument, options: RenderOptions, disableReflow: boolean): RenderResult {
  const context = createRenderContext(documentInput, options, disableReflow);
  let document = context.document;
  if (context.reflow.enabled) {
    let candidate = document;
    for (let pass = 0; pass < context.reflow.maxPasses; pass += 1) {
      const measured = renderPassSync(candidate, { ...options, preview: false }, true);
      const step = advanceReflow(context.reflow, candidate, measured);
      // The probe pass deliberately skipped the preview command; add it back for the final document.
      if (step.kind === "rendered") {
        context.convergedTypstPath = step.result.typstPath;
        context.convergedMeasurementTypstPath = step.result.measurementTypstPath;
        context.convergedMeasurementPath = step.result.measurementPath;
        return completeReflowPreviewSync(context, step.result);
      }
      candidate = step.candidate;
      if (step.kind === "stop") break;
    }
    document = candidate;
  }
  const prepared = preparePass(context, document);
  const execution = runPassSync(syncTypstExecutor, prepared.commands);
  try {
    return assemblePass(context, prepared, execution, syncTypstExecutor.mode);
  } catch (error) {
    if (prepared.preview) clearDocumentPreviews(context);
    throw error;
  }
}

/** Parallel pipeline: identical loop, but measurement and compilation overlap inside every pass. */
async function renderPassAsync(documentInput: EditorialDocument, options: RenderOptions, disableReflow: boolean): Promise<RenderResult> {
  const context = createRenderContext(documentInput, options, disableReflow);
  const executor = parallelTypstExecutor(context.tempDir, options.typstSpawn);
  let document = context.document;
  if (context.reflow.enabled) {
    let candidate = document;
    for (let pass = 0; pass < context.reflow.maxPasses; pass += 1) {
      // The reflow pass itself runs measurement and compilation concurrently; the loop then
      // awaits it and splits again, so each round is still strictly ordered.
      const measured = await renderPassAsync(candidate, { ...options, preview: false }, true);
      const step = advanceReflow(context.reflow, candidate, measured);
      // Same completion as the sync pipeline: only the missing PNG export is added.
      if (step.kind === "rendered") {
        context.convergedTypstPath = step.result.typstPath;
        context.convergedMeasurementTypstPath = step.result.measurementTypstPath;
        context.convergedMeasurementPath = step.result.measurementPath;
        return await completeReflowPreviewAsync(context, step.result);
      }
      candidate = step.candidate;
      if (step.kind === "stop") break;
    }
    document = candidate;
  }
  const prepared = preparePass(context, document);
  const execution = await runPassAsync(executor, prepared.commands);
  try {
    return assemblePass(context, prepared, execution, executor.mode);
  } catch (error) {
    if (prepared.preview) clearDocumentPreviews(context);
    throw error;
  }
}

/**
 * Builds the `RenderResult` from a prepared pass and its executed commands. Shared by both
 * pipelines: every field is measured the same way; only `execution` names the scheduling mode.
 */
function assemblePass(
  context: RenderContext,
  prepared: PreparedPass,
  execution: PassExecution,
  executionMode: RenderExecutionMode,
): RenderResult {
  const { document } = prepared;
  const { options, pdfPath, started, reflow } = context;
  let measurementReport: DeckMeasurementReport | undefined;
  let measurementPath: string | undefined;
  let layoutPath: string | undefined;
  if (execution.measurementStdout !== undefined && document.mode === "a4") {
    const layout = reportLayoutSchema.parse({ version: 1, markers: JSON.parse(execution.measurementStdout) });
    layoutPath = assertWithinWorkspace(context.root, reportLayoutPath(pdfPath), "A4 layout output");
    writeFileSync(layoutPath, JSON.stringify(layout, null, 2), "utf8");
  } else if (execution.measurementStdout !== undefined) {
    measurementReport = normalizeDeckMeasurements(JSON.parse(execution.measurementStdout), execution.timings.measurementDurationMs);
    const expectedSlides = splitDeckSlides(document);
    const validSequence = options.deckSlide === undefined
      ? measurementReport.slides.length === expectedSlides.length
        && measurementReport.slides.every((slide, index) => slide.slide === index + 1)
      : measurementReport.slides.length === 1 && measurementReport.slides[0]?.slide === options.deckSlide;
    if (!validSequence) {
      const expected = options.deckSlide === undefined ? `continuous from 1 to ${expectedSlides.length}` : `only slide ${options.deckSlide}`;
      throw new Error(`Typst slide measurements must be ordered and contain ${expected}`);
    }
    const plannedLayouts = planDeckLayouts(splitDeckSlides(context.parsedDocument));
    const mismatchedLayout = measurementReport.slides.find((slide) => slide.layout !== plannedLayouts[slide.slide - 1]);
    if (mismatchedLayout) {
      throw new Error(`Typst measurement layout mismatch on slide ${mismatchedLayout.slide}: ${mismatchedLayout.layout} !== ${plannedLayouts[mismatchedLayout.slide - 1]}`);
    }
    measurementPath = options.deckSlide === undefined
      ? writeDeckMeasurements(assertWithinWorkspace(context.root, pdfPath, "output"), measurementReport)
      : deckMeasurementsPath(pdfPath);
  }

  const pageCount = countPdfPages(pdfPath);
  if (pageCount < 1) throw new Error(`Rendered PDF has no pages: ${pdfPath}`);
  // Only a pass that ran the preview command has PNGs to report; a reflow probe never does.
  if (prepared.preview) {
    // Pages beyond the final count and every preview of another document id are stale now.
    forEachOutputPreview(pdfPath, { documentId: document.id, maxPage: pageCount }, (path) =>
      unlinkSync(assertWithinWorkspace(context.root, path, "preview output")));
  }
  const previewPaths = prepared.preview ? collectPreviewPaths(pdfPath, context.previewId, pageCount) : [];

  return {
    documentId: document.id,
    mode: document.mode,
    theme: document.theme,
    renderedDocument: document,
    ...(document.template ? { templatePlan: describeTemplate(document) } : {}),
    pdfPath,
    astPath: prepared.astPath,
    typstPath: prepared.typstPath,
    previewPaths,
    pageCount,
    bytes: readFileSync(pdfPath).byteLength,
    durationMs: Math.round(performance.now() - started),
    compileDurationMs: execution.timings.compileDurationMs,
    previewDurationMs: execution.timings.previewDurationMs,
    measurementDurationMs: measurementReport?.measurementDurationMs ?? 0,
    reassembleDurationMs: 0,
    measurementPath,
    ...(layoutPath ? { reportLayoutPath: layoutPath, reportLayoutDurationMs: execution.timings.measurementDurationMs } : {}),
    measurementTypstPath: measurementReport ? prepared.measurementTypstPath : undefined,

    deckMeasurements: measurementReport?.slides,
    reflow: document.mode === "deck" && options.deckSlide === undefined ? {
      enabled: reflow.enabled,
      passes: reflow.passes,
      changed: reflow.passes > 0,
      changes: reflow.changes,
      unresolved: reflow.unresolved,
      sourceNodeMap: reflow.sourceNodeMap,
    } : undefined,
    pageScope: options.deckSlide === undefined ? "document" : "slide",
    slideIndex: options.deckSlide,
    execution: executionMode,
  };
}

export async function replaceDeckSlide(
  documentInput: EditorialDocument,
  slideNumber: number,
  options: Omit<RenderOptions, "output" | "deckSlide"> & { output: string },
): Promise<RenderResult> {
  const started = performance.now();
  const document = editorialDocumentSchema.parse(documentInput);
  if (document.mode !== "deck") throw new Error("Single-slide replacement is only available for deck documents");
  const root = realWorkspaceRoot(findProjectRoot(options.root ?? process.cwd()));
  // The hot patch rewrites the existing PDF in place, so its target needs the same real-path
  // boundary check as a fresh render (a junction output would otherwise be overwritten outside).
  const pdfPath = assertWithinWorkspace(root, options.output, "output");
  return await withOutputQueue(root, pdfPath, async () => {
  if (!existsSync(pdfPath)) throw new Error(`Render the deck before patching it: ${pdfPath}`);

  const original = await PDFDocument.load(readFileSync(pdfPath), FAST_PDF_LOAD);
  const pageCount = original.getPageCount();
  const slides = splitDeckSlides(document);
  const fallback = async (reason: HotPatchFallbackReason): Promise<RenderResult> => {
    // Falls back to a full deck render; the async path keeps measurement and compilation overlapped.
    const rendered = await renderThenPublish(document, root, { ...options, output: pdfPath });
    return {
      ...rendered,
      durationMs: Math.round(performance.now() - started),
      hotPatch: { applied: false, reason },
    };
  };
  if (pageCount !== slides.length) return await fallback("slide-count-changed");
  if (!existingDeckMatches(pdfPath, document, slideNumber)) return await fallback("source-mismatch");

  const measurementPath = deckMeasurementsPath(pdfPath);
  if (!existsSync(measurementPath)) {
    throw new Error(`Deck measurements are missing; run a full deck render before patching: ${measurementPath}`);
  }
  const existingMeasurements = readDeckMeasurementReport(pdfPath);
  const existingLayouts = existingMeasurements?.slides.map((slide) => slide.layout);
  const plannedLayouts = planDeckLayouts(slides);
  const layoutDrift = !existingLayouts
    || existingLayouts.length !== plannedLayouts.length
    || plannedLayouts.some((layout, index) => index !== slideNumber - 1 && existingLayouts[index] !== layout);
  if (!existingMeasurements || layoutDrift) return await fallback("layout-drift");

  const taskId = newRenderTaskId(document, { ...options, output: pdfPath, deckSlide: slideNumber });
  const singlePdfPath = assertWithinWorkspace(root, resolve(root, ".editorial/tmp", taskId, `${document.id}-slide-${slideNumber}-hot.pdf`), "hot-patch output");
  // Target-slide render: measurement and compilation overlap. It goes straight to the pass pipeline
  // because this function already holds the output queue the public entry point would wait for.
  const rendered = await renderPassAsync(document, {
    ...options,
    root,
    output: singlePdfPath,
    deckSlide: slideNumber,
  }, true);
  const targetMeasurement = rendered.deckMeasurements?.find((item) => item.slide === slideNumber)
    ?? rendered.deckMeasurements?.[0];
  if (targetMeasurement && (targetMeasurement.overflowPt > 0.01 || targetMeasurement.titleOverflowPt > 0.01)) {
    return await fallback("target-overflow");
  }
  const replacement = await PDFDocument.load(readFileSync(singlePdfPath), FAST_PDF_LOAD);
  if (replacement.getPageCount() !== 1) throw new Error(`Slide ${slideNumber} did not compile to exactly one page`);

  const reassembleStarted = performance.now();
  // Keep the original page tree and its shared resource objects in place. Copying
  // every original page into a fresh document duplicates fonts for each page.
  original.setTitle(document.title);
  original.setCreator("Editorial Engine");
  original.setProducer("Editorial Engine");
  original.setCreationDate(new Date(0));
  original.setModificationDate(new Date(0));
  const [page] = await original.copyPages(replacement, [0]);
  original.removePage(slideNumber - 1);
  original.insertPage(slideNumber - 1, page);
  const mergedBytes = await original.save(FAST_PDF_SAVE);
  const stagedPdf = resolve(dirname(singlePdfPath), "merged.pdf");
  writeFileSync(stagedPdf, mergedBytes);
  const reassembleDurationMs = Math.round(performance.now() - reassembleStarted);

  const astPath = `${pdfPath}.ast.json`;
  const stagedAst = `${stagedPdf}.ast.json`;
  writeFileSync(stagedAst, JSON.stringify(document, null, 2), "utf8");
  if (!targetMeasurement) throw new Error(`Slide ${slideNumber} has no physical measurement`);
  const replacementReport: DeckMeasurementReport = {
    ...existingMeasurements,
    measurementDurationMs: rendered.measurementDurationMs,
    slides: [targetMeasurement],
  };
  const mergedMeasurements = mergeDeckMeasurementReports(existingMeasurements, replacementReport);
  const stagedMeasurement = writeDeckMeasurements(singlePdfPath, mergedMeasurements);
  const previewId = outputPreviewHash(pdfPath);
  const pagePreviewPath = resolve(dirname(pdfPath), `${document.id}-${previewId}-page-${slideNumber}.png`);
  const stagedPreview = rendered.previewPaths[0];
  // A no-preview replacement removes only the superseded page's old PNG.
  publishOutputChanges(root, resolve(dirname(singlePdfPath), "previous"), [
    { target: pagePreviewPath, staged: stagedPreview },
    { target: astPath, staged: stagedAst },
    { target: measurementPath, staged: stagedMeasurement },
    { target: pdfPath, staged: stagedPdf },
  ]);

  return {
    ...rendered,
    documentId: document.id,
    renderedDocument: document,
    pdfPath,
    astPath,
    previewPaths: stagedPreview ? [pagePreviewPath] : [],
    pageCount,
    bytes: mergedBytes.byteLength,
    deckMeasurements: mergedMeasurements.slides,
    measurementPath,
    hotPatch: { applied: true },
    reassembleDurationMs,
    durationMs: Math.round(performance.now() - started),
    pageScope: "slide",
    slideIndex: slideNumber,
  };
  });
}

export function renderMarkdown(markdown: string, parseOptions: MarkdownParseOptions = {}, renderOptions: RenderOptions = {}): RenderResult {
  const document = parseMarkdown(markdown, parseOptions);
  return renderDocument(document, renderOptions);
}

/** Async twin of `renderMarkdown`; see `renderDocumentAsync`. */
export async function renderMarkdownAsync(
  markdown: string,
  parseOptions: MarkdownParseOptions = {},
  renderOptions: RenderOptions = {},
): Promise<RenderResult> {
  const document = parseMarkdown(markdown, parseOptions);
  return await renderDocumentAsync(document, renderOptions);
}

export function projectRootFromModule(): string {
  return findProjectRoot(fileURLToPath(new URL("../../..", import.meta.url)));
}
