import assert from "node:assert/strict";
import { test } from "node:test";
import { documentText, textFromRuns, type EditorialNode } from "@editorial/semantic-schema";
import { parseMarkdown } from "../src/markdown.ts";
import { generateTypst } from "../src/typst.ts";

const typstOptions = {
  tokensPath: "tokens.typ",
  primitivesPath: "primitives.typ",
  resolveImage: (src: string) => `/${src}`,
  resolveDiagram: () => assert.fail("these documents have no diagram"),
};

function allIds(nodes: EditorialNode[]): string[] {
  return nodes.flatMap((node) => {
    const nested = node.type === "list"
      ? node.items.flatMap((item) => (Array.isArray(item) ? [] : allIds(item.blocks ?? [])))
      : [];
    return [node.id, ...nested];
  });
}

test("a nested list stays under its item instead of being dropped", () => {
  const document = parseMarkdown("- 父项\n  - 子项一\n  - 子项二\n- 第二项\n", { mode: "a4" });
  const list = document.children[0];
  if (list?.type !== "list") return assert.fail("expected a list");
  // An item with nothing nested keeps the original shape, so existing node IDs do not move.
  assert.deepEqual(list.items[1], [{ type: "text", text: "第二项" }]);
  const parent = list.items[0];
  if (Array.isArray(parent)) return assert.fail("the parent item should carry its sub-list");
  assert.deepEqual(parent.runs, [{ type: "text", text: "父项" }]);
  const nested = parent.blocks?.[0];
  if (nested?.type !== "list") return assert.fail("expected a nested list");
  assert.deepEqual(nested.items, [[{ type: "text", text: "子项一" }], [{ type: "text", text: "子项二" }]]);
  assert.ok(nested.id.startsWith("list-"));
  const ids = allIds(document.children);
  assert.equal(new Set(ids).size, ids.length);
  // Nested text is part of the document text the critic measures.
  assert.equal(documentText(document).replace(/\s/g, ""), "未命名文档父项子项一子项二第二项");
  const source = generateTypst(document, typstOptions);
  assert.ok(source.includes('#list([\n#text("父项")\n\n#list([#text("子项一")], [#text("子项二")])\n], [#text("第二项")])'), source);
});

test("a list item keeps the code, quote and further paragraphs nested in it", () => {
  const document = parseMarkdown(
    "- 第一步\n\n  ```js\n  const a = 1;\n  ```\n\n  > 引用甲\n  > 引用乙\n\n  第二段\n\n- 第二步\n",
    { mode: "a4" },
  );
  const list = document.children[0];
  if (list?.type !== "list") return assert.fail("expected a list");
  assert.deepEqual(list.items[1], [{ type: "text", text: "第二步" }]);
  const item = list.items[0];
  if (Array.isArray(item)) return assert.fail("the first item should carry nested blocks");
  assert.deepEqual(item.runs, [{ type: "text", text: "第一步" }]);
  const text = (block: EditorialNode) => {
    if (block.type === "code") return `code:${block.text}`;
    if (block.type === "paragraph" || block.type === "quote" || block.type === "heading") return `${block.type}:${textFromRuns(block.runs)}`;
    return assert.fail(`unexpected nested block ${block.type}`);
  };
  assert.deepEqual(item.blocks?.map(text), ["code:const a = 1;", "quote:引用甲引用乙", "paragraph:第二段"]);
  // In the Typst source each nested block follows the item text inside the item's content block.
  const source = generateTypst(document, typstOptions);
  const itemStart = source.indexOf('#list([\n#text("第一步")\n\n');
  const itemEnd = source.indexOf('], [#text("第二步")])');
  assert.ok(itemStart >= 0 && itemEnd > itemStart, source);
  const inside = source.slice(itemStart, itemEnd);
  assert.match(inside, /raw\("const a = 1;", block: true\)/);
  assert.match(inside, /#editorial-pull-quote\(\[#text\("引用甲引用乙"\)\]/);
  assert.ok(inside.endsWith('#text("第二段")\n#v(0.25em)\n'), inside);
});

test("an ordered list nested in an unordered one keeps its own numbering", () => {
  const list = parseMarkdown("1. 第一步\n   1. 详细甲\n   2. 详细乙\n2. 第二步\n").children[0];
  if (list?.type !== "list") return assert.fail("expected a list");
  assert.equal(list.ordered, true);
  const item = list.items[0];
  if (Array.isArray(item)) return assert.fail("expected nested blocks");
  const nested = item.blocks?.[0];
  if (nested?.type !== "list") return assert.fail("expected a nested list");
  assert.equal(nested.ordered, true);
  assert.deepEqual(nested.items.map((nestedItem) => textFromRuns(Array.isArray(nestedItem) ? nestedItem : nestedItem.runs)), ["详细甲", "详细乙"]);
});

test("a quote keeps its paragraphs and list items on separate lines and refuses blocks it cannot hold", () => {
  const quote = parseMarkdown("> 第一段 word\n>\n> 第二段 english\n> - 甲项\n").children[0];
  if (quote?.type !== "quote") return assert.fail("expected a quote");
  assert.deepEqual(quote.runs, [{ type: "text", text: "第一段 word\n第二段 english\n甲项" }]);
  assert.throws(() => parseMarkdown("> ```js\n> code\n> ```\n"), /Blockquotes hold text, lists and other quotes, not a code block \(line 1\)/);
  assert.throws(() => parseMarkdown("> | 甲 |\n> | --- |\n> | 1 |\n"), /not a table/);
});

test("the opening H1 leaves the body only when its text is shown as the title", () => {
  const shape = (markdown: string, mode: "a4" | "deck" = "a4") => {
    const document = parseMarkdown(markdown, { mode });
    return { title: document.title, types: document.children.map((node) => node.type) };
  };
  // A heading that differs from the front matter title is a section: it stays in the body.
  assert.deepEqual(shape("---\ntitle: 封面\n---\n\n# 正文章节\n\n正文"), { title: "封面", types: ["heading", "paragraph"] });
  // The same text right after the cover would repeat the title: it is dropped.
  assert.deepEqual(shape("---\ntitle: 封面\n---\n\n# 封面\n\n正文"), { title: "封面", types: ["paragraph"] });
  // Without a front matter title the heading becomes the cover title.
  assert.deepEqual(shape("# 封面\n\n正文"), { title: "封面", types: ["paragraph"] });
  // A heading in the middle of the document is never taken for the title.
  assert.deepEqual(shape("引言\n\n# 第一章\n\n正文"), { title: "未命名文档", types: ["paragraph", "heading", "paragraph"] });
  // A deck has no cover: its opening H1 is the first slide.
  assert.deepEqual(shape("# 封面\n\n## 第一页\n\n正文", "deck"), { title: "封面", types: ["heading", "heading", "paragraph"] });
});

test("a leading rule over prose is a divider, not front matter", () => {
  const document = parseMarkdown("---\n\n第一节内容\n\n---\n\n第二节内容\n");
  assert.deepEqual(document.children.map((node) => node.type), ["divider", "paragraph", "divider", "paragraph"]);
  assert.ok(documentText(document).includes("第一节内容"));
});

test("front matter closes on three or more dashes, and an empty title falls through", () => {
  const dashed = parseMarkdown("---\ntitle: 标题\n----\n\n正文\n");
  assert.equal(dashed.title, "标题");
  assert.deepEqual(dashed.children.map((node) => node.type), ["paragraph"]);
  const empty = parseMarkdown("---\ntitle:\n---\n\n# 真正的标题\n\n正文\n");
  assert.equal(empty.title, "真正的标题");
  assert.deepEqual(empty.children.map((node) => node.type), ["paragraph"]);
  // A lone carriage return separates lines just like CRLF.
  const carriage = parseMarkdown("---\rtitle: 甲\r---\r正文\r");
  assert.equal(carriage.title, "甲");
  assert.deepEqual(carriage.children.map((node) => node.type), ["paragraph"]);
});

test("HTML comments are dropped, and a page-break comment becomes a page break", () => {
  const document = parseMarkdown("第一节\n\n<!-- 草稿备注 -->\n\n<!-- pagebreak -->\n\n第二节\n");
  assert.deepEqual(document.children.map((node) => node.type), ["paragraph", "pagebreak", "paragraph"]);
  assert.throws(() => parseMarkdown("第一节\n\n<!-- pagebreak -->\n\n第二节\n", { mode: "deck" }), /page-break comment cannot be used in a deck document/);
  assert.throws(() => parseMarkdown("- 甲\n\n  <!-- pagebreak -->\n"), /inside a list item/);
});

test("raw HTML is refused with its line instead of being printed as text", () => {
  assert.throws(() => parseMarkdown("正文\n\n<div>块级 HTML</div>\n"), /Raw HTML is not supported \(line 3\): "<div>块级 HTML<\/div>"/);
  assert.throws(() => parseMarkdown("甲 <b>乙</b> 丙\n"), /Raw HTML is not supported \(line 1\): "<b>"/);
  const lineBreak = parseMarkdown("甲<br>乙<br/>丙\n").children[0];
  if (lineBreak?.type !== "paragraph") return assert.fail("expected a paragraph");
  assert.deepEqual(lineBreak.runs, [{ type: "text", text: "甲\n乙\n丙" }]);
});

test("a soft line break is not a space between wide characters", () => {
  const runs = (markdown: string) => {
    const node = parseMarkdown(markdown).children[0];
    if (node?.type !== "paragraph") throw new Error("expected a paragraph");
    return node.runs.map((run) => textFromRuns([run])).filter((text) => text !== "");
  };
  assert.deepEqual(runs("第一行\n第二行\n"), ["第一行第二行"]);
  assert.deepEqual(runs("文字……\n继续“引号”\n"), ["文字……继续“引号”"]);
  // Formatting before the break does not hide the character the decision is made on.
  assert.deepEqual(runs("**粗体**\n后续文字\n"), ["粗体", "后续文字"]);
  // Between Latin words a soft break is still a space.
  assert.deepEqual(runs("第一行 word\n第二行\n"), ["第一行 word 第二行"]);
  assert.deepEqual(runs("first line\nsecond line\n"), ["first line second line"]);
});

test("strikethrough markers stay in the text", () => {
  const node = parseMarkdown("删除~~这些~~字 和 ~单个~ 波浪\n").children[0];
  if (node?.type !== "paragraph") return assert.fail("expected a paragraph");
  assert.equal(textFromRuns(node.runs), "删除~~这些~~字 和 ~单个~ 波浪");
});

test("control characters are refused with their position", () => {
  assert.throws(() => parseMarkdown("甲\n\u000c乙\n"), /control character \(U\+000C\).*line 2/);
  assert.throws(() => parseMarkdown("甲\u0007乙\n"), /U\+0007/);
  // A document that arrives as AST JSON never meets the parser, so the Typst side refuses it too.
  const document = parseMarkdown("正文\n");
  document.children[0] = { id: "paragraph-x", type: "paragraph", runs: [{ type: "text", text: "\u0007" }] };
  assert.throws(() => generateTypst(document, typstOptions), /U\+0007/);
});

test("inline runs are adjacent: no space is inserted between them", () => {
  const source = generateTypst(parseMarkdown("面向 **A4 出版长文**，以及 `code` 的演示。\n"), typstOptions);
  assert.ok(source.includes('#text("面向 ")#strong(text("A4 出版长文"))#text("，以及 ")#raw("code", block: false)#text(" 的演示。")'), source);
  assert.doesNotMatch(source, /\) #(text|strong|emph|raw|link)\(/);
});

test("the document language reaches the typesetter", () => {
  // It used to be dropped on the way: every document was typeset as Chinese.
  assert.ok(generateTypst(parseMarkdown("---\nlanguage: en\n---\n\n正文\n"), typstOptions).includes('language: "en"'));
  // A regional tag is reduced to the ISO 639 code, the only form Typst accepts.
  assert.equal(parseMarkdown("---\nlanguage: zh-CN\n---\n\n正文\n").language, "zh");
  assert.throws(() => parseMarkdown("---\nlanguage: english\n---\n\n正文\n"), /ISO 639/);
});

test("a marginalia opening line with a long run of whitespace parses in linear time", () => {
  // The attribute string used to be captured with a lazy quantifier and a trailing `\s*$`,
  // which rescanned the whitespace once per character: this line took tens of seconds.
  const started = performance.now();
  const document = parseMarkdown(`:::marginalia note="备注"${" ".repeat(200_000)}label="标签"\n正文\n:::\n`);
  const elapsed = performance.now() - started;
  const marginalia = document.children[0];
  if (marginalia?.type !== "marginalia") return assert.fail("expected a marginalia");
  assert.equal(marginalia.label, "标签");
  assert.equal(textFromRuns(marginalia.note), "备注");
  assert.ok(elapsed < 3000, `parsing took ${elapsed.toFixed(0)} ms`);
  // `marginalia` must be a whole word: a longer name is ordinary text.
  assert.equal(parseMarkdown(":::marginaliae note=\"x\"\n\n正文\n").children[0]?.type, "paragraph");
});
