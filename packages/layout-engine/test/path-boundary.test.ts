import assert from "node:assert/strict";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  rmdirSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import {
  assertWithinWorkspace,
  findProjectRoot,
  isWithinRealPath,
  parseMarkdown,
  realPathOfNearestExisting,
  renderDocument,
  renderMarkdown,
} from "../src/index.ts";

// 1x1 opaque PNG: small enough to keep the suite fast, valid enough for Typst.
const PNG_BYTES = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);
const SVG_TEXT = '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24"><rect width="24" height="24" fill="#111"/></svg>';

interface JunctionFixture {
  /** Junction living inside the workspace (under .editorial/tmp) that points outside of it. */
  linkPath: string;
  /** Real directory outside the workspace holding the assets that must not be reachable. */
  outsideDir: string;
}

/**
 * Creates a workspace-internal junction pointing at a temp directory outside the workspace.
 * Returns undefined when the platform refuses to create the junction (test is then skipped).
 */
function createJunctionFixture(t: { skip: (message: string) => void }): JunctionFixture | undefined {
  const root = findProjectRoot();
  const outsideDir = mkdtempSync(join(tmpdir(), "editorial-boundary-"));
  writeFileSync(join(outsideDir, "outside.png"), PNG_BYTES);
  writeFileSync(join(outsideDir, "outside.svg"), SVG_TEXT, "utf8");
  const linkPath = resolve(root, ".editorial/tmp", `outside-link-${process.pid}-${Date.now()}`);
  mkdirSync(dirname(linkPath), { recursive: true });
  try {
    // Junction creation does not require elevation on Windows.
    symlinkSync(outsideDir, linkPath, "junction");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? "unknown";
    rmSync(outsideDir, { recursive: true, force: true });
    if (code === "EPERM" || code === "EACCES" || code === "ENOTSUP" || code === "UNKNOWN") {
      t.skip(`cannot create a junction on this platform (${code}); boundary test skipped: ${(error as Error).message}`);
      return undefined;
    }
    throw error;
  }
  assert.equal(existsSync(linkPath), true, "junction should exist inside the workspace");
  return { linkPath, outsideDir };
}

/** Removes the junction link itself (never its contents) and then the external temp directory. */
function removeJunctionFixture(fixture: JunctionFixture): void {
  try {
    // rmdir removes the reparse point only; it never walks into the target directory.
    rmdirSync(fixture.linkPath);
  } catch {
    unlinkSync(fixture.linkPath);
  }
  assert.equal(existsSync(fixture.linkPath), false, "junction link must be removed");
  // The target must survive the link removal: nothing outside was touched.
  assert.equal(existsSync(fixture.outsideDir), true, "external target directory must survive junction removal");
  assert.equal(existsSync(join(fixture.outsideDir, "outside.png")), true, "external asset must survive junction removal");
  rmSync(fixture.outsideDir, { recursive: true, force: true });
  assert.equal(existsSync(fixture.outsideDir), false, "external temp directory must be cleaned up");
}

function markdownSrc(absolute: string): string {
  const root = findProjectRoot();
  return absolute.slice(root.length + 1).replaceAll("\\", "/");
}

function assertSamePath(actual: string, expected: string): void {
  if (process.platform === "win32") {
    assert.equal(actual.toLowerCase(), expected.toLowerCase());
    return;
  }
  assert.equal(actual, expected);
}

test("realPathOfNearestExisting follows junctions and rebuilds missing tails", (t) => {
  const fixture = createJunctionFixture(t);
  if (!fixture) return;
  const root = findProjectRoot();
  try {
    const outsideReal = realpathSync(fixture.outsideDir);
    assertSamePath(realPathOfNearestExisting(fixture.outsideDir), outsideReal);

    // An existing file reached through the junction resolves to its real location outside the workspace.
    const throughLink = realPathOfNearestExisting(resolve(fixture.linkPath, "outside.png"));
    assertSamePath(throughLink, join(outsideReal, "outside.png"));
    assert.equal(isWithinRealPath(root, throughLink), false);

    // A path that does not exist yet keeps its tail but resolves the nearest existing ancestor.
    const missing = realPathOfNearestExisting(resolve(fixture.linkPath, "no-such-dir", "deep.pdf"));
    assertSamePath(missing, join(outsideReal, "no-such-dir", "deep.pdf"));
    assert.equal(isWithinRealPath(root, missing), false);
    assert.equal(missing.includes(".."), false, "rebuilt path must not contain parent segments");
  } finally {
    removeJunctionFixture(fixture);
  }
});

test("isWithinRealPath compares path segments instead of raw string prefixes", () => {
  const root = findProjectRoot();
  assert.equal(isWithinRealPath(root, root), true);
  assert.equal(isWithinRealPath(root, resolve(root, "examples/assets/brand-mark.svg")), true);
  assert.equal(isWithinRealPath(root, resolve(root, "dist/report.pdf")), true);
  // Same textual prefix, different directory: must not be treated as inside.
  assert.equal(isWithinRealPath(root, `${root}-shadow`), false);
  assert.equal(isWithinRealPath(root, `${root}-shadow/report.pdf`), false);
  assert.equal(isWithinRealPath(root, dirname(root)), false);
  assert.equal(isWithinRealPath(root, resolve(root, "..", "sibling.pdf")), false);
  // Trailing separators and repeated separators must not change the verdict.
  assert.equal(isWithinRealPath(`${root}${process.platform === "win32" ? "\\" : "/"}`, resolve(root, "dist")), true);
  if (process.platform === "win32") {
    // Windows paths are case-insensitive.
    assert.equal(isWithinRealPath(root.toUpperCase(), resolve(root, "dist/x.pdf")), true);
    assert.equal(isWithinRealPath(root, resolve(root, "dist/x.pdf").toUpperCase()), true);
  }
});

test("assertWithinWorkspace keeps labels, input and resolved path in its error", () => {
  const root = findProjectRoot();
  assertSamePath(assertWithinWorkspace(root, resolve(root, "dist/inside.pdf"), "output"), resolve(root, "dist/inside.pdf"));
  const escaped = resolve(root, "..", "escaped.pdf");
  assert.throws(
    () => assertWithinWorkspace(root, escaped, "output"),
    (error: Error) => {
      assert.match(error.message, /output must stay inside the editorial-engine workspace/);
      assert.ok(error.message.includes(escaped), `message should name the input path: ${error.message}`);
      assert.ok(error.message.includes(dirname(root)), `message should name the resolved real path: ${error.message}`);
      return true;
    },
  );
  const missingInside = resolve(root, ".editorial/tmp/never-created-output.pdf");
  assertSamePath(assertWithinWorkspace(root, missingInside, "output"), missingInside);
});

test("renderMarkdown rejects images that escape the workspace through a junction", (t) => {
  const fixture = createJunctionFixture(t);
  if (!fixture) return;
  const root = findProjectRoot();
  try {
    const src = markdownSrc(resolve(fixture.linkPath, "outside.png"));
    const outsideReal = realpathSync(fixture.outsideDir);
    const markdown = `## 链接逃逸\n\n![外部资源](${src})`;
    assert.throws(
      () => renderMarkdown(markdown, {}, {
        root,
        assetRoot: root,
        output: resolve(root, ".editorial/test-output/path-boundary-image.pdf"),
        preview: false,
      }),
      (error: Error) => {
        // Before the realpath fix this either rendered the external image or failed inside Typst.
        assert.match(error.message, /Asset (must stay inside the editorial-engine workspace|escapes asset root)/);
        assert.ok(
          error.message.toLowerCase().includes(outsideReal.toLowerCase()),
          `error should name the resolved real path: ${error.message}`,
        );
        return true;
      },
    );
    assert.equal(existsSync(resolve(outsideReal, "outside.png")), true, "external asset must be untouched");

    // Same boundary through the structured renderDocument entry point.
    const document = parseMarkdown(markdown, { id: "path-boundary-document" });
    assert.throws(
      () => renderDocument(document, {
        root,
        assetRoot: root,
        output: resolve(root, ".editorial/test-output/path-boundary-document.pdf"),
        preview: false,
      }),
      /Asset (must stay inside the editorial-engine workspace|escapes asset root)/,
    );
  } finally {
    removeJunctionFixture(fixture);
  }
});

test("renderDocument rejects an output path that escapes through a junction", (t) => {
  const fixture = createJunctionFixture(t);
  if (!fixture) return;
  const root = findProjectRoot();
  try {
    const output = resolve(fixture.linkPath, "escaped-out.pdf");
    assert.throws(
      () => renderMarkdown("## 输出边界\n\n正文内容", { mode: "a4" }, { root, assetRoot: root, output, preview: false }),
      (error: Error) => {
        assert.match(error.message, /output must stay inside the editorial-engine workspace/);
        assert.ok(error.message.toLowerCase().includes("escaped-out.pdf"), `message should name the output: ${error.message}`);
        return true;
      },
    );
    // Nothing may be written outside of the workspace.
    assert.equal(existsSync(resolve(fixture.outsideDir, "escaped-out.pdf")), false);
    assert.equal(existsSync(`${resolve(fixture.outsideDir, "escaped-out.pdf")}.ast.json`), false);
  } finally {
    removeJunctionFixture(fixture);
  }
});

test("rejects an assetRoot that escapes the workspace through a junction", (t) => {
  const fixture = createJunctionFixture(t);
  if (!fixture) return;
  const root = findProjectRoot();
  try {
    assert.throws(
      () => renderMarkdown("## 资产根\n\n正文内容", {}, { root, assetRoot: fixture.linkPath, preview: false }),
      /assetRoot must stay inside the editorial-engine workspace/,
    );
  } finally {
    removeJunctionFixture(fixture);
  }
});

test("document ids cannot traverse source or preview paths", () => {
  const root = findProjectRoot();
  // A traversal id would land here. The file is only observed, never touched: it sits outside
  // the workspace, and a same-named file there is not this test's to delete.
  const outside = resolve(root, "..", "editorial-id-escape.typ");
  const existedBefore = existsSync(outside);
  for (const id of ["../editorial-id-escape", "../../editorial-id-escape", "nested/id", "C:/editorial-id-escape"]) {
    assert.throws(
      () => renderMarkdown("## 不应写盘", { id, mode: "deck" }, {
        root, output: resolve(root, ".editorial/test-output/id-boundary.pdf"), preview: false,
      }),
      /Document id may contain only/,
      `${JSON.stringify(id)} should be refused by the id rule itself`,
    );
  }
  assert.equal(existsSync(outside), existedBefore);
});

test("fixed temporary and generated directories reject outward junctions", (t) => {
  const realRoot = findProjectRoot();
  const fixtureRoot = mkdtempSync(join(realRoot, ".editorial/test-output/fixed-root-"));
  try {
    // An isolated workspace needs only the root markers. Typst must never start,
    // so the real fonts/packages are deliberately not copied into this fixture.
    mkdirSync(resolve(fixtureRoot, "packages/tokens"), { recursive: true });
    mkdirSync(resolve(fixtureRoot, "fonts"), { recursive: true });
    mkdirSync(resolve(fixtureRoot, "vendor/typst"), { recursive: true });
    writeFileSync(resolve(fixtureRoot, "packages/tokens/tokens.typ"), "", "utf8");
    for (const relativeDirectory of [".editorial/tmp", ".editorial/assets"]) {
      const directory = resolve(fixtureRoot, relativeDirectory);
      const outside = mkdtempSync(join(tmpdir(), "editorial-internal-boundary-"));
      mkdirSync(dirname(directory), { recursive: true });
      try {
        // Only the link creation may be impossible on a machine (no privilege); the checks
        // below are never skipped, so a real boundary failure cannot pass as "skipped".
        try {
          symlinkSync(outside, directory, "junction");
        } catch (error) {
          const code = (error as NodeJS.ErrnoException).code;
          if (code !== "EPERM" && code !== "EACCES" && code !== "ENOTSUP" && code !== "UNKNOWN") throw error;
          t.skip(`cannot create internal junction (${code}); boundary test skipped`);
          continue;
        }
        assert.throws(
          () => renderMarkdown("## 固定目录边界", { mode: "a4" }, {
            root: fixtureRoot, output: resolve(fixtureRoot, "dist/boundary.pdf"), preview: false,
          }),
          /must stay inside the editorial-engine workspace/,
        );
        assert.deepEqual(readdirSync(outside), [], "no internal source or generated asset may escape");
      } finally {
        // rmdir(2) refuses a symbolic link with ENOTDIR on POSIX: unlink the link itself.
        if (lstatSync(directory, { throwIfNoEntry: false })?.isSymbolicLink()) unlinkSync(directory);
        else if (existsSync(directory)) rmdirSync(directory);
        rmSync(outside, { recursive: true, force: true });
      }
    }
  } finally {
    rmSync(fixtureRoot, { recursive: true, force: true });
  }
});

test("legitimate in-workspace assets and outputs keep rendering", () => {
  const root = findProjectRoot();
  const markdown = readFileSync(resolve(root, "examples/report.md"), "utf8");
  const result = renderMarkdown(markdown, {}, {
    root,
    assetRoot: resolve(root, "examples"),
    output: resolve(root, ".editorial/test-output/path-boundary-legal.pdf"),
    preview: false,
  });
  assert.equal(result.mode, "a4");
  assert.ok(result.pageCount >= 1);
  assert.ok(existsSync(result.pdfPath));
  assert.ok(existsSync(result.typstPath), "temp typst file inside .editorial/tmp must still be written");
  assert.equal(isWithinRealPath(realpathSync(root), realPathOfNearestExisting(result.pdfPath)), true);
});
