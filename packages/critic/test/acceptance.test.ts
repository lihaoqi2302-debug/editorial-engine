import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { projectRootFromModule, splitDeckSlides } from "@editorial/layout-engine";
import { runQualityCorpus } from "../src/acceptance.ts";

// Rendered artifacts must stay inside the workspace (real-path boundary check in the
// layout engine), so temp render output is created under `.editorial/test-output`.
function workspaceTempDir(prefix: string): string {
  const parent = resolve(projectRootFromModule(), ".editorial/test-output");
  mkdirSync(parent, { recursive: true });
  return mkdtempSync(join(parent, prefix));
}

// One tiny render checks the report contract without repeating the 24-case corpus.
test("quality acceptance returns aggregate and per-case statistics", async () => {
  const directory = mkdtempSync(join(tmpdir(), "editorial-quality-test-"));
  const output = workspaceTempDir("quality-stats-");
  try {
    const corpus = join(directory, "corpus");
    mkdirSync(corpus);
    writeFileSync(join(corpus, "tiny.md"), "---\ntitle: Tiny\nmode: deck\n---\n\n## Small\n\nLocal text.\n");
    const manifestPath = join(corpus, "manifest.json");
    writeFileSync(manifestPath, JSON.stringify({
      cases: [{ id: "tiny", mode: "deck", path: "tiny.md", expectedDirectPass: true }],
    }));
    const report = await runQualityCorpus(manifestPath, output);
    assert.deepEqual(Object.keys(report).sort(), [
      "cases", "errors", "expectationMismatches", "outputDir", "pass", "rate", "total", "warnings",
    ]);
    assert.equal(report.total, 1);
    assert.equal(report.pass, 1);
    assert.equal(report.rate, 1);
    assert.equal(report.errors, 0);
    assert.equal(report.expectationMismatches, 0);
    assert.equal(report.cases.length, 1);
    assert.equal(report.cases[0].id, "tiny");
    assert.equal(report.cases[0].directPass, true);
    assert.equal(report.cases[0].expectationMet, true);
    assert.equal(report.cases[0].metrics.pageCount, 1);
    assert.equal(report.cases[0].metrics.physicalMeasurementStatus, "complete");
    assert.ok(Array.isArray(report.cases[0].errors));
    assert.ok(Array.isArray(report.cases[0].warnings));
    assert.ok(Array.isArray(report.cases[0].failureReasons));
    assert.equal(JSON.parse(readFileSync(join(output, "quality-report.json"), "utf8")).total, 1);
  } finally {
    rmSync(directory, { recursive: true, force: true });
    rmSync(output, { recursive: true, force: true });
  }
});

// The acceptance critic must judge the post-reflow document: critic page count,
// measured slide count and the logical slide count of the written AST must agree.
test("auto-split corpus case is criticised against the final reflowed document", async () => {
  const output = workspaceTempDir("quality-split-");
  try {
    const manifestPath = resolve(projectRootFromModule(), "benchmarks/quality-corpus/manifest.json");
    const report = await runQualityCorpus(manifestPath, output, { input: "25-auto-split*" });
    assert.equal(report.total, 1);
    const caseResult = report.cases[0];
    assert.equal(caseResult.id, "25-auto-split");
    assert.deepEqual(caseResult.errors, []);
    assert.equal(caseResult.directPass, true);
    const pageCount = caseResult.metrics.pageCount;
    assert.ok((pageCount ?? 0) > 1, `expected auto-split to produce more than one page, got ${pageCount}`);
    assert.ok((caseResult.metrics.reflowPasses ?? 0) > 0, "expected at least one reflow pass");

    const measurements = JSON.parse(
      readFileSync(join(output, `${caseResult.id}.pdf.measurements.json`), "utf8"),
    ) as { slides: unknown[] };
    assert.ok(measurements.slides.length > 1);
    assert.equal(pageCount, measurements.slides.length);

    const document = JSON.parse(readFileSync(join(output, `${caseResult.id}.pdf.ast.json`), "utf8"));
    assert.equal(splitDeckSlides(document).length, pageCount);
  } finally {
    rmSync(output, { recursive: true, force: true });
  }
});
