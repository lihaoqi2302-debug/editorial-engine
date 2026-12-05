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

test("A4 acceptance checks rendered pages, repeated table heads and raster DPI with locations", async (t) => {
  const corpus = workspaceTempDir("quality-a4-");
  t.after(() => rmSync(corpus, { recursive: true, force: true }));
  const rows = Array.from({ length: 68 }, (_, index) => `| ${index + 1} | Local data |`).join("\n");
  writeFileSync(join(corpus, "long-table.md"), `# Report\n\n| No. | Data |\n| --- | --- |\n${rows}\n`);
  writeFileSync(join(corpus, "pixel.png"), Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64",
  ));
  writeFileSync(join(corpus, "low-dpi.md"), "# Report\n\n[![Small](pixel.png)](https://example.com/figure)");
  const manifest = join(corpus, "manifest.json");
  writeFileSync(manifest, JSON.stringify({ cases: [
    { id: "long-table", path: "long-table.md", mode: "a4" },
    { id: "low-dpi", path: "low-dpi.md", mode: "a4", assetRoot: ".", expectedDirectPass: false,
      expectedDiagnostic: { idPrefix: "image-", page: 2 } },
  ] }));
  const report = await runQualityCorpus(manifest, join(corpus, "out"));
  assert.equal(report.expectationMismatches, 0);
  const [table, image] = report.cases;
  assert.equal(table.directPass, true);
  assert.ok((table.metrics.a4Layout?.tables[0]?.pages.length ?? 0) > 1, "the test table must actually paginate");
  assert.deepEqual(table.metrics.a4Layout?.tables[0].headerPages, table.metrics.a4Layout?.tables[0].pages);
  assert.equal(image.directPass, false);
  assert.ok(image.errors.some((issue) => issue.id.startsWith("image-") && issue.message.includes("200")
    && issue.page === 2 && issue.nodeId?.startsWith("paragraph-")));
  rmSync(join(corpus, "pixel.png"));
  const missingAsset = await runQualityCorpus(manifest, join(corpus, "out"), { input: "low-dpi" });
  assert.equal(missingAsset.expectationMismatches, 1, "a missing fixture must not pass the expected DPI-failure case");
});
