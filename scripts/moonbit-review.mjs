import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join, relative } from "node:path";

const renderCli = "packages/layout-engine/src/cli.ts";
const criticCli = "packages/critic/src/cli.ts";
const revisionCli = "packages/hot-patch/src/cli.ts";
const base = "dist/moonbit-review";
mkdirSync(base, { recursive: true });
const output = mkdtempSync(join(base, "run-"));

function run(command, args, expectedStatus = 0) {
  const result = spawnSync(command, args, { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
  if (result.error) throw result.error;
  assert.equal(result.status, expectedStatus, result.stderr || result.stdout);
  return result;
}

function cli(file, args, expectedStatus = 0) {
  return run(process.execPath, ["--experimental-strip-types", file, ...args], expectedStatus);
}

function save(name, value) {
  writeFileSync(join(output, name), JSON.stringify(value, null, 2) + "\n");
}

function render(name, input, assetRoot, expectedStatus = 0) {
  const pdf = join(output, name + ".pdf");
  const rendered = JSON.parse(cli(renderCli, ["--input", input, "--output", pdf, "--asset-root", assetRoot]).stdout);
  const critic = JSON.parse(cli(criticCli, [
    "--ast", rendered.astPath, "--pdf", pdf, "--asset-root", assetRoot,
    "--output", join(output, name + ".critic.json"),
  ], expectedStatus).stdout);
  return {
    pdf: basename(pdf), pages: rendered.pageCount, status: critic.status, score: critic.score,
    errors: critic.errors,
    ...(rendered.templatePlan && { templateRoles: rendered.templatePlan.entries.map(({ role }) => role) }),
    ...(rendered.reflow?.changes.length > 0 && { reflow: rendered.reflow.changes }),
  };
}

const report = render("report", "examples/report.md", "examples");
const book = render("knowledge-book", "examples/knowledge-book.md", "examples");
assert.ok(book.templateRoles.includes("chapter-lead"));
assert.ok(book.templateRoles.includes("paired-outcomes"));

const deck = render("deck", "examples/deck.md", "examples");
const reflow = render("deck-reflow", "benchmarks/quality-corpus/25-auto-split.md", "benchmarks/quality-corpus");
assert.ok(reflow.reflow.length > 0, "physical overflow must trigger reflow in the review sample");

const a4Fixture = "benchmarks/a4-quality-corpus";
const blocked = render("blocked-image", join(a4Fixture, "low-resolution-image.md"), a4Fixture, 1);
assert.ok(blocked.errors.some(({ id, page }) => id.startsWith("image-") && page === 2));

const project = "moonbit-review-" + randomUUID();
const revision = (command, ...args) => JSON.parse(cli(revisionCli, [command, "--id", project, ...args]).stdout);
const source = join(output, "manuscript.md");
const patch = join(output, "edit.json");
const original = "# 交接记录\n\n本次完成了原稿校对。\n";
const replacement = "本次完成了排版、质检和校样复核。";
writeFileSync(source, original);
save("edit.json", [
  { op: "test", path: "/runs/0/text", value: "本次完成了原稿校对。" },
  { op: "replace", path: "/runs/0/text", value: replacement },
]);
const imported = revision("import", "--input", source, "--template", "knowledge-book");
const node = imported.nodes.find(({ type }) => type === "paragraph");
assert.ok(node);
const edited = revision("patch", "--base", imported.revision, "--node", node.id, "--patch", patch);
assert.equal(edited.nodes.find(({ id }) => id === node.id).text, replacement);
const published = revision("publish", "--revision", edited.revision);
assert.equal(published.published, edited.revision);
assert.equal(readFileSync(published.sourcePath, "utf8"), original);
copyFileSync(published.pdfPath, join(output, "published.pdf"));
save("published.critic.json", published.critic);

const corePath = "moonbit/_build/js/release/build/api/api.js";
const proof = {
  commit: run("git", ["rev-parse", "HEAD"]).stdout.trim(),
  workingTreeDirty: Boolean(run("git", ["status", "--porcelain"]).stdout.trim()),
  coreSha256: createHash("sha256").update(readFileSync(corePath)).digest("hex"),
  platform: process.platform,
  moon: run("moon", ["version"]).stdout.trim(),
  typst: run("typst", ["--version"]).stdout.trim(),
  report, book, deck, reflow, blocked,
  revision: {
    base: imported.revision, published: published.published, sourcePreserved: true,
    patchedText: replacement, pdf: "published.pdf",
  },
};
save("review.json", proof);
console.log(relative(process.cwd(), join(output, "review.json")));
