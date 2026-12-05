import assert from "node:assert/strict";
import { spawn, type SpawnOptions } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { test, type TestContext } from "node:test";
import { findProjectRoot, parseMarkdown, renderDocument, renderDocumentAsync, replaceDeckSlide } from "../src/index.ts";

const root = findProjectRoot();
const scratch = resolve(root, ".editorial/test-output");

function workspace(t: TestContext): string {
  mkdirSync(scratch, { recursive: true });
  const directory = mkdtempSync(resolve(scratch, "publication-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

function snapshot(directory: string) {
  return readdirSync(directory, { withFileTypes: true })
    .filter((file) => file.isFile() && /\.(?:pdf|json|png)$/.test(file.name))
    .map(({ name }) => [name, createHash("sha256").update(readFileSync(resolve(directory, name))).digest("hex")] as const);
}

const failPreview = ((command: string, args: readonly string[], options: SpawnOptions) =>
  spawn(command, args.includes("png") ? ["not-a-command"] : args, options)) as typeof spawn;

test("a failed compile preserves the previous PDF, AST and previews", async (t) => {
  const directory = workspace(t);
  const options = { root, assetRoot: directory, output: resolve(directory, "report.pdf") };
  const original = parseMarkdown("# Original\n\nOriginal content.");
  renderDocument(original, options);
  const before = snapshot(directory);
  writeFileSync(resolve(directory, "broken.svg"), '<svg xmlns="http://www.w3.org/2000/svg"><rect>');
  const candidate = parseMarkdown("# New\n\n![Figure](broken.svg)");
  assert.throws(() => renderDocument(candidate, { ...options, preview: false }), /Typst command failed/);
  assert.deepEqual(snapshot(directory), before, "the sync failure must retain the previous revision");
  await assert.rejects(renderDocumentAsync(candidate, options), /Typst command failed/);
  assert.deepEqual(snapshot(directory), before, "the async failure must retain the previous revision");
});

test("a failed Deck preview preserves the previous revision through full render and hot replacement", async (t) => {
  const directory = workspace(t);
  const options = { root, assetRoot: directory, output: resolve(directory, "deck.pdf") };
  const original = parseMarkdown("## One\n\nOriginal content.\n\n## Two\n\nUnchanged.", { mode: "deck", id: "fixed" });
  const candidate = parseMarkdown("## One\n\nChanged content.\n\n## Two\n\nUnchanged.", { mode: "deck", id: "fixed" });
  await renderDocumentAsync(original, options);
  const before = snapshot(directory);
  await assert.rejects(renderDocumentAsync(candidate, { ...options, typstSpawn: failPreview }), /Typst command failed/);
  assert.deepEqual(snapshot(directory), before, "the compile may finish but the old revision must stay published");
  await assert.rejects(replaceDeckSlide(candidate, 1, { ...options, typstSpawn: failPreview }), /Typst command failed/);
  assert.deepEqual(snapshot(directory), before, "the replacement must retain the old revision");
});

test("a blocked replacement preview cannot publish a partly updated deck", async (t) => {
  const directory = workspace(t);
  const options = { root, assetRoot: directory, output: resolve(directory, "deck.pdf") };
  const original = parseMarkdown("## One\n\nOriginal.\n\n## Two\n\nUnchanged.", { mode: "deck", id: "fixed" });
  const candidate = parseMarkdown("## One\n\nModified.\n\n## Two\n\nUnchanged.", { mode: "deck", id: "fixed" });
  const first = await renderDocumentAsync(original, options);
  renameSync(first.previewPaths[0], resolve(directory, "previous-preview.backup"));
  mkdirSync(first.previewPaths[0]);
  const before = snapshot(directory);
  await assert.rejects(replaceDeckSlide(candidate, 1, options));
  assert.deepEqual(snapshot(directory), before);
});

test("a standalone slide uses its own default output and leaves a full deck intact", async (t) => {
  const root = findProjectRoot();
  const id = "publication-standalone-default";
  const document = parseMarkdown("## One\n\nFirst.\n\n## Two\n\nSecond.", { mode: "deck", id });
  const options = { root, preview: false };
  const full = await renderDocumentAsync(document, options);
  const files = [full.pdfPath, full.astPath, full.measurementPath!, resolve(root, "dist", `${id}-slide-2.pdf`),
    resolve(root, "dist", `${id}-slide-2.pdf.ast.json`)];
  t.after(() => files.forEach((file) => rmSync(file, { force: true })));
  const original = readFileSync(full.pdfPath);
  const single = renderDocument(document, { ...options, deckSlide: 2 });
  const asyncSingle = await renderDocumentAsync(document, { ...options, deckSlide: 2 });
  assert.equal(single.pdfPath, resolve(root, "dist", `${id}-slide-2.pdf`));
  assert.equal(asyncSingle.pdfPath, single.pdfPath);
  assert.deepEqual(readFileSync(full.pdfPath), original);
  assert.ok(existsSync(full.measurementPath!));
});

test("a synchronous render cannot overwrite a destination while a hot replacement is in flight", async (t) => {
  const directory = workspace(t);
  const options = { root, assetRoot: directory, output: resolve(directory, "deck.pdf"), preview: false };
  const original = parseMarkdown("## One\n\nFirst.\n\n## Two\n\nSecond.", { mode: "deck", id: "fixed" });
  const patch = parseMarkdown("## One\n\nUpdated.\n\n## Two\n\nSecond.", { mode: "deck", id: "fixed" });
  await renderDocumentAsync(original, options);
  let enteredProbe!: () => void;
  const started = new Promise<void>((resolve) => { enteredProbe = resolve; });
  const signalProbe = ((command: string, args: readonly string[], options: SpawnOptions) => {
    enteredProbe();
    return spawn(command, args, options);
  }) as typeof spawn;
  const replacement = replaceDeckSlide(patch, 1, { ...options, typstSpawn: signalProbe });
  await started;
  try {
    assert.throws(() => renderDocument(original, options), /output.*busy/i);
  } finally {
    await replacement;
  }
});
