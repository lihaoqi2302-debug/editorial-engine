import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import {
  documentText,
  editorialDocumentSchema,
  editorialNodeSchema,
  textFromRuns,
  type EditorialDocument,
} from "@editorial/semantic-schema";
import { findProjectRoot, generateTypst, renderDocument } from "../src/index.ts";
import { parseMarkdown } from "../src/markdown.ts";

const typstOptions = {
  tokensPath: "../tokens/tokens.typ",
  primitivesPath: "../primitives/primitives.typ",
  resolveImage: (src: string) => src,
  resolveDiagram: () => "diagram.svg",
};

const blocksMarkdown = `:::marginalia label="结构" note="块级 **边注**。"
容器首段。

- 无序一
- 无序二

3. 有序三
4. 有序四

| 名称 | 数值 |
| --- | --- |
| 甲 | 1 |
| 乙 | 2 |

![示意图](assets/brand-mark.svg "图注文字")
:::`;

function firstMarginalia(document: EditorialDocument) {
  const node = document.children.find((child) => child.type === "marginalia");
  assert.ok(node?.type === "marginalia");
  return node;
}

test("schema validates marginalia content and document text", () => {
  const document = parseMarkdown(`:::marginalia label="出处" note="一条 **重要** 边注"\n第一段正文。\n\n第二段正文。\n:::`);
  const node = firstMarginalia(document);
  assert.equal(node.label, "出处");
  assert.equal(node.body.length, 2);
  assert.deepEqual(node.body.map((block) => block.type), ["paragraph", "paragraph"]);
  assert.deepEqual(node.note.map((run) => run.type), ["text", "strong", "text"]);
  assert.equal(editorialNodeSchema.parse(node).type, "marginalia");
  assert.match(documentText(document), /第一段正文。[\s\S]*一条 重要 边注/);
  assert.throws(() => editorialNodeSchema.parse({ ...node, note: [{ type: "text", text: "  " }] }));
  assert.throws(() => editorialNodeSchema.parse({ ...node, body: [] }));
  assert.throws(() => editorialNodeSchema.parse({ ...node, body: [{ type: "divider" }] }));
});

test("parses inline markup in both body and note without absorbing adjacent content", () => {
  const markdown = `前置正文。\n\n:::marginalia note="引用 *说明*、\`code\` 和 [链接](https://example.com)。"\n容器 **正文**。\n:::\n\n后置正文。`;
  const document = parseMarkdown(markdown);
  assert.deepEqual(document.children.map((node) => node.type), ["paragraph", "marginalia", "paragraph"]);
  const node = firstMarginalia(document);
  const block = node.body[0];
  assert.ok(block.type === "paragraph");
  assert.deepEqual(block.runs.map((run) => run.type), ["text", "strong", "text"]);
  assert.deepEqual(node.note.map((run) => run.type), ["text", "emphasis", "text", "code", "text", "link", "text"]);
  assert.equal(textFromRuns(node.note), "引用 说明、code 和 链接。");
  assert.equal(node.label, undefined);
});

test("marginalia IDs remain stable when unrelated content changes", () => {
  const source = `:::marginalia note="固定边注"\n固定正文。\n:::`;
  const before = parseMarkdown(`前置。\n\n${source}`);
  const after = parseMarkdown(`新前置。\n\n另一个段落。\n\n${source}`);
  assert.equal(firstMarginalia(after).id, firstMarginalia(before).id);
});

test("parses ordered marginalia blocks: paragraphs, lists, tables and images", () => {
  const document = parseMarkdown(blocksMarkdown);
  const node = firstMarginalia(document);
  assert.deepEqual(node.body.map((block) => block.type), ["paragraph", "list", "list", "table", "image"]);
  const [paragraph, bullets, ordered, table, image] = node.body;

  assert.ok(paragraph.type === "paragraph");
  assert.equal(textFromRuns(paragraph.runs), "容器首段。");

  assert.ok(bullets.type === "list");
  assert.equal(bullets.ordered, false);
  assert.equal(bullets.start, undefined);
  assert.deepEqual(bullets.items.map(textFromRuns), ["无序一", "无序二"]);

  assert.ok(ordered.type === "list");
  assert.equal(ordered.ordered, true);
  assert.equal(ordered.start, 3);
  assert.deepEqual(ordered.items.map(textFromRuns), ["有序三", "有序四"]);

  assert.ok(table.type === "table");
  assert.deepEqual(table.headers, ["名称", "数值"]);
  assert.deepEqual(table.rows, [["甲", "1"], ["乙", "2"]]);

  assert.ok(image.type === "image");
  assert.equal(image.src, "assets/brand-mark.svg");
  assert.equal(image.alt, "示意图");
  assert.equal(image.caption, "图注文字");
  assert.equal(image.width, undefined);

  assert.doesNotThrow(() => editorialNodeSchema.parse(node));
  assert.match(documentText(document), /容器首段。[\s\S]*无序二[\s\S]*有序四[\s\S]*乙[\s\S]*图注文字[\s\S]*块级 边注。/);
});

test("flattens nested sub-list text into the enclosing marginalia item", () => {
  const document = parseMarkdown(`:::marginalia note=边注\n- 甲\n  - 甲一\n  - 甲二\n- 乙\n:::`);
  const node = firstMarginalia(document);
  const list = node.body[0];
  assert.ok(list.type === "list");
  assert.deepEqual(list.items.map(textFromRuns), ["甲 甲一 甲二", "乙"]);
});

test("rejects missing notes, unclosed containers and unsupported body blocks", () => {
  assert.throws(() => parseMarkdown(":::marginalia\n正文。\n:::"), /non-empty note/);
  assert.throws(() => parseMarkdown(":::marginalia note=\"   \"\n正文。\n:::"), /non-empty note/);
  assert.throws(() => parseMarkdown(":::marginalia note=边注\n正文。"), /Unclosed marginalia/);
  assert.throws(() => parseMarkdown(":::marginalia note=边注 unknown=值\n正文。\n:::"), /Invalid marginalia attributes/);
  assert.throws(() => parseMarkdown(":::marginalia note=边注\n## 标题\n:::"), /does not support headings/);
  assert.throws(() => parseMarkdown(":::marginalia note=边注\n```js\nconst a = 1;\n```\n:::"), /does not support code blocks/);
  assert.throws(() => parseMarkdown(":::marginalia note=边注\n> 引用\n:::"), /does not support blockquotes/);
  assert.throws(
    () => parseMarkdown(":::marginalia note=外层\n:::marginalia note=内层\n正文。\n:::\n:::"),
    /cannot be nested/,
  );
  assert.throws(() => parseMarkdown(":::marginalia note=边注\n---\n:::"), /does not support dividers/);
  assert.throws(() => parseMarkdown(":::marginalia note=边注\n:::"), /at least one body block/);
});

test("maps marginalia body blocks to ordered Typst content", () => {
  const document = parseMarkdown(blocksMarkdown);
  const source = generateTypst(document, typstOptions);
  assert.match(source, /#list\(\[#text\("无序一"\)\], \[#text\("无序二"\)\]\)/);
  assert.match(source, /#enum\(start: 3, \[#text\("有序三"\)\], \[#text\("有序四"\)\]\)/);
  assert.match(source, /#editorial-table\(\("名称", "数值"\), \(\("甲", "1"\), \("乙", "2"\)\),/);
  assert.match(source, /#figure\(image\("assets\/brand-mark\.svg", width: 88%\), caption: text\("图注文字"\)\)/);
  assert.ok(
    source.indexOf("#list(") < source.indexOf("#enum(")
      && source.indexOf("#enum(") < source.indexOf("#editorial-table(")
      && source.indexOf("#editorial-table(") < source.indexOf("#figure(image("),
    "blocks keep their source order",
  );
});

test("renders A4 marginalia geometry and keeps Deck as a full-width fallback", () => {
  const a4 = parseMarkdown(":::marginalia label=证据 note=\"一条 *边注*\"\n正文。\n:::");
  const source = generateTypst(a4, typstOptions);
  assert.match(source, /#editorial-marginalia\("marginalia-/);
  assert.match(source, /mode: "a4"/);
  assert.match(source, /#emph\(text\("边注"\)\)/);
  assert.doesNotMatch(source, /#em\(/);
  const primitive = readFileSync(resolve(findProjectRoot(), "packages/primitives/primitives.typ"), "utf8");
  assert.match(primitive, /columns: \(1fr, 34mm\)/);
  assert.match(primitive, /column-gutter: 7mm/);
  assert.match(primitive, /editorial-marginalia-anchor/);
  assert.doesNotMatch(primitive.slice(primitive.indexOf("#let editorial-marginalia-note"), primitive.indexOf("#let editorial-pull-quote")), /place\(/);

  const deck = parseMarkdown("## 标题\n\n:::marginalia note=边注\n正文。\n:::", { mode: "deck" });
  const deckSource = generateTypst(deck, typstOptions);
  assert.match(deckSource, /mode: "deck"/);
  const result = renderDocument(deck, {
    root: findProjectRoot(),
    output: resolve(findProjectRoot(), ".editorial/test-output/marginalia-deck.pdf"),
    preview: false,
  });
  assert.equal(result.pageCount, 1);
});

test("compiles a list, table and image inside one A4 marginalia without Typst errors", () => {
  const root = findProjectRoot();
  const output = resolve(root, ".editorial/test-output/marginalia-blocks.pdf");
  const document = parseMarkdown(readFileSync(resolve(root, "examples/marginalia-blocks.md"), "utf8"), { id: "marginalia-blocks" });
  const node = firstMarginalia(document);
  assert.deepEqual(node.body.map((block) => block.type), ["paragraph", "list", "paragraph", "list", "table", "image"]);
  assert.ok(node.note.length > 0);

  // renderDocument throws on any Typst compile error; a returned result means the
  // narrow 1fr main column accepted the list, three-line table and 88% figure.
  const result = renderDocument(document, {
    root,
    assetRoot: resolve(root, "examples"),
    output,
    preview: false,
  });
  assert.ok(result.pageCount >= 1, "document compiles to at least one page");
  assert.ok(result.bytes > 10_000);
  assert.match(readFileSync(output).subarray(0, 5).toString("latin1"), /^%PDF-/);
});

test("offline five-page Chinese stress sample paginates without note overlap", () => {
  const root = findProjectRoot();
  const document = parseMarkdown(readFileSync(resolve(root, "examples/marginalia.md"), "utf8"), { id: "marginalia-stress-test" });
  assert.equal(document.children.filter((node) => node.type === "marginalia").length, 12);
  assert.doesNotThrow(() => editorialDocumentSchema.parse(document));
  const result = renderDocument(document, {
    root,
    assetRoot: resolve(root, "examples"),
    output: resolve(root, ".editorial/test-output/marginalia-stress-test.pdf"),
    preview: false,
  });
  assert.equal(result.pageCount, 6, "one cover plus five Chinese stress pages");
  assert.ok(result.bytes > 10_000);

  const queried = spawnSync("typst", [
    "eval",
    "query(<editorial-marginalia-anchor>).map(it => it.value)",
    "--in", result.typstPath,
    "--root", root,
    "--font-path", resolve(root, "fonts"),
    "--package-path", resolve(root, "vendor/typst"),
    "--package-cache-path", resolve(root, "vendor/typst"),
    "--ignore-system-fonts",
    "--creation-timestamp", "0",
  ], { encoding: "utf8" });
  assert.equal(queried.status, 0, queried.stderr);
  interface Anchor {
    id: string;
    page: number;
    position: { page: number; x: string; y: string };
    end?: boolean;
  }
  const anchors = JSON.parse(queried.stdout) as Anchor[];
  assert.equal(anchors.length, 24, "a start and end anchor for each note");
  const ranges = new Map<string, { start: Anchor; end: Anchor }>();
  for (const anchor of anchors) {
    assert.equal(anchor.position.x, "447.87pt", "34 mm note column stays at a fixed offset");
    const range = ranges.get(anchor.id) ?? { start: anchor, end: anchor };
    if (anchor.end) range.end = anchor;
    else range.start = anchor;
    ranges.set(anchor.id, range);
  }
  assert.equal(ranges.size, 12);
  const position = (anchor: Anchor) => anchor.page * 1000 + Number.parseFloat(anchor.position.y);
  let previousEnd = -Infinity;
  let crossedPage = 0;
  for (const node of document.children.filter((child) => child.type === "marginalia")) {
    const range = ranges.get(node.id);
    assert.ok(range, `missing anchors for ${node.id}`);
    assert.ok(range.end.page >= range.start.page);
    assert.ok(position(range.start) >= previousEnd, `${node.id} overlaps the preceding note`);
    if (range.end.page > range.start.page) crossedPage += 1;
    previousEnd = position(range.end);
  }
  assert.ok(crossedPage >= 2, "stress sample must exercise actual note continuation");
});
