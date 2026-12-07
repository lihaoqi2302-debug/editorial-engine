import { createHash } from "node:crypto";
import MarkdownIt, { type StateBlock } from "markdown-it";
import {
  editorialDocumentSchema,
  editorialNodeSchema,
  editorialSectionRoleSchema,
  textFromRuns,
  type EditorialDocument,
  type EditorialMode,
  type EditorialNode,
  type EditorialTheme,
  type EditorialTemplate,
  type InlineRun,
  type ListItem,
  type MarginaliaBlock,
} from "@editorial/semantic-schema";

export interface MarkdownParseOptions {
  id?: string;
  mode?: EditorialMode;
  theme?: EditorialTheme;
  template?: EditorialTemplate;
  title?: string;
  author?: string;
}

interface Frontmatter {
  [key: string]: string;
}

type MdToken = ReturnType<InstanceType<typeof MarkdownIt>["parse"]>[number];

interface MarginaliaAttributes {
  note?: string;
  label?: string;
}

function parseMarginaliaAttributes(source: string): MarginaliaAttributes {
  const attributes: MarginaliaAttributes = {};
  const pattern = /(?:^|\s+)(note|label)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s]+))/gy;
  let end = 0;
  for (let match = pattern.exec(source); match; match = pattern.exec(source)) {
    attributes[match[1] as "note" | "label"] = match[2] ?? match[3] ?? match[4];
    end = pattern.lastIndex;
  }
  if (source.slice(end).trim()) throw new Error(`Invalid marginalia attributes: ${source.slice(end).trim()}`);
  if (attributes.note === undefined || !attributes.note.trim()) {
    throw new Error("Marginalia requires a non-empty note attribute");
  }
  if (attributes.label !== undefined && !attributes.label.trim()) {
    throw new Error("Marginalia label must not be empty");
  }
  return attributes;
}

function marginaliaBlockRule(state: StateBlock, startLine: number, endLine: number, silent: boolean): boolean {
  if (state.sCount[startLine] - state.blkIndent >= 4) return false;
  const start = state.bMarks[startLine] + state.tShift[startLine];
  const line = state.src.slice(start, state.eMarks[startLine]);
  const marker = /^:::+\s*marginalia(?=\s|$)/.exec(line);
  if (!marker) return false;
  if (silent) return true;
  // Everything after the marker is the attribute string. It must not be matched with a lazy
  // `.*?` followed by `\s*$`: that rescans the trailing whitespace once per character, so a
  // single long line takes quadratic time and blocks the event loop.
  const attributes = line.slice(marker[0].length).trim();
  parseMarginaliaAttributes(attributes);

  let nextLine = startLine + 1;
  while (nextLine < endLine) {
    const lineStart = state.bMarks[nextLine] + state.tShift[nextLine];
    const line = state.src.slice(lineStart, state.eMarks[nextLine]);
    if (/^:::+\s*$/.test(line)) break;
    if (/^:::+\s*marginalia(?:\s|$)/.test(line)) {
      throw new Error(`Marginalia containers cannot be nested (line ${nextLine + 1})`);
    }
    nextLine += 1;
  }
  if (nextLine >= endLine) throw new Error(`Unclosed marginalia container at line ${startLine + 1}`);

  const open = state.push("marginalia_open", "div", 1);
  open.map = [startLine, nextLine + 1];
  const attributesToken = state.push("marginalia_attributes", "", 0);
  attributesToken.content = attributes;
  const previousParent = state.parentType;
  const previousMax = state.lineMax;
  state.parentType = "paragraph";
  state.lineMax = nextLine;
  state.md.block.tokenize(state, startLine + 1, nextLine);
  state.lineMax = previousMax;
  state.parentType = previousParent;
  state.push("marginalia_close", "div", -1);
  state.line = nextLine + 1;
  return true;
}

const FRONTMATTER_ENTRY = /^([A-Za-z_][\w-]*)\s*:\s*(.*)$/;

function splitFrontmatter(markdown: string): { frontmatter: Frontmatter; body: string; lineOffset: number } {
  const normalized = markdown.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const plain = { frontmatter: {} as Frontmatter, body: normalized, lineOffset: 0 };
  if (!/^---[ \t]*\n/.test(normalized)) return plain;
  const lines = normalized.split("\n");
  const closing = lines.findIndex((line, index) => index > 0 && /^(-{3,}|\.{3})[ \t]*$/.test(line));
  if (closing === -1) return plain;
  const raw = lines.slice(1, closing);
  // A document that merely opens with a rule (`---` over prose) is not front matter. Reading it
  // as one would silently discard everything up to the next rule.
  const first = raw.find((line) => line.trim() !== "");
  if (first === undefined || !FRONTMATTER_ENTRY.test(first)) return plain;
  const frontmatter: Frontmatter = {};
  for (const line of raw) {
    const match = FRONTMATTER_ENTRY.exec(line);
    if (!match) continue;
    const value = match[2].trim().replace(/^['"]|['"]$/g, "");
    // An empty `title:` is a placeholder, not a title: fall through to the next source.
    if (value) frontmatter[match[1]] = value;
  }
  const body = lines.slice(closing + 1).join("\n");
  return { frontmatter, body: body.replace(/^\n/, ""), lineOffset: closing + 1 + Number(body.startsWith("\n")) };
}

/**
 * Control characters cannot be rendered: Typst has no escape for them and would print the JSON
 * escape (`\f`, `\u0007`) as visible text. Fail with the position instead.
 */
const CONTROL_CHARACTER = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/;

export function assertRenderableText(text: string): void {
  const match = CONTROL_CHARACTER.exec(text);
  if (!match) return;
  const line = text.slice(0, match.index).split("\n").length;
  const code = `U+${match[0].codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}`;
  throw new Error(`Text contains a control character (${code}) that cannot be rendered, at line ${line}; remove it`);
}

/**
 * East Asian wide and fullwidth characters (JavaScript regexps have no East_Asian_Width
 * property, so this is spelled out): a soft line break between two of them is not a space.
 */
const WIDE_CHARACTER = /^(?:[\u1100-\u115F\u2E80-\u303E\u3041-\u33FF\u3400-\u4DBF\u4E00-\u9FFF\uA000-\uA4CF\uA960-\uA97F\uAC00-\uD7FF\uF900-\uFAFF\uFE10-\uFE19\uFE30-\uFE6F\uFF00-\uFF60\uFFE0-\uFFE6]|\u{20000}-\u{3FFFD})$/u;
/** Ambiguous-width punctuation that Chinese text sets full-width (ellipsis, dash, curly quotes). */
const CJK_PUNCTUATION = /^[\u2013\u2014\u2018\u2019\u201C\u201D\u2026\u00B7]$/u;
const OPENING_MARKERS = new Set(["strong_open", "em_open", "link_open", "s_open"]);
const HTML_COMMENT = /<!--[\s\S]*?-->/g;
const COMMENT_ONLY = /^<!--[\s\S]*?-->$/;
const HTML_LINE_BREAK = /^<br\s*\/?>$/i;
const PAGEBREAK_COMMENT = /^<!--\s*(?:pagebreak|page-break|page break|newpage|new page)\s*-->$/i;

const EDITORIAL_ROLE_COMMENT = /^<!--[ \t]*editorial-role[ \t]*:[ \t]*([^<>\r\n]*?)[ \t]*-->$/i;

function leadingCharacter(value: string): string | undefined {
  return Array.from(value.trimStart())[0];
}

function trailingCharacter(value: string): string | undefined {
  return Array.from(value.trimEnd()).at(-1);
}

/** The character a soft line break is followed by, looking past inline opening markers. */
function characterAfter(tokens: MdToken[], index: number): string | undefined {
  let cursor = index + 1;
  while (cursor < tokens.length && OPENING_MARKERS.has(tokens[cursor].type)) cursor += 1;
  const next = tokens[cursor];
  if (!next || next.type === "image" || !next.content) return undefined;
  return leadingCharacter(next.content);
}

/**
 * The character a soft line break follows: the end of the previous run that has text. markdown-it
 * flushes an empty text token before the break, so empty runs are looked past.
 */
function characterBefore(runs: InlineRun[]): string | undefined {
  const previous = runs.findLast((run) => run.type !== "text" || run.text !== "");
  if (!previous || previous.type === "image" || !previous.text) return undefined;
  return trailingCharacter(previous.text);
}

function rawHtmlError(html: string, line: number | undefined): Error {
  const where = line === undefined ? "" : ` (line ${line})`;
  return new Error(
    `Raw HTML is not supported${where}: ${JSON.stringify(html.slice(0, 40))}. Use Markdown syntax, or put markup in a code span or a fenced block.`,
  );
}

function appendRun(runs: InlineRun[], run: InlineRun): void {
  const previous = runs.at(-1);
  if (run.type === "text" && previous?.type === "text") {
    previous.text += run.text;
    return;
  }
  runs.push(run);
}

function findClosingIndex(tokens: MdToken[], start: number, closeType: string): number {
  let depth = 0;
  for (let index = start; index < tokens.length; index += 1) {
    if (tokens[index].type === closeType) {
      if (depth === 0) return index;
      depth -= 1;
    }
    if (tokens[index].type === (closeType === "strong_close" ? "strong_open" : "em_open")) depth += 1;
  }
  return -1;
}

function wrapInlineText(
  runs: InlineRun[],
  content: InlineRun[],
  textRun: (text: string) => InlineRun,
  imageRun: (image: Extract<InlineRun, { type: "image" }>) => InlineRun = (image) => image,
): void {
  let text = "";
  for (const run of content) {
    if (run.type === "image") {
      if (text) appendRun(runs, textRun(text));
      appendRun(runs, imageRun(run));
      text = "";
    } else {
      text += run.text;
    }
  }
  if (text || content.length === 0) appendRun(runs, textRun(text));
}

function imageSource(token: MdToken): string {
  const source = String(token.attrGet("src") ?? "");
  if (/^[a-z][a-z0-9+.-]*:/i.test(source) || source.startsWith("//")) return source;
  try {
    // markdown-it normalizes URLs. Local assets still need their filesystem spelling.
    return decodeURIComponent(source);
  } catch {
    return source;
  }
}

function inlineRuns(tokens: MdToken[] | null, line?: number): InlineRun[] {
  if (!tokens?.length) return [];
  const runs: InlineRun[] = [];
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    switch (token.type) {
      case "text":
        appendRun(runs, { type: "text", text: token.content });
        break;
      case "code_inline":
        appendRun(runs, { type: "code", text: token.content });
        break;
      case "softbreak": {
        // A soft break is a space, except between two wide (CJK) characters, where the source
        // line break is only hard wrapping and a space would show in the output.
        const before = characterBefore(runs);
        const after = characterAfter(tokens, index);
        const closesCjk = (character: string | undefined) => character !== undefined
          && (WIDE_CHARACTER.test(character) || CJK_PUNCTUATION.test(character));
        if (before && after && (WIDE_CHARACTER.test(before) || WIDE_CHARACTER.test(after)) && closesCjk(before) && closesCjk(after)) break;
        appendRun(runs, { type: "text", text: " " });
        break;
      }
      case "hardbreak":
        appendRun(runs, { type: "text", text: "\n" });
        break;
      case "image": {
        const src = imageSource(token);
        const widthAttr = token.attrGet("width");
        const width = widthAttr === null || widthAttr === undefined ? undefined : String(widthAttr);
        appendRun(runs, { type: "image", src, alt: token.content, width });
        break;
      }
      case "strong_open":
      case "em_open": {
        const closeType = token.type === "strong_open" ? "strong_close" : "em_close";
        const end = findClosingIndex(tokens, index + 1, closeType);
        if (end === -1) {
          appendRun(runs, { type: "text", text: token.markup });
          break;
        }
        const inner = inlineRuns(tokens.slice(index + 1, end), line);
        const type = token.type === "strong_open" ? "strong" : "emphasis";
        wrapInlineText(runs, inner, (text) => ({ type, text }));
        index = end;
        break;
      }
      case "link_open": {
        const end = tokens.findIndex((candidate, candidateIndex) => candidateIndex > index && candidate.type === "link_close");
        if (end === -1) {
          appendRun(runs, { type: "text", text: token.content });
          break;
        }
        const inner = inlineRuns(tokens.slice(index + 1, end), line);
        const href = String(token.attrGet("href") ?? "");
        wrapInlineText(runs, inner, (text) => ({ type: "link", text, href }), (image) => ({ ...image, href }));
        index = end;
        break;
      }
      case "html_inline": {
        const html = token.content.trim();
        // A comment is not content, and `<br>` is the one tag with an exact Markdown meaning.
        if (COMMENT_ONLY.test(html)) break;
        if (HTML_LINE_BREAK.test(html)) {
          appendRun(runs, { type: "text", text: "\n" });
          break;
        }
        throw rawHtmlError(html, line);
      }
      case "s_open":
      case "s_close":
        // Strikethrough has no run type; keep its markers rather than silently dropping them.
        appendRun(runs, { type: "text", text: token.markup || "~~" });
        break;
      default:
        if (token.content) appendRun(runs, { type: "text", text: token.content });
        break;
    }
  }
  return runs;
}

function plainInline(tokens: MdToken[] | null): string {
  return textFromRuns(inlineRuns(tokens));
}

function parseDiagram(content: string, id: string): EditorialNode {
  let raw: unknown;
  try {
    raw = JSON.parse(content);
  } catch (error) {
    throw new Error(`Invalid diagram JSON: ${(error as Error).message}`);
  }
  if (!raw || typeof raw !== "object") throw new Error("Diagram JSON must be an object");
  const value = raw as Record<string, unknown>;
  return editorialNodeSchema.parse({
    id,
    type: "diagram",
    kind: value.kind ?? "flow",
    title: value.title,
    src: value.src,
    nodes: value.nodes,
    edges: value.edges,
    layers: value.layers,
    events: value.events,
    items: value.items,
    labels: value.labels,
    values: value.values,
    unit: value.unit,
    metrics: value.metrics,
    caption: value.caption,
  });
}

const LAYOUT_NODE_TYPES = new Set(["advanced-image", "feature-spread", "thesis-page", "cross-grid"]);

function parseLayout(content: string, id: string): EditorialNode {
  let raw: unknown;
  try {
    raw = JSON.parse(content);
  } catch (error) {
    throw new Error(`Invalid layout JSON: ${(error as Error).message}`);
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("Layout JSON must be an object");
  const value = raw as Record<string, unknown>;
  if (typeof value.type !== "string" || !LAYOUT_NODE_TYPES.has(value.type)) {
    throw new Error(`Layout type must be one of: ${[...LAYOUT_NODE_TYPES].join(", ")}`);
  }
  return editorialNodeSchema.parse({ ...value, id });
}

interface ParsedTableBlock {
  headers: string[];
  rows: string[][];
}

function parseTableRange(tokens: MdToken[], start: number): { block: ParsedTableBlock; next: number } {
  const headers: string[] = [];
  const rows: string[][] = [];
  let inHeader = false;
  let currentRow: string[] = [];
  let index = start + 1;
  for (; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (token.type === "table_close") break;
    if (token.type === "thead_open") inHeader = true;
    if (token.type === "thead_close") inHeader = false;
    if (token.type === "tr_open") currentRow = [];
    if ((token.type === "th_open" || token.type === "td_open") && tokens[index + 1]?.type === "inline") {
      currentRow.push(plainInline(tokens[index + 1].children));
    }
    if (token.type === "tr_close") {
      if (inHeader) headers.push(...currentRow);
      else rows.push(currentRow);
    }
  }
  return { block: { headers, rows }, next: index + 1 };
}

function marginaliaImageBlock(inlineTokens: MdToken[]): MarginaliaBlock | null {
  if (inlineTokens.length !== 1 || inlineTokens[0].type !== "image") return null;
  const image = inlineTokens[0];
  const width = image.attrGet("width");
  const title = image.attrGet("title");
  return {
    type: "image",
    src: imageSource(image),
    alt: image.content,
    ...(width === null || width === undefined ? {} : { width: String(width) }),
    ...(title ? { caption: String(title) } : {}),
  };
}

/** Marginalia lists have no nesting level in the schema: sub-list text is appended to its item. */
function parseFlatList(tokens: MdToken[], start: number): { block: { ordered: boolean; start?: number; items: InlineRun[][] }; next: number } {
  const ordered = tokens[start].type === "ordered_list_open";
  const rawStart = ordered ? Number(tokens[start].attrGet("start") ?? 1) : 1;
  const listStart = Number.isInteger(rawStart) && rawStart > 1 ? rawStart : undefined;
  const items: InlineRun[][] = [];
  let itemDepth = 0;
  let current: MdToken[] | null = null;
  let nestedRuns: InlineRun[] = [];
  let index = start + 1;
  for (; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (token.type === "list_item_open") {
      if (itemDepth === 0) {
        current = [];
        nestedRuns = [];
      }
      itemDepth += 1;
      continue;
    }
    if (token.type === "list_item_close") {
      itemDepth -= 1;
      if (itemDepth === 0 && current) {
        const runs = inlineRuns(current);
        if (nestedRuns.length) {
          if (runs.length) runs.push({ type: "text", text: " " });
          runs.push(...nestedRuns);
        }
        items.push(runs);
        current = null;
        nestedRuns = [];
      }
      continue;
    }
    if ((token.type === "bullet_list_close" || token.type === "ordered_list_close") && itemDepth === 0) break;
    if (current && token.type === "inline") {
      if (itemDepth === 1) {
        current.push(...(token.children ?? []));
      } else {
        const runs = inlineRuns(token.children ?? null);
        if (runs.length) {
          if (nestedRuns.length) nestedRuns.push({ type: "text", text: " " });
          nestedRuns.push(...runs);
        }
      }
    }
  }
  return {
    block: { ordered, ...(listStart !== undefined ? { start: listStart } : {}), items },
    next: index + 1,
  };
}

function parseMarginaliaBlock(tokens: MdToken[], start: number): { block: MarginaliaBlock; next: number } {
  const token = tokens[start];
  const line = (token.map?.[0] ?? start) + 1;
  if (token.type === "paragraph_open") {
    const inline = tokens[start + 1];
    if (inline?.type !== "inline") throw new Error(`Marginalia paragraph is missing inline content (line ${line})`);
    const image = marginaliaImageBlock(inline.children ?? []);
    const block: MarginaliaBlock = image ?? { type: "paragraph", runs: inlineRuns(inline.children ?? null, line) };
    return { block, next: start + 3 };
  }
  if (token.type === "bullet_list_open" || token.type === "ordered_list_open") {
    const { block, next } = parseFlatList(tokens, start);
    return { block: { type: "list", ...block }, next };
  }
  if (token.type === "table_open") {
    const { block, next } = parseTableRange(tokens, start);
    return { block: { type: "table", ...block }, next };
  }
  if (token.type === "heading_open") {
    throw new Error(`Marginalia body does not support headings; use a paragraph instead (line ${line})`);
  }
  if (token.type === "fence" || token.type === "code_block") {
    throw new Error(`Marginalia body does not support code blocks (line ${line})`);
  }
  if (token.type === "blockquote_open") {
    throw new Error(`Marginalia body does not support blockquotes (line ${line})`);
  }
  if (token.type === "marginalia_open") {
    throw new Error(`Marginalia containers cannot be nested (line ${line})`);
  }
  if (token.type === "hr") {
    throw new Error(`Marginalia body does not support dividers (line ${line})`);
  }
  throw new Error(`Unsupported marginalia body block "${token.type}" (line ${line})`);
}

function parseMarginalia(tokens: MdToken[], start: number, id: string, md: InstanceType<typeof MarkdownIt>): { node: EditorialNode; next: number } {
  const attributes = parseMarginaliaAttributes(tokens[start + 1]?.content ?? "");
  const body: MarginaliaBlock[] = [];
  let index = start + 2;
  while (index < tokens.length && tokens[index].type !== "marginalia_close") {
    const parsed = parseMarginaliaBlock(tokens, index);
    body.push(parsed.block);
    index = parsed.next;
  }
  const note = inlineRuns(md.parseInline(attributes.note ?? "", {})[0]?.children ?? null);
  if (!body.length) throw new Error("Marginalia requires at least one body block");
  if (!textFromRuns(note).trim()) throw new Error("Marginalia note must contain text");
  return {
    node: { id, type: "marginalia", body, note, label: attributes.label },
    next: index + 1,
  };
}

interface ParseContext {
  md: InstanceType<typeof MarkdownIt>;
  mode: EditorialMode;
  lineOffset: number;
  nextId: (type: string) => string;
}

/** One block starting at `index`: its node (absent for a dropped comment), and where it ends. */
interface ParsedBlock {
  node?: EditorialNode;
  next: number;
  sourceEnd?: number;
}

const BLOCKQUOTE_UNSUPPORTED = new Map<string, string>([
  ["fence", "a code block"],
  ["code_block", "a code block"],
  ["table_open", "a table"],
  ["marginalia_open", "a marginalia container"],
]);

/** Text-bearing blocks of a blockquote, one line each. */
function parseBlockquote(tokens: MdToken[], start: number, id: string): { node: EditorialNode; next: number } {
  const collected: MdToken[] = [];
  const lineBreak = { type: "hardbreak" } as MdToken;
  let depth = 0;
  // Set after any block boundary, so the next text starts on a new line instead of being glued
  // to the previous paragraph.
  let boundary = false;
  let index = start + 1;
  for (; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (token.type === "blockquote_close" && depth === 0) break;
    if (token.type === "blockquote_open") depth += 1;
    const unsupported = BLOCKQUOTE_UNSUPPORTED.get(token.type);
    if (unsupported) {
      throw new Error(`Blockquotes hold text, lists and other quotes, not ${unsupported} (line ${(token.map?.[0] ?? start) + 1})`);
    }
    if (token.type === "paragraph_open" || token.type === "heading_open" || token.type === "list_item_open" || token.type === "blockquote_open" || token.type === "blockquote_close") {
      boundary = true;
    }
    if (token.type === "inline") {
      if (collected.length && boundary) collected.push(lineBreak);
      collected.push(...(token.children ?? []));
      boundary = false;
    }
  }
  const runs = inlineRuns(collected);
  const text = textFromRuns(runs);
  const attributionMatch = /^(.*)\n(?:—|--|By\s)\s*(.+)$/.exec(text);
  return {
    node: {
      id,
      type: "quote",
      runs: attributionMatch ? [{ type: "text", text: attributionMatch[1] }] : runs,
      attribution: attributionMatch?.[2],
    },
    next: index + 1,
  };
}

/**
 * A list item's own paragraph, then whatever is nested in it: a sub-list, further paragraphs,
 * code, quotes. An item with nothing nested keeps the bare-runs shape.
 */
function listItemNode(content: Array<MdToken[] | EditorialNode>, line: number | undefined): ListItem {
  const runs: InlineRun[] = [];
  const blocks: EditorialNode[] = [];
  let ownParagraph = false;
  for (const entry of content) {
    if (!Array.isArray(entry)) {
      blocks.push(entry);
    } else if (!ownParagraph) {
      runs.push(...inlineRuns(entry, line));
      ownParagraph = true;
    } else {
      blocks.push({ id: "", type: "paragraph", runs: inlineRuns(entry, line) });
    }
  }
  return blocks.length === 0 ? runs : { runs, blocks };
}

function parseList(tokens: MdToken[], start: number, ctx: ParseContext): { node: EditorialNode; next: number } {
  const ordered = tokens[start].type === "ordered_list_open";
  const rawStart = ordered ? Number(tokens[start].attrGet("start") ?? 1) : 1;
  const listStart = Number.isInteger(rawStart) && rawStart > 1 ? rawStart : undefined;
  const items: ListItem[] = [];
  let content: Array<MdToken[] | EditorialNode> | null = null;
  let line: number | undefined;
  let index = start + 1;
  for (; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (token.type === "list_item_open") {
      content = [];
      line = (token.map?.[0] ?? 0) + 1;
      continue;
    }
    if (token.type === "list_item_close") {
      if (content) items.push(listItemNode(content, line));
      content = null;
      continue;
    }
    if (token.type === "bullet_list_close" || token.type === "ordered_list_close") break;
    if (token.type === "paragraph_open") {
      // Loose lists wrap item text in paragraphs; tight lists carry a bare inline token.
      const inline = tokens[index + 1];
      if (content && inline?.type === "inline") content.push(inline.children ?? []);
      index += 2;
      continue;
    }
    if (token.type === "inline") {
      if (content) content.push(token.children ?? []);
      continue;
    }
    if (content) {
      const parsed = blockAt(tokens, index, ctx, true);
      if (parsed) {
        if (parsed.node) content.push(parsed.node);
        index = parsed.next - 1;
      }
    }
  }
  return {
    node: { id: ctx.nextId("list"), type: "list", ordered, ...(listStart !== undefined ? { start: listStart } : {}), items },
    next: index + 1,
  };
}

/**
 * Parses the block at `index`. `nested` marks a block inside a list item, where page-level
 * constructs (marginalia, layout nodes, page breaks) have no place. Unknown tokens return
 * undefined so the caller can step over them.
 */
function blockAt(tokens: MdToken[], index: number, ctx: ParseContext, nested: boolean): ParsedBlock | undefined {
  const token = tokens[index];
  const line = (token.map?.[0] ?? index) + 1;
  switch (token.type) {
    case "heading_open": {
      const inline = tokens[index + 1];
      const depth = Number(token.tag.slice(1)) as 1 | 2 | 3 | 4 | 5 | 6;
      return { node: { id: ctx.nextId("heading"), type: "heading", depth, runs: inlineRuns(inline?.children ?? null, line) }, next: index + 3 };
    }
    case "paragraph_open": {
      const inline = tokens[index + 1];
      const inlineTokens = inline?.children ?? [];
      if (inlineTokens.length === 1 && inlineTokens[0].type === "image") {
        const image = inlineTokens[0];
        // `![alt](src "caption")`: the title is the figure caption, as for a marginalia image.
        const title = image.attrGet("title");
        return {
          node: {
            id: ctx.nextId("image"),
            type: "image",
            src: imageSource(image),
            alt: image.content,
            width: image.attrGet("width") === null || image.attrGet("width") === undefined ? undefined : String(image.attrGet("width")),
            ...(title ? { caption: String(title) } : {}),
          },
          next: index + 3,
        };
      }
      return { node: { id: ctx.nextId("paragraph"), type: "paragraph", runs: inlineRuns(inlineTokens, line) }, next: index + 3 };
    }
    case "html_block": {
      const remainder = token.content.replace(HTML_COMMENT, "").trim();
      // Ordinary comments disappear. Reserved comments may describe a role or page break.
      if (remainder) throw rawHtmlError(remainder, line);
      const roleComment = EDITORIAL_ROLE_COMMENT.exec(token.content.trim());
      if (roleComment) {
        const sourceLine = line + ctx.lineOffset;
        const role = editorialSectionRoleSchema.safeParse(roleComment[1]);
        if (!role.success) throw new Error(`Unknown editorial role "${roleComment[1]}" (line ${sourceLine})`);
        const nextToken = tokens[index + 1];
        if (nested || ctx.mode !== "a4" || nextToken?.type !== "heading_open" || nextToken.tag === "h1") {
          throw new Error(`An editorial-role comment must precede a top-level A4 section heading (H2–H6) (line ${sourceLine})`);
        }
        const heading = blockAt(tokens, index + 1, ctx, false);
        if (heading?.node?.type === "heading") {
          heading.node.sectionRole = role.data;
          return { ...heading, sourceEnd: nextToken.map?.[1] };
        }
      }
      if (!PAGEBREAK_COMMENT.test(token.content.trim())) return { next: index + 1 };
      if (nested || ctx.mode === "deck") {
        throw new Error(`A page-break comment cannot be used ${nested ? "inside a list item" : "in a deck document; a heading starts a new slide"} (line ${line})`);
      }
      return { node: { id: ctx.nextId("pagebreak"), type: "pagebreak" }, next: index + 1 };
    }
    case "marginalia_open":
      if (nested) throw new Error(`Marginalia containers are not supported inside list items (line ${line})`);
      return { ...parseMarginalia(tokens, index, ctx.nextId("marginalia"), ctx.md) };
    case "bullet_list_open":
    case "ordered_list_open":
      return parseList(tokens, index, ctx);
    case "blockquote_open":
      return parseBlockquote(tokens, index, ctx.nextId("quote"));
    case "fence": {
      const lang = token.info.trim().split(/\s+/)[0];
      if (lang === "layout") {
        if (nested) throw new Error(`Layout blocks are page-level and not supported inside list items (line ${line})`);
        return { node: parseLayout(token.content, ctx.nextId("layout")), next: index + 1 };
      }
      return {
        node: lang === "diagram"
          ? parseDiagram(token.content, ctx.nextId("diagram"))
          : { id: ctx.nextId("code"), type: "code", lang: lang || undefined, text: token.content.replace(/\n$/, "") },
        next: index + 1,
      };
    }
    case "code_block":
      return { node: { id: ctx.nextId("code"), type: "code", text: token.content.replace(/\n$/, "") }, next: index + 1 };
    case "table_open": {
      const { block, next } = parseTableRange(tokens, index);
      return { node: { id: ctx.nextId("table"), type: "table", ...block }, next };
    }
    case "hr":
      return { node: { id: ctx.nextId("divider"), type: "divider" }, next: index + 1 };
    default:
      return undefined;
  }
}

/** Content-hash IDs for every node, nested blocks included. Bare temporary ids are replaced. */
function assignIds(nodes: EditorialNode[]): void {
  const occurrences = new Map<string, number>();
  const visit = (node: EditorialNode): void => {
    if (node.type === "list") {
      for (const item of node.items) {
        if (!Array.isArray(item) && item.blocks) item.blocks.forEach(visit);
      }
    }
    const { id: _temporaryId, ...semanticNode } = node;
    const fingerprint = createHash("sha256").update(JSON.stringify(semanticNode)).digest("hex").slice(0, 12);
    const baseId = `${node.type}-${fingerprint}`;
    const occurrence = (occurrences.get(baseId) ?? 0) + 1;
    occurrences.set(baseId, occurrence);
    node.id = occurrence === 1 ? baseId : `${baseId}-${occurrence}`;
  };
  nodes.forEach(visit);
}

export type SourceLines = [first: number, last: number];

export function parseMarkdown(markdown: string, options: MarkdownParseOptions = {}): EditorialDocument {
  return parseMarkdownWithSources(markdown, options).document;
}

/** Maps top-level editable nodes to inclusive, one-based lines in the imported Markdown. */
export function parseMarkdownWithSources(markdown: string, options: MarkdownParseOptions = {}) {
  assertRenderableText(markdown);
  const { frontmatter, body, lineOffset } = splitFrontmatter(markdown);
  const md = new MarkdownIt({ html: true, linkify: true, typographer: false, breaks: false });
  md.block.ruler.before("blockquote", "marginalia", marginaliaBlockRule, { alt: ["paragraph", "reference", "blockquote", "list"] });
  const tokens = md.parse(body, {});
  let sequence = 0;
  const mode = options.mode ?? frontmatter.mode ?? "a4";
  const ctx: ParseContext = {
    md,
    lineOffset,
    mode: (["a4", "deck"] as const).find((candidate) => candidate === mode) ?? "a4",
    nextId: (type: string) => `${type}-${String(++sequence).padStart(4, "0")}`,
  };
  const children: EditorialNode[] = [];
  const lines = new Map<EditorialNode, SourceLines>();
  let index = 0;
  while (index < tokens.length) {
    const parsed = blockAt(tokens, index, ctx, false);
    if (!parsed) {
      index += 1;
      continue;
    }
    if (parsed.node) {
      children.push(parsed.node);
      const range = tokens[index].map;
      if (range) lines.set(parsed.node, [range[0] + lineOffset + 1, (parsed.sourceEnd ?? range[1]) + lineOffset]);
    }
    index = parsed.next;
  }

  // The opening H1 is the document title whenever nothing outranks it, and in A4 it is then
  // shown on the cover. It only leaves the body when the cover (or nothing, in a deck) would
  // show it: a heading that differs from the front matter title is a section, not a duplicate.
  const leading = children[0];
  const leadingHeading = leading?.type === "heading" && leading.depth === 1 ? leading : undefined;
  const explicitTitle = options.title ?? frontmatter.title;
  const leadingTitle = leadingHeading ? textFromRuns(leadingHeading.runs) : undefined;
  const duplicatesTitle = explicitTitle !== undefined && leadingTitle !== undefined && explicitTitle.trim() === leadingTitle.trim();
  if (leadingHeading && mode !== "deck" && (explicitTitle === undefined || duplicatesTitle)) children.shift();

  assignIds(children);

  const document = {
    id: options.id ?? `doc-${createHash("sha256").update(markdown).digest("hex").slice(0, 12)}`,
    title: explicitTitle ?? leadingTitle ?? "未命名文档",
    subtitle: frontmatter.subtitle,
    author: options.author ?? frontmatter.author,
    mode,
    theme: options.theme ?? frontmatter.theme ?? "paper",
    ...((options.template ?? frontmatter.template) ? { template: options.template ?? frontmatter.template } : {}),
    // A regional tag such as `zh-CN` is reduced to its language: Typst takes ISO 639 codes only.
    language: (frontmatter.language ?? "zh").split("-")[0].trim(),
    children,
  };
  const sources: Record<string, SourceLines> = {};
  for (const node of children) {
    const range = lines.get(node);
    if (range) sources[node.id] = range;
  }
  return { document: editorialDocumentSchema.parse(document), sources };
}
