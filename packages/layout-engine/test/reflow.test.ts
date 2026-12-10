import assert from "node:assert/strict";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import { textFromRuns, type EditorialDocument, type EditorialNode } from "@editorial/semantic-schema";
import {
  findProjectRoot,
  groupDeckSlides,
  planDeckLayouts,
  reflowDeckDocument,
  renderDocument,
  splitDeckSlides,
  type DeckSlideMeasurement,
} from "../src/index.ts";
import { parseMarkdown } from "../src/markdown.ts";
import { generateTypst } from "../src/typst.ts";

function measurement(slide: number, overrides: Partial<DeckSlideMeasurement> = {}): DeckSlideMeasurement {
  return {
    slide,
    layout: "standard",
    titleHeight: 20,
    bodyHeight: 100,
    bodyWidth: 400,
    availableHeight: 300,
    bodyAvailableHeight: 280,
    titleOverflowPt: 0,
    contentHeight: 120,
    fillRatio: 0.4,
    whitespaceRatio: 0.6,
    overflowPt: 0,
    ...overrides,
  };
}

test("ordered lists parse their start number and render it in Typst", () => {
  const document = parseMarkdown("3. 甲\n4. 乙", { id: "list-start" });
  const list = document.children.find((node) => node.type === "list");
  assert.ok(list?.type === "list");
  assert.equal(list.ordered, true);
  assert.equal(list.start, 3);
  assert.equal(list.items.length, 2);
  const typst = generateTypst(document, {
    tokensPath: "tokens.typ",
    primitivesPath: "primitives.typ",
    resolveImage: (src) => src,
    resolveDiagram: () => "diagram.svg",
  });
  assert.ok(typst.includes("#enum(start: 3, "));
});

test("splitting an ordered list continues numbering on the next page", () => {
  const document = parseMarkdown("## 列表\n\n3. 一\n4. 二\n5. 三\n6. 四", { id: "reflow-list", mode: "deck" });
  const sourceList = document.children.find((node) => node.type === "list");
  assert.ok(sourceList?.type === "list");
  const result = reflowDeckDocument(document, [measurement(1, { bodyHeight: 600, overflowPt: 320 })]);
  assert.ok(result.changed);
  const lists = result.document.children.filter((node) => node.type === "list");
  assert.equal(lists.length, 2);
  const [first, second] = lists;
  assert.ok(first.type === "list" && second.type === "list");
  assert.equal(first.items.length, 2);
  assert.equal(second.items.length, 2);
  assert.equal(second.start, 5);
  assert.deepEqual(result.sourceNodeMap[sourceList.id], [first.id, second.id]);
  const typst = generateTypst(result.document, {
    tokensPath: "tokens.typ",
    primitivesPath: "primitives.typ",
    resolveImage: (src) => src,
    resolveDiagram: () => "diagram.svg",
  });
  assert.ok(typst.includes("#enum(start: 5, "));
});

test("table fragments keep headers and widths while moving rows in order", () => {
  const document = parseMarkdown("## 表格\n\n| 名称 | 数量 |\n| --- | --- |\n| 甲 | 1 |\n| 乙 | 2 |\n| 丙 | 3 |", {
    id: "reflow-table",
    mode: "deck",
  });
  const table = document.children.find((node) => node.type === "table");
  assert.ok(table?.type === "table");
  table.widths = [0.4, 0.6];

  const result = reflowDeckDocument(document, [measurement(1, { overflowPt: 100 })]);
  const tables = result.document.children.filter((node) => node.type === "table");
  assert.equal(tables.length, 2);
  assert.deepEqual(tables.map((node) => node.rows), [[["甲", "1"], ["乙", "2"]], [["丙", "3"]]]);
  assert.deepEqual(tables.map((node) => node.headers), [["名称", "数量"], ["名称", "数量"]]);
  assert.deepEqual(tables.map((node) => node.widths), [[0.4, 0.6], [0.4, 0.6]]);
  assert.deepEqual(result.changes, [{ sourceSlide: 1, nodeId: table.id, strategy: "table-rows", resultingSlides: 2 }]);
  assert.deepEqual(result.sourceNodeMap[table.id], tables.map((node) => node.id));
});

test("node-boundary reflow keeps consecutive ranges and maps the moved nodes", () => {
  const paragraphs = ["甲", "乙", "丙", "丁", "戊", "己", "庚"];
  const document = parseMarkdown(`## 跨页\n\n${paragraphs.join("\n\n")}`, { id: "reflow-ranges", mode: "deck" });
  const sourceNodes = splitDeckSlides(document)[0].nodes;

  const result = reflowDeckDocument(document, [measurement(1, {
    overflowPt: 110,
    bodyHeight: 210,
    bodyAvailableHeight: 100,
  })]);
  const slides = splitDeckSlides(result.document);
  assert.deepEqual(slides.map((slide) => slide.nodes.map((node) => {
    assert.equal(node.type, "paragraph");
    return textFromRuns(node.runs);
  })), [["甲", "乙", "丙"], ["丁", "戊", "己"], ["庚"]]);
  assert.deepEqual(result.changes, [{ sourceSlide: 1, nodeId: sourceNodes[0].id, strategy: "node-boundary", resultingSlides: 3 }]);
  assert.equal(result.sourceNodeMap[sourceNodes[0].id], undefined);
  assert.deepEqual(result.sourceNodeMap[sourceNodes[3].id], [sourceNodes[3].id, slides[1].nodes[0].id]);
  assert.deepEqual(result.sourceNodeMap[sourceNodes[6].id], [sourceNodes[6].id, slides[2].nodes[0].id]);
});

test("a split paragraph maps its source id to both fragments", () => {
  const document = parseMarkdown(`## 段落\n\n${"很长的正文".repeat(60)}`, { id: "reflow-paragraph", mode: "deck" });
  const source = document.children.find((node) => node.type === "paragraph");
  assert.ok(source);
  const result = reflowDeckDocument(document, [measurement(1, { bodyHeight: 600, overflowPt: 320 })]);
  assert.ok(result.changed);
  const fragments = result.sourceNodeMap[source.id];
  assert.ok(fragments?.length === 2);
  assert.ok(fragments.every((id) => id !== source.id));
  const ids = new Set(result.document.children.map((node) => node.id));
  for (const fragment of fragments) assert.ok(ids.has(fragment));
});

test("an unsplittable slide does not block later slides from multi-round reflow", () => {
  const paragraphText = "可拆正文".repeat(12);
  const document = parseMarkdown(
    `## 不可拆\n\n![大图](large.png)\n\n## 可拆\n\n${paragraphText}`,
    { id: "reflow-mixed-unresolved", mode: "deck" },
  );
  const originalSlides = splitDeckSlides(document);
  const overflowing = (slide: number) => measurement(slide, { bodyHeight: 600, overflowPt: 320 });

  // This is the render-loop contract: continue whenever a pass produced a candidate, even when
  // another page is unresolved. Measurements are for the current candidate, not the source deck.
  const first = reflowDeckDocument(document, [overflowing(1), overflowing(2)]);
  assert.ok(first.changed);
  assert.ok(first.canContinue);
  assert.deepEqual(first.unresolved, [1]);
  assert.equal(splitDeckSlides(first.document).length, 3);

  const second = reflowDeckDocument(first.document, [overflowing(1), measurement(2), overflowing(3)]);
  assert.ok(second.canContinue, "the later paragraph must split again despite slide 1 being unresolved");
  assert.deepEqual(second.unresolved, [1]);
  assert.equal(splitDeckSlides(second.document).length, 4);

  const third = reflowDeckDocument(second.document, [
    overflowing(1),
    measurement(2),
    measurement(3),
    overflowing(4),
  ]);
  assert.ok(third.canContinue, "the paragraph continuation must remain splittable in round three");
  assert.deepEqual(third.unresolved, [1]);
  assert.equal(splitDeckSlides(third.document).length, 5);

  // Once every splittable fragment fits, only the genuinely unsplittable first page remains.
  const final = reflowDeckDocument(third.document, [
    overflowing(1),
    measurement(2),
    measurement(3),
    measurement(4),
    measurement(5),
  ]);
  assert.ok(final.changed, "legacy changed keeps reporting that overflow was handled");
  assert.equal(final.canContinue, false);
  assert.deepEqual(final.unresolved, [1]);
  assert.deepEqual(final.document, third.document, "a terminal pass must not invent another candidate");

  const slides = splitDeckSlides(final.document);
  assert.deepEqual(slides.map((slide) => slide.title), [
    "不可拆",
    "可拆",
    "可拆（续 1）",
    "可拆（续 2）",
    "可拆（续 3）",
  ]);
  assert.deepEqual(slides[0].nodes, originalSlides[0].nodes);
  assert.equal(slides.slice(1).flatMap((slide) => slide.nodes).map((node) => {
    assert.ok(node.type === "paragraph");
    return textFromRuns(node.runs);
  }).join(""), paragraphText);
  assert.equal(new Set(final.document.children.map((node) => node.id)).size, final.document.children.length);
});

test("paragraph splitting never divides a Unicode grapheme cluster", () => {
  const family = "👨‍👩‍👧‍👦";
  const document = parseMarkdown(`## Unicode\n\na${family}e\u0301b`, { id: "reflow-grapheme", mode: "deck" });
  const result = reflowDeckDocument(document, [measurement(1, { bodyHeight: 600, overflowPt: 320 })]);
  const slides = splitDeckSlides(result.document);
  assert.equal(slides.length, 2);
  const left = slides[0].nodes[0];
  const right = slides[1].nodes[0];
  assert.ok(left.type === "paragraph" && right.type === "paragraph");
  assert.equal(textFromRuns(left.runs), `a${family}`);
  assert.equal(textFromRuns(right.runs), "e\u0301b");
});

test("paragraph splitting preserves mixed inline styles across both fragments", () => {
  const document = parseMarkdown("## 样式\n\na**bc**d", { id: "reflow-inline-style", mode: "deck" });
  const result = reflowDeckDocument(document, [measurement(1, { bodyHeight: 600, overflowPt: 320 })]);
  const slides = splitDeckSlides(result.document);
  assert.equal(slides.length, 2);
  const left = slides[0].nodes[0];
  const right = slides[1].nodes[0];
  assert.ok(left.type === "paragraph" && right.type === "paragraph");
  assert.deepEqual(left.runs, [{ type: "text", text: "a" }, { type: "strong", text: "b" }]);
  assert.deepEqual(right.runs, [{ type: "strong", text: "c" }, { type: "text", text: "d" }]);
});

test("paragraph splitting retains link destinations on both fragments", () => {
  const document = parseMarkdown("## 链接\n\na[bc](https://example.com)d", { id: "reflow-inline-link", mode: "deck" });
  const result = reflowDeckDocument(document, [measurement(1, { bodyHeight: 600, overflowPt: 320 })]);
  const slides = splitDeckSlides(result.document);
  assert.equal(slides.length, 2);
  const left = slides[0].nodes[0];
  const right = slides[1].nodes[0];
  assert.ok(left.type === "paragraph" && right.type === "paragraph");
  assert.deepEqual(left.runs, [{ type: "text", text: "a" }, { type: "link", text: "b", href: "https://example.com" }]);
  assert.deepEqual(right.runs, [{ type: "link", text: "c", href: "https://example.com" }, { type: "text", text: "d" }]);
});

test("splitting a continuation keeps the original title and increments its part", () => {
  const document = parseMarkdown(`## 原标题\n\n${"很长的正文".repeat(60)}`, { id: "reflow-continuation-title", mode: "deck" });
  const first = reflowDeckDocument(document, [measurement(1, { bodyHeight: 600, overflowPt: 320 })]);
  const second = reflowDeckDocument(first.document, [
    measurement(1),
    measurement(2, { bodyHeight: 600, overflowPt: 320 }),
  ]);
  const slides = splitDeckSlides(second.document);
  assert.equal(slides.length, 3);
  assert.deepEqual(slides.map((slide) => slide.title), ["原标题", "原标题（续 1）", "原标题（续 2）"]);
  const continuation = slides[2].titleNode;
  assert.ok(continuation?.type === "heading");
  assert.equal(continuation.continuation?.of, slides[0].titleNode?.id);
  assert.equal(continuation.continuation?.part, 2);
});

interface ContinuationHeading {
  id: string;
  of: string;
  part: number;
  text: string;
}

function headingNodes(document: EditorialDocument): Extract<EditorialNode, { type: "heading" }>[] {
  return document.children.filter((node): node is Extract<EditorialNode, { type: "heading" }> => node.type === "heading");
}

function continuationHeadings(document: EditorialDocument): ContinuationHeading[] {
  return splitDeckSlides(document)
    .map((slide) => slide.titleNode)
    .filter((node): node is Extract<EditorialNode, { type: "heading" }> => node?.type === "heading" && Boolean(node.continuation))
    .map((node) => ({
      id: node.id,
      of: node.continuation!.of,
      part: node.continuation!.part,
      text: textFromRuns(node.runs),
    }));
}

/** Asserts parts run 1..n without duplicates/gaps, ids stay unique and titles never stack suffixes. */
function assertAbsoluteContinuationNumbering(document: EditorialDocument, originalId: string, baseTitle: string): void {
  const originals = headingNodes(document).filter((node) => !node.continuation);
  assert.equal(originals.length, 1, "the original heading must survive exactly once");
  assert.equal(textFromRuns(originals[0].runs), baseTitle);

  const continuations = continuationHeadings(document);
  assert.ok(continuations.length >= 3, `expected several continuation slides, got ${continuations.length}`);
  assert.deepEqual(
    continuations.map((item) => item.part),
    continuations.map((_, index) => index + 1),
    "parts must be 1..n in document order without duplicates or gaps",
  );
  assert.equal(new Set(continuations.map((item) => item.id)).size, continuations.length, "continuation ids must be unique");
  assert.ok(continuations.every((item) => item.of === originalId), "continuation.of must resolve to the original heading id");
  assert.deepEqual(
    continuations.map((item) => item.text),
    continuations.map((_, index) => `${baseTitle}（续 ${index + 1}）`),
    "continuation titles must be the original title plus one suffix",
  );
  assert.equal(new Set(continuations.map((item) => item.text)).size, continuations.length, "continuation titles must be unique");
  for (const item of continuations) {
    assert.equal(item.text.split("（续").length, 2, `stacked continuation suffixes in ${item.text}`);
  }
}

test("multi-round reflow numbers continuation slides absolutely per original heading", () => {
  const document = parseMarkdown(`## 原标题\n\n${"很长的正文".repeat(60)}`, { id: "reflow-multi-round", mode: "deck" });
  const original = headingNodes(document)[0];
  assert.ok(original?.id);
  const baseTitle = textFromRuns(original.runs);

  const first = reflowDeckDocument(document, [measurement(1, { bodyHeight: 600, overflowPt: 320 })]);
  assert.ok(first.changed);
  assert.equal(splitDeckSlides(first.document).length, 2);

  // Round 2 re-splits the original page *and* the continuation page in the same pass. A per-slide
  // local counter rebases from the inherited part and emits two "（续 1）" slides here.
  const second = reflowDeckDocument(first.document, [
    measurement(1, { bodyHeight: 600, overflowPt: 320 }),
    measurement(2, { bodyHeight: 600, overflowPt: 320 }),
  ]);
  assert.ok(second.changed);
  assert.equal(splitDeckSlides(second.document).length, 4);
  assertAbsoluteContinuationNumbering(second.document, original.id, baseTitle);

  // Round 3 re-splits an existing continuation slide: its siblings must be renumbered, not duplicated.
  const third = reflowDeckDocument(second.document, [
    measurement(1),
    measurement(2, { bodyHeight: 600, overflowPt: 320 }),
    measurement(3),
    measurement(4),
  ]);
  assert.ok(third.changed);
  assert.ok(splitDeckSlides(third.document).length > 4);
  assertAbsoluteContinuationNumbering(third.document, original.id, baseTitle);
});

test("multi-round reflow of the 25-auto-split corpus case keeps continuation numbering unique", () => {
  const root = findProjectRoot();
  const markdown = readFileSync(resolve(root, "benchmarks/quality-corpus/25-auto-split.md"), "utf8");
  const output = resolve(root, ".editorial/test-output/auto-split-numbering.pdf");
  const artifacts = [output, `${output}.ast.json`, `${output}.measurements.json`];
  try {
    const document = parseMarkdown(markdown, { mode: "deck" });
    const result = renderDocument(document, {
      root,
      assetRoot: resolve(root, "benchmarks/quality-corpus"),
      output,
      preview: false,
    });
    assert.ok(result.reflow?.changed);
    assert.ok((result.reflow?.passes ?? 0) >= 2, "the corpus case needs multiple reflow rounds");
    assert.equal(result.pageCount, 4);

    const headings = headingNodes(result.renderedDocument);
    const originals = headings.filter((node) => !node.continuation);
    assert.equal(originals.length, 1);
    const originalId = originals[0].id;
    const baseTitle = textFromRuns(originals[0].runs);
    assert.equal(baseTitle, "超长单段正文");

    const continuations = continuationHeadings(result.renderedDocument);
    assert.deepEqual(continuations.map((item) => item.part), [1, 2, 3]);
    assert.deepEqual(continuations.map((item) => item.text), [
      `${baseTitle}（续 1）`,
      `${baseTitle}（续 2）`,
      `${baseTitle}（续 3）`,
    ]);
    assert.equal(new Set(continuations.map((item) => item.id)).size, continuations.length);
    assert.ok(continuations.every((item) => item.of === originalId));
    for (const item of continuations) {
      assert.equal(item.text.split("（续").length, 2, `stacked continuation suffixes in ${item.text}`);
    }
    const slideTitles = splitDeckSlides(result.renderedDocument).map((slide) => slide.title);
    assert.deepEqual(slideTitles, [baseTitle, `${baseTitle}（续 1）`, `${baseTitle}（续 2）`, `${baseTitle}（续 3）`]);
  } finally {
    for (const artifact of artifacts) if (existsSync(artifact)) rmSync(artifact, { recursive: false, force: true });
  }
});

test("continuation slides inherit the source layout without flipping later pages", () => {
  const markdown = `## A\n\n甲\n\n## B\n\n乙\n\n## C\n\n${"丙".repeat(200)}\n\n## D\n\n丁\n\n## E\n\n戊`;
  const document = parseMarkdown(markdown, { id: "layout-groups", mode: "deck" });
  assert.deepEqual(planDeckLayouts(splitDeckSlides(document)), ["standard", "standard", "statement", "standard", "standard"]);
  const result = reflowDeckDocument(document, [
    measurement(1),
    measurement(2),
    measurement(3, { bodyHeight: 600, overflowPt: 320 }),
    measurement(4),
    measurement(5),
  ]);
  const slides = splitDeckSlides(result.document);
  assert.equal(slides.length, 6);
  const groups = groupDeckSlides(slides);
  assert.equal(groups.length, 5);
  assert.equal(groups[2].slides.length, 2);
  assert.deepEqual(planDeckLayouts(slides), ["standard", "standard", "statement", "statement", "standard", "standard"]);
  const continuation = slides[3].titleNode;
  assert.ok(continuation?.type === "heading");
  assert.equal(continuation.continuation?.part, 1);
  assert.equal(continuation.continuation?.of, slides[2].titleNode?.id);
});
