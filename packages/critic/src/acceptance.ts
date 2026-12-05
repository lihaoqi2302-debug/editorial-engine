import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import {
  DECK_MIN_WHITESPACE_RATIO,
  parseMarkdown,
  projectRootFromModule,
  renderDocumentAsync,
  type DeckMeasurementReport,
} from "@editorial/layout-engine";
import { criticDocument, type CriticCheck, type CriticReport } from "./critic.ts";

export interface QualityCorpusCase {
  id: string;
  mode: "deck" | "a4";
  assetRoot?: string;
  path: string;
  expectedDirectPass?: boolean;
  expectedDiagnostic?: { idPrefix: string; page: number };
}

export interface QualityCorpusManifest {
  cases: QualityCorpusCase[];
}

export interface QualityCaseResult {
  id: string;
  mode: "deck" | "a4";
  path: string;
  expectedDirectPass: boolean;
  directPass: boolean;
  expectationMet: boolean;
  failureReasons: string[];
  errors: CriticCheck[];
  warnings: CriticCheck[];
  metrics: {
    score: number;
    status: CriticReport["status"];
    pageCount?: number;
    pdfBytes?: number;
    durationMs?: number;
    measurementDurationMs?: number;
    reportLayoutDurationMs?: number;
    characters?: number;
    nodes?: number;
    slides?: number;
    maxSlideCharacters?: number;
    slideLayouts?: string[];
    images?: number;
    a4Layout?: CriticReport["metrics"]["a4Layout"];
    physicalMeasurementStatus?: CriticReport["metrics"]["physicalMeasurement"]["status"];
    /** Automatic deck reflow observability, taken from the render result. */
    reflowPasses?: number;
    reflowChanged?: boolean;
    reflowUnresolved?: number[];
  };
}

export interface QualityCorpusReport {
  total: number;
  pass: number;
  rate: number;
  errors: number;
  warnings: number;
  expectationMismatches: number;
  outputDir: string;
  cases: QualityCaseResult[];
}

export interface QualityRunOptions {
  /** Optional id or path glob used to select cases in an existing manifest. */
  input?: string;
}

function globRegExp(glob: string): RegExp {
  const normalized = glob.replaceAll("\\", "/");
  let source = "^";
  for (let index = 0; index < normalized.length; index += 1) {
    const character = normalized[index];
    if (character === "*" && normalized[index + 1] === "*") {
      source += ".*";
      index += 1;
    } else if (character === "*") {
      source += "[^/]*";
    } else if (character === "?") {
      source += "[^/]";
    } else {
      source += "\\^$+.()|{}[]".includes(character) ? `\\${character}` : character;
    }
  }
  return new RegExp(`${source}$`);
}

function inputMatches(input: string | undefined, id: string, path: string): boolean {
  if (!input) return true;
  const normalized = input.replaceAll("\\", "/");
  const candidate = path.replaceAll("\\", "/");
  const regex = globRegExp(normalized);
  return regex.test(id) || regex.test(candidate) || regex.test(basename(candidate));
}

function checkError(id: string, message: string): CriticCheck {
  return { id, status: "error", message };
}

function directPass(report: CriticReport, mode: QualityCorpusCase["mode"]): boolean {
  const verified = mode === "deck"
    ? report.metrics.physicalMeasurement.status === "complete"
    : report.metrics.a4Layout?.status === "complete" || report.metrics.a4Layout?.status === "not-needed";
  return report.errors.length === 0 && (report.metrics.pageCount ?? 0) > 0 && verified;
}

/**
 * Guard rail for automatic deck reflow: the page count reported by the critic (read
 * from the written PDF), the physical measurement count and the page count reported
 * by the render result must agree.
 */
function assertPageConsistency(
  report: CriticReport,
  measuredPages: number | undefined,
  renderedPages: number,
): void {
  const criticPages = report.metrics.pageCount;
  if (criticPages === renderedPages && measuredPages === renderedPages) return;
  const measured = measuredPages === undefined ? "无测量数据" : `${measuredPages}`;
  const critic = criticPages === undefined ? "无 PDF 页数" : `${criticPages}`;
  report.errors.push(checkError(
    "acceptance-page-mismatch",
    `页数不一致：critic ${critic} 页 / 测量 ${measured} 页 / 渲染 ${renderedPages} 页`,
  ));
  report.status = "fail";
}

export async function runQualityCorpus(
  manifestPath: string,
  outputDir: string,
  options: QualityRunOptions = {},
): Promise<QualityCorpusReport> {
  const root = projectRootFromModule();
  const resolvedManifest = resolve(manifestPath);
  const corpusDir = dirname(resolvedManifest);
  const resolvedOutput = resolve(outputDir);
  const manifest = JSON.parse(readFileSync(resolvedManifest, "utf8")) as QualityCorpusManifest;
  if (!Array.isArray(manifest.cases)) throw new Error("Quality corpus manifest must contain a cases array");
  const selected = manifest.cases.filter((item) => inputMatches(options.input, item.id, item.path));
  if (!selected.length) throw new Error("No quality corpus cases matched the manifest or --input filter");
  mkdirSync(resolvedOutput, { recursive: true });

  // Cases are rendered one after another (not in parallel) so a corpus run stays deterministic
  // and a slow case cannot starve the others.
  const cases: QualityCaseResult[] = [];
  for (const item of selected) {
    const sourcePath = resolve(corpusDir, item.path);
    const pdfPath = resolve(resolvedOutput, `${item.id}.pdf`);
    const assetRoot = item.assetRoot === undefined ? resolve(root, "examples") : resolve(corpusDir, item.assetRoot);
    let errors: CriticCheck[] = [];
    let warnings: CriticCheck[] = [];
    let report: CriticReport | undefined;
    let durationMs: number | undefined;
    let measurementDurationMs: number | undefined;
    let reportLayoutDurationMs: number | undefined;
    let reflowPasses: number | undefined;
    let reflowChanged: boolean | undefined;
    let reflowUnresolved: number[] | undefined;
    try {
      const document = parseMarkdown(readFileSync(sourcePath, "utf8"), {
        id: item.id,
        mode: item.mode,
      });
      const rendered = await renderDocumentAsync(document, {
        root,
        assetRoot,
        output: pdfPath,
        preview: false,
      });
      durationMs = rendered.durationMs;
      measurementDurationMs = rendered.measurementDurationMs;
      reportLayoutDurationMs = rendered.reportLayoutDurationMs;
      reflowPasses = rendered.reflow?.passes;
      reflowChanged = rendered.reflow?.changed;
      reflowUnresolved = rendered.reflow?.unresolved;
      // Rendering already produced a validated measurement file. Do not require
      // an extra PDF argument merely to make criticDocument read that file.
      // Judge the post-reflow document: the PDF, the measurements and the written
      // `<pdf>.ast.json` all come from `rendered.renderedDocument`, not from the
      // pre-reflow parse result.
      const finalDocument = rendered.renderedDocument;
      if (finalDocument.mode === "deck" && !rendered.measurementPath) {
        throw new Error("Deck render did not provide physical measurements");
      }
      const measurements: DeckMeasurementReport | undefined = rendered.deckMeasurements
        ? {
            version: 1,
            source: "typst-context-measure",
            protocol: "eval",
            unit: "pt",
            minWhitespaceRatio: DECK_MIN_WHITESPACE_RATIO,
            measurementDurationMs: rendered.measurementDurationMs,
            slides: rendered.deckMeasurements,
          }
        : undefined;
      report = criticDocument(finalDocument, {
        root,
        assetRoot,
        pdfPath,
        deckMeasurements: measurements,
      });
      if (finalDocument.mode === "deck") {
        assertPageConsistency(report, measurements?.slides.length, rendered.pageCount);
      }
      errors = report.errors;
      warnings = report.warnings;
    } catch (error) {
      errors = [...errors, checkError("acceptance-pipeline", (error as Error).message)];
    }
    const passed = report ? directPass(report, item.mode) : false;
    const expected = item.expectedDirectPass ?? true;
    const diagnostic = item.expectedDiagnostic;
    const diagnosticMatched = !diagnostic || errors.some((issue) =>
      issue.id.startsWith(diagnostic.idPrefix) && issue.page === diagnostic.page);
    const failureReasons = errors.map((issue) => `${issue.id}: ${issue.message}`);
    if (diagnostic && !diagnosticMatched) {
      failureReasons.push(`Missing expected ${diagnostic.idPrefix} diagnostic on page ${diagnostic.page}`);
    }
    cases.push({
      id: item.id,
      mode: item.mode,
      path: item.path,
      expectedDirectPass: expected,
      directPass: passed,
      expectationMet: passed === expected && diagnosticMatched,
      failureReasons,
      errors,
      warnings,
      metrics: {
        score: report?.score ?? 0,
        status: report?.status ?? "fail",
        pageCount: report?.metrics.pageCount,
        pdfBytes: report?.metrics.pdfBytes,
        durationMs,
        measurementDurationMs,
        characters: report?.metrics.characters,
        nodes: report?.metrics.nodes,
        slides: report?.metrics.slides,
        maxSlideCharacters: report?.metrics.maxSlideCharacters,
        slideLayouts: report?.metrics.slideLayouts,
        images: report?.metrics.images,
        physicalMeasurementStatus: report?.metrics.physicalMeasurement.status,
        ...(item.mode === "a4" ? { a4Layout: report?.metrics.a4Layout, reportLayoutDurationMs } : {}),
        reflowPasses,
        reflowChanged,
        reflowUnresolved,
      },
    });
  }
  const pass = cases.filter((item) => item.directPass).length;
  const summary: QualityCorpusReport = {
    total: cases.length,
    pass,
    rate: cases.length ? pass / cases.length : 0,
    errors: cases.reduce((total, item) => total + item.errors.length, 0),
    warnings: cases.reduce((total, item) => total + item.warnings.length, 0),
    expectationMismatches: cases.filter((item) => !item.expectationMet).length,
    outputDir: relative(root, resolvedOutput).replaceAll("\\", "/"),
    cases,
  };
  const reportPath = resolve(resolvedOutput, "quality-report.json");
  writeFileSync(reportPath, JSON.stringify(summary, null, 2), "utf8");
  return summary;
}

function findDefaultManifest(): string {
  return resolve(projectRootFromModule(), "benchmarks/quality-corpus/manifest.json");
}

async function cli(): Promise<void> {
  const { values } = parseArgs({
    options: {
      manifest: { type: "string" },
      input: { type: "string" },
      output: { type: "string" },
    },
  });
  const manifestPath = resolve(values.manifest ?? findDefaultManifest());
  const outputDir = resolve(values.output ?? resolve(dirname(manifestPath), ".output"));
  const report = await runQualityCorpus(manifestPath, outputDir, { input: values.input });
  console.log(JSON.stringify(report, null, 2));
  console.log(`Quality corpus: ${report.pass}/${report.total} direct pass (${(report.rate * 100).toFixed(1)}%)`);
  console.log(`JSON: ${resolve(outputDir, "quality-report.json")}`);
  if (report.expectationMismatches) {
    console.error(`${report.expectationMismatches} result(s) differ from the manifest expectations.`);
    process.exitCode = 1;
  }
}

const entryPath = process.argv[1] ? resolve(process.argv[1]) : "";
if (entryPath && fileURLToPath(import.meta.url) === entryPath) await cli();
