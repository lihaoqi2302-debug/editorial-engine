import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
