import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";
import { findProjectRoot, renderMarkdown } from "../src/index.ts";

const root = findProjectRoot();
const output = (name: string) => resolve(root, `.editorial/test-output/${name}.pdf`);

test("short deck titles keep their full typographic size", () => {
  const result = renderMarkdown("## 短标题\n\n一句话正文。", { mode: "deck" }, {
    root,
    assetRoot: root,
    output: output("title-fit-short"),
    preview: false,
    autoSplit: false,
  });
  const measurement = result.deckMeasurements?.[0];
  assert.ok(measurement);
  assert.equal(measurement.titleOverflowPt, 0);
  // One line at 25pt plus the accent rule and its 2mm gap.
  assert.ok(Math.abs(measurement.titleHeight - 38.944) < 0.5, `unexpected short title height: ${measurement.titleHeight}`);
});

test("long standard titles shrink to the two-line budget instead of squeezing the body", () => {
  const title = "超长标题测试".repeat(18);
  const result = renderMarkdown(`## ${title}\n\n一句话正文。`, { mode: "deck" }, {
    root,
    assetRoot: root,
    output: output("title-fit-long"),
    preview: false,
    autoSplit: false,
  });
  const measurement = result.deckMeasurements?.[0];
  assert.ok(measurement);
  assert.equal(measurement.layout, "standard");
  assert.equal(measurement.titleOverflowPt, 0);
  assert.ok(result.pageCount === 1);
  // 90 CJK characters need three lines at 25pt; after fitting they must stay
  // within the two-line budget (a bare 25pt two-line title measures ~75.3pt).
  assert.ok(measurement.titleHeight < 70, `title did not shrink: ${measurement.titleHeight}`);
  assert.ok(measurement.titleHeight > 50, `title shrank below its two-line fit: ${measurement.titleHeight}`);
});

test("long statement titles fit the three-line budget at their smaller width", () => {
  const title = "超长标题测试".repeat(20);
  const result = renderMarkdown(
    `## 甲\n\n甲文。\n\n## 乙\n\n乙文。\n\n## ${title}\n\n概述。\n\n## 丁\n\n丁文。`,
    { mode: "deck" },
    {
      root,
      assetRoot: root,
      output: output("title-fit-statement"),
      preview: false,
      autoSplit: false,
    },
  );
  assert.equal(result.pageCount, 4);
  const measurement = result.deckMeasurements?.[2];
  assert.ok(measurement);
  assert.equal(measurement.layout, "statement");
  assert.equal(measurement.titleOverflowPt, 0);
  // 100 CJK characters need four lines at 28pt (~256pt); the shrunken title
  // must stay inside the three-line statement budget (~216pt at 28pt).
  assert.ok(measurement.titleHeight <= 216, `title exceeded the three-line budget: ${measurement.titleHeight}`);
  assert.ok(measurement.titleHeight > 150, `unexpected statement title height: ${measurement.titleHeight}`);
});

test("pathological titles stop at the minimum size without breaking the page", () => {
  const title = "极端长标题".repeat(60);
  const result = renderMarkdown(`## ${title}\n\n一句话正文。`, { mode: "deck" }, {
    root,
    assetRoot: root,
    output: output("title-fit-floor"),
    preview: false,
    autoSplit: false,
  });
  const measurement = result.deckMeasurements?.[0];
  assert.ok(measurement);
  assert.equal(result.pageCount, 1);
  assert.equal(measurement.titleOverflowPt, 0);
  // At the 16pt floor the title is much shorter than its unshrunk 25pt form.
  assert.ok(measurement.titleHeight < 200, `floor title height: ${measurement.titleHeight}`);
  assert.ok(measurement.bodyHeight >= 0);
});
