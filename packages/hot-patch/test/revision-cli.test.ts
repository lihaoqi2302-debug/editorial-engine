import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { test } from "node:test";
import { findProjectRoot } from "@editorial/layout-engine";
import { createHash, randomUUID } from "node:crypto";

test("the public revision CLI imports a manuscript, edits its draft, and publishes an inspected revision", (t) => {
  const root = findProjectRoot();
  const scratch = mkdtempSync(resolve(tmpdir(), "editorial-cli-"));
  const id = `cli-${randomUUID()}`;
  const folder = resolve(root, ".editorial/projects", `${id.slice(0, 24)}-${createHash("sha256").update(id).digest("hex").slice(0, 16)}`);
  t.after(() => {
    rmSync(folder, { recursive: true, force: true });
    rmSync(scratch, { recursive: true, force: true });
  });
  const input = resolve(scratch, "manuscript.md");
  const patch = resolve(scratch, "change.json");
  writeFileSync(input, "## 校对\n\n原数 25。", "utf8");
  writeFileSync(patch, "\uFEFF" + JSON.stringify([{ op: "replace", path: "/runs/0/text", value: "改为 30。" }]));
  const run = (...args: string[]) => {
    const result = spawnSync(process.execPath, ["--experimental-strip-types", "packages/hot-patch/src/cli.ts", ...args], { cwd: root, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout;
  };
  assert.match(run("--help"), /publish/);
  const original = JSON.parse(run("import", "--id", id, "--input", input, "--template", "knowledge-book"));
  assert.equal(original.template, "knowledge-book");
  assert.equal(original.pageCount, 1);
  assert.ok(existsSync(original.pdfPath));
  const node = original.nodes.find((candidate: { text: string }) => candidate.text === "原数 25。");
  const edit = JSON.parse(run("patch", "--id", id, "--base", original.revision, "--node", node.id, "--patch", patch));
  assert.equal(edit.templatePlan?.template, "knowledge-book");
  run("review","--id",id,"--revision",edit.revision,"--reviewer","test reader","--pages","1");
  const result = JSON.parse(run("publish", "--id", id, "--revision", edit.revision));
  assert.equal(result.published, edit.revision);
  assert.equal(readFileSync(result.sourcePath, "utf8"), "## 校对\n\n原数 25。");
  assert.ok(JSON.parse(run("status", "--id", id)).releases.length > 0);
});

test("the revision CLI imports a relative manuscript from outside the installed checkout and signs only after all pages are reviewed", (t) => {
  const root = findProjectRoot();
  const scratch = mkdtempSync(resolve(tmpdir(), "editorial-external-"));
  const cwd = resolve(scratch, "出稿 审核");
  mkdirSync(cwd);
  const id = "cli-" + randomUUID();
  const project = resolve(root, ".editorial/projects", id.slice(0, 24) + "-" + createHash("sha256").update(id).digest("hex").slice(0, 16));
  t.after(() => {
    rmSync(project, { recursive: true, force: true });
    rmSync(scratch, { recursive: true, force: true });
  });
  const input = "验收 稿.md";
  const source = [
    "---", "title: 新装验收", "template: knowledge-book", "---", "",
    "<!-- editorial-role: chapter -->", "## 第一章", "", "第一章的测试段落。", "",
    "<!-- editorial-role: chapter -->", "## 第二章", "", "第二章的测试段落。", "",
  ].join("\n");
  writeFileSync(resolve(cwd, input), source, "utf8");

  const run = (...args: string[]) => spawnSync(
    process.execPath,
    ["--experimental-strip-types", resolve(root, "packages/hot-patch/src/cli.ts"), ...args, "--id", id],
    { cwd, encoding: "utf8" },
  );
  const imported = run("import", "--input", input);
  assert.equal(imported.status, 0, imported.stderr);
  const draft = JSON.parse(imported.stdout);
  assert.equal(draft.template, "knowledge-book");
  assert.equal(draft.pageCount, 2);
  assert.deepEqual(draft.visualConfirmation.pending, [1, 2]);
  assert.equal(draft.proofPath, resolve(project, draft.revision, "proof.html"));
  assert.ok(existsSync(draft.proofPath));
  assert.equal(readFileSync(draft.sourcePath, "utf8"), source);
  assert.equal(existsSync(resolve(cwd, ".editorial")), false);

  const rejectPublish = (...expected: number[]) => {
    const rejected = run("publish", "--revision", draft.revision);
    assert.equal(rejected.status, 1, rejected.stderr);
    assert.equal(rejected.stdout, "");
    assert.equal(rejected.stderr.trim(), "Visual review required for pages: " + expected.join(", "));
  };
  rejectPublish(1, 2);
  const review = (page: string) => {
    const receipt = run("review", "--revision", draft.revision, "--reviewer", "QA fixture, not a real approval", "--pages", page);
    assert.equal(receipt.status, 0, receipt.stderr);
    return JSON.parse(receipt.stdout);
  };
  assert.deepEqual(review("1").visualConfirmation.pending, [2]);
  rejectPublish(2);
  const inspected = review("2");
  assert.deepEqual(inspected.visualConfirmation.pending, []);
  assert.notEqual(inspected.proofPath, draft.proofPath);
  const signed = run("publish", "--revision", draft.revision);
  assert.equal(signed.status, 0, signed.stderr);
  const release = JSON.parse(signed.stdout);
  assert.equal(release.published, draft.revision);
  assert.match(readFileSync(release.pdfPath).subarray(0, 8).toString("ascii"), /^%PDF-/);
});
