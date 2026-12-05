import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  rmdirSync,
  symlinkSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { findProjectRoot, renderMarkdown } from "../src/index.ts";
import { sweepTaskDirectories, TASK_DIRECTORY_MAX_AGE_MS } from "../src/render.ts";

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
/** Not a task id: every task id is exactly twenty hex digits. */
const NEW_TASK_ID = () => randomBytes(10).toString("hex");

function temporaryRoot(prefix: string): string {
  return realpathSync(mkdtempSync(join(tmpdir(), prefix)));
}

/** A directory that holds one file and was last changed `ageMs` before `now`. */
function agedDirectory(parent: string, name: string, ageMs: number, now: number, file = "doc-abc.typ"): string {
  const directory = resolve(parent, name);
  mkdirSync(directory, { recursive: true });
  if (file) writeFileSync(join(directory, file), "#probe", "utf8");
  const at = new Date(now - ageMs);
  utimesSync(directory, at, at);
  return directory;
}

test("a sweep removes only the expired task directories", () => {
  const root = temporaryRoot("editorial-task-sweep-");
  const now = Date.now();
  const temp = resolve(root, ".editorial/tmp");
  const assets = resolve(root, ".editorial/assets");
  try {
    const expired = [
      agedDirectory(temp, "a".repeat(20), TASK_DIRECTORY_MAX_AGE_MS + HOUR, now),
      agedDirectory(assets, "0123456789abcdef0123", TASK_DIRECTORY_MAX_AGE_MS + HOUR, now, "doc-abc-diagram.svg"),
      agedDirectory(temp, "ffffffffffffffffffff", 7 * DAY, now),
    ];
    const kept = [
      // The task directory of a render in progress, and one whose failure is still being read.
      agedDirectory(temp, "b".repeat(20), 0, now),
      agedDirectory(temp, "c".repeat(20), TASK_DIRECTORY_MAX_AGE_MS - HOUR, now),
    ];
    // Whatever their age, these are not task directories.
    for (const [parent, name] of [
      [".editorial/tmp", "a".repeat(19)],
      [".editorial/tmp", "outside-link-1-2"],
      [".editorial/assets", "notes"],
    ] as const) {
      kept.push(agedDirectory(resolve(root, parent), name, 10 * DAY, now));
    }
    const loose = join(temp, "doc-017622c00d5c.typ");
    writeFileSync(loose, "", "utf8");
    utimesSync(loose, new Date(now - 10 * DAY), new Date(now - 10 * DAY));

    assert.equal(sweepTaskDirectories(root, now), 3);
    for (const directory of expired) assert.equal(existsSync(directory), false, `${directory} should be removed`);
    for (const directory of kept) assert.equal(existsSync(directory), true, `${directory} should stay`);
    assert.equal(existsSync(loose), true, "a loose file is never a sweep candidate");
    assert.deepEqual(readdirSync(assets).sort(), ["notes"], "the expired generated asset goes, the other entry stays");
    assert.equal(sweepTaskDirectories(root, now), 0, "nothing is left to remove");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a workspace without task directories reports nothing to remove", () => {
  const root = temporaryRoot("editorial-task-sweep-empty-");
  try {
    assert.equal(sweepTaskDirectories(root), 0);
    mkdirSync(resolve(root, ".editorial/assets"), { recursive: true });
    assert.equal(sweepTaskDirectories(root), 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a sweep never follows a link named like a task id", (t) => {
  const root = temporaryRoot("editorial-task-sweep-link-");
  const outside = mkdtempSync(join(tmpdir(), "editorial-task-sweep-outside-"));
  writeFileSync(join(outside, "keep.txt"), "keep", "utf8");
  const link = resolve(root, ".editorial/tmp", "d".repeat(20));
  mkdirSync(dirname(link), { recursive: true });
  try {
    try {
      // A junction needs no elevation on Windows; a directory symlink stands in elsewhere.
      symlinkSync(outside, link, process.platform === "win32" ? "junction" : "dir");
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "EPERM" && code !== "EACCES" && code !== "ENOTSUP" && code !== "UNKNOWN") throw error;
      t.skip(`cannot create a link on this platform (${code}); link test skipped`);
      return;
    }
    // The target looks long expired. It still lives outside the workspace, so it is not a candidate.
    const old = new Date(Date.now() - 10 * DAY);
    utimesSync(outside, old, old);

    assert.equal(sweepTaskDirectories(root), 0);
    assert.equal(lstatSync(link).isSymbolicLink(), true, "the link itself is left in place");
    assert.equal(existsSync(join(outside, "keep.txt")), true, "nothing behind the link is removed");
  } finally {
    // Remove the link itself only; rmdir(2) refuses a symlink with ENOTDIR on POSIX.
    if (lstatSync(link, { throwIfNoEntry: false })?.isSymbolicLink()) {
      try {
        rmdirSync(link);
      } catch {
        unlinkSync(link);
      }
    }
    assert.equal(existsSync(join(outside, "keep.txt")), true, "cleanup must not touch the link target either");
    rmSync(outside, { recursive: true, force: true });
    rmSync(root, { recursive: true, force: true });
  }
});

test("a render of the workspace sweeps its expired task directories", () => {
  const root = findProjectRoot();
  const now = Date.now();
  const temp = resolve(root, ".editorial/tmp");
  const expired = agedDirectory(temp, NEW_TASK_ID(), TASK_DIRECTORY_MAX_AGE_MS + HOUR, now);
  const fresh = agedDirectory(temp, NEW_TASK_ID(), 0, now);
  try {
    const result = renderMarkdown("## 任务目录清扫", { mode: "a4" }, {
      root, output: resolve(root, ".editorial/test-output/task-sweep.pdf"), preview: false,
    });
    assert.equal(existsSync(expired), false, "the expired task directory is removed by the next render");
    assert.equal(existsSync(fresh), true, "a task directory of today is kept");
    assert.ok(existsSync(result.typstPath), "the source of the render just made stays readable");
    assert.ok(result.typstPath.startsWith(temp), "the source of the render just made lives under .editorial/tmp");
  } finally {
    rmSync(fresh, { recursive: true, force: true });
    rmSync(expired, { recursive: true, force: true });
  }
});
