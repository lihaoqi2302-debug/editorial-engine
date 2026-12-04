import { createHash } from "node:crypto";
import MarkdownIt, { type StateBlock } from "markdown-it";
import {
  editorialDocumentSchema,
  editorialNodeSchema,
  textFromRuns,
  type EditorialDocument,
  type EditorialMode,
  type EditorialNode,
  type EditorialTheme,
  type InlineRun,
  type MarginaliaBlock,
} from "@editorial/semantic-schema";

export interface MarkdownParseOptions {
  id?: string;
  mode?: EditorialMode;
  theme?: EditorialTheme;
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
  const marker = /^:::+\s*marginalia(?:\s+(.*?))?\s*$/.exec(state.src.slice(start, state.eMarks[startLine]));
  if (!marker) return false;
  if (silent) return true;
  parseMarginaliaAttributes(marker[1] ?? "");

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
  const attributes = state.push("marginalia_attributes", "", 0);
  attributes.content = marker[1] ?? "";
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

function splitFrontmatter(markdown: string): { frontmatter: Frontmatter; body: string } {
  const normalized = markdown.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
  if (!normalized.startsWith("---\n")) return { frontmatter: {}, body: normalized };
  const end = normalized.indexOf("\n---", 4);
  if (end === -1) return { frontmatter: {}, body: normalized };
  const raw = normalized.slice(4, end);
  const frontmatter: Frontmatter = {};
  for (const line of raw.split("\n")) {
    const match = /^([A-Za-z_][\w-]*)\s*:\s*(.*)$/.exec(line);
    if (!match) continue;
    frontmatter[match[1]] = match[2].trim().replace(/^['"]|['"]$/g, "");
  }
  return { frontmatter, body: normalized.slice(end + 4).replace(/^\n/, "") };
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

function inlineRuns(tokens: MdToken[] | null): InlineRun[] {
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
      case "softbreak":
        appendRun(runs, { type: "text", text: " " });
        break;
      case "hardbreak":
        appendRun(runs, { type: "text", text: "\n" });
        break;
      case "image": {
        const src = String(token.attrGet("src") ?? "");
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
        const inner = inlineRuns(tokens.slice(index + 1, end));
        const text = textFromRuns(inner);
        appendRun(runs, { type: token.type === "strong_open" ? "strong" : "emphasis", text });
        index = end;
        break;
      }
      case "link_open": {
        const end = tokens.findIndex((candidate, candidateIndex) => candidateIndex > index && candidate.type === "link_close");
        if (end === -1) {
          appendRun(runs, { type: "text", text: token.content });
          break;
        }
        const inner = inlineRuns(tokens.slice(index + 1, end));
        appendRun(runs, {
          type: "link",
          text: textFromRuns(inner),
          href: String(token.attrGet("href") ?? ""),
        });
        index = end;
        break;
      }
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

interface ParsedListBlock {
  ordered: boolean;
  start?: number;
  items: InlineRun[][];
}

interface ParsedTableBlock {
  headers: string[];
  rows: string[][];
}

interface ListRangeOptions {
  /**
   * Marginalia lists have no nesting level in the schema. Append sub-list text to the
   * enclosing item instead of dropping it. Top-level lists keep their historical shape.
   */
  flattenNestedItems?: boolean;
}

function parseListRange(tokens: MdToken[], start: number, options: ListRangeOptions = {}): { block: ParsedListBlock; next: number } {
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
        if (options.flattenNestedItems && nestedRuns.length) {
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
      } else if (options.flattenNestedItems) {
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

function parseList(tokens: MdToken[], start: number, id: string): { node: EditorialNode; next: number } {
  const { block, next } = parseListRange(tokens, start);
  return { node: { id, type: "list", ...block }, next };
}

function parseBlockquote(tokens: MdToken[], start: number, id: string): { node: EditorialNode; next: number } {
  const collected: MdToken[] = [];
  let depth = 0;
  let index = start + 1;
  for (; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (token.type === "blockquote_open") depth += 1;
    if (token.type === "blockquote_close") {
      if (depth === 0) break;
      depth -= 1;
    }
    if (token.type === "inline") collected.push(...(token.children ?? []));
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

function parseTable(tokens: MdToken[], start: number, id: string): { node: EditorialNode; next: number } {
  const { block, next } = parseTableRange(tokens, start);
  return { node: { id, type: "table", ...block }, next };
}

function marginaliaImageBlock(inlineTokens: MdToken[]): MarginaliaBlock | null {
  if (inlineTokens.length !== 1 || inlineTokens[0].type !== "image") return null;
  const image = inlineTokens[0];
  const width = image.attrGet("width");
  const title = image.attrGet("title");
  return {
    type: "image",
    src: String(image.attrGet("src") ?? ""),
    alt: image.content,
    ...(width === null || width === undefined ? {} : { width: String(width) }),
    ...(title ? { caption: String(title) } : {}),
  };
}

function parseMarginaliaBlock(tokens: MdToken[], start: number): { block: MarginaliaBlock; next: number } {
  const token = tokens[start];
  const line = (token.map?.[0] ?? start) + 1;
  if (token.type === "paragraph_open") {
    const inline = tokens[start + 1];
    if (inline?.type !== "inline") throw new Error(`Marginalia paragraph is missing inline content (line ${line})`);
    const image = marginaliaImageBlock(inline.children ?? []);
    const block: MarginaliaBlock = image ?? { type: "paragraph", runs: inlineRuns(inline.children ?? null) };
    return { block, next: start + 3 };
  }
  if (token.type === "bullet_list_open" || token.type === "ordered_list_open") {
    const { block, next } = parseListRange(tokens, start, { flattenNestedItems: true });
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

export function parseMarkdown(markdown: string, options: MarkdownParseOptions = {}): EditorialDocument {
  const { frontmatter, body } = splitFrontmatter(markdown);
  const md = new MarkdownIt({ html: false, linkify: true, typographer: false, breaks: false });
  md.block.ruler.before("blockquote", "marginalia", marginaliaBlockRule, { alt: ["paragraph", "reference", "blockquote", "list"] });
  const tokens = md.parse(body, {});
  const children: EditorialNode[] = [];
  let sequence = 0;
  const nextId = (type: string) => `${type}-${String(++sequence).padStart(4, "0")}`;

  let index = 0;
  while (index < tokens.length) {
    const token = tokens[index];
    if (token.type === "heading_open") {
      const inline = tokens[index + 1];
      const depth = Number(token.tag.slice(1)) as 1 | 2 | 3 | 4 | 5 | 6;
      children.push({ id: nextId("heading"), type: "heading", depth, runs: inlineRuns(inline?.children ?? null) });
      index += 3;
      continue;
    }
    if (token.type === "paragraph_open") {
      const inline = tokens[index + 1];
      const inlineTokens = inline?.children ?? [];
      if (inlineTokens.length === 1 && inlineTokens[0].type === "image") {
        const image = inlineTokens[0];
        // `![alt](src "caption")`: the title is the figure caption, as for a marginalia image.
        const title = image.attrGet("title");
        children.push({
          id: nextId("image"),
          type: "image",
          src: String(image.attrGet("src") ?? ""),
          alt: image.content,
          width: image.attrGet("width") === null || image.attrGet("width") === undefined ? undefined : String(image.attrGet("width")),
          ...(title ? { caption: String(title) } : {}),
        });
      } else {
        children.push({ id: nextId("paragraph"), type: "paragraph", runs: inlineRuns(inlineTokens) });
      }
      index += 3;
      continue;
    }
    if (token.type === "marginalia_open") {
      const parsed = parseMarginalia(tokens, index, nextId("marginalia"), md);
      children.push(parsed.node);
      index = parsed.next;
      continue;
    }
    if (token.type === "bullet_list_open" || token.type === "ordered_list_open") {
      const parsed = parseList(tokens, index, nextId("list"));
      children.push(parsed.node);
      index = parsed.next;
      continue;
    }
    if (token.type === "blockquote_open") {
      const parsed = parseBlockquote(tokens, index, nextId("quote"));
      children.push(parsed.node);
      index = parsed.next;
      continue;
    }
    if (token.type === "fence") {
      const lang = token.info.trim().split(/\s+/)[0];
      if (lang === "layout") {
        children.push(parseLayout(token.content, nextId("layout")));
        index += 1;
        continue;
      }
      children.push(
        lang === "diagram"
          ? parseDiagram(token.content, nextId("diagram"))
          : { id: nextId("code"), type: "code", lang: lang || undefined, text: token.content.replace(/\n$/, "") },
      );
      index += 1;
      continue;
    }
    if (token.type === "code_block") {
      children.push({ id: nextId("code"), type: "code", text: token.content.replace(/\n$/, "") });
      index += 1;
      continue;
    }
    if (token.type === "table_open") {
      const parsed = parseTable(tokens, index, nextId("table"));
      children.push(parsed.node);
      index = parsed.next;
      continue;
    }
    if (token.type === "hr") {
      children.push({ id: nextId("divider"), type: "divider" });
      index += 1;
      continue;
    }
    index += 1;
  }

  const firstHeading = children.findIndex((node) => node.type === "heading" && node.depth === 1);
  const headingTitle = firstHeading >= 0 ? textFromRuns((children[firstHeading] as Extract<EditorialNode, { type: "heading" }>).runs) : undefined;
  if (firstHeading >= 0) children.splice(firstHeading, 1);

  const occurrences = new Map<string, number>();
  for (const node of children) {
    const { id: temporaryId, ...semanticNode } = node;
    const fingerprint = createHash("sha256").update(JSON.stringify(semanticNode)).digest("hex").slice(0, 12);
    const baseId = `${node.type}-${fingerprint}`;
    const occurrence = (occurrences.get(baseId) ?? 0) + 1;
    occurrences.set(baseId, occurrence);
    node.id = occurrence === 1 ? baseId : `${baseId}-${occurrence}`;
  }

  const document = {
    id: options.id ?? `doc-${createHash("sha256").update(markdown).digest("hex").slice(0, 12)}`,
    title: options.title ?? frontmatter.title ?? headingTitle ?? "未命名文档",
    subtitle: frontmatter.subtitle,
    author: options.author ?? frontmatter.author,
    mode: options.mode ?? frontmatter.mode ?? "a4",
    theme: options.theme ?? frontmatter.theme ?? "paper",
    language: frontmatter.language ?? "zh",
    children,
  };
  return editorialDocumentSchema.parse(document);
}
