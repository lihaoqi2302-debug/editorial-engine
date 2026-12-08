import { CETZ_IMPORT, renderCetzFlow } from "@editorial/charts";
import {
  listItemBlocks,
  listItemRuns,
  nodeText,
  type EditorialDocument,
  type EditorialNode,
  type InlineRun,
  type ListItem,
  type MarginaliaBlock,
} from "@editorial/semantic-schema";
import { assertRenderableText } from "./markdown.ts";
import { planKnowledgeBook, planProfessional, proLabels } from "./templates.ts";

export interface TypstRenderOptions {
  tokensPath: string;
  primitivesPath: string;
  resolveImage: (src: string) => string;
  resolveDiagram: (node: Extract<EditorialNode, { type: "diagram" }>) => string;
  deckLayout?: DeckLayout;
  deckSlides?: number[];
  reportNodeId?: string;
  bookArtwork?: boolean;
  inlineCodeBudget?: number;
};

/**
 * A Typst string literal. Typst only knows `\\ \" \n \r \t \u{..}`: any other JSON escape
 * (`\b`, `\f`, `\u0007`) comes out as a visible backslash, so such text is refused here. This
 * also guards documents that arrive as AST JSON and never passed through the Markdown parser.
 */
function typstString(value: string): string {
  assertRenderableText(value);
  return JSON.stringify(value);
}

function typstText(value: string): string {
  return `text(${typstString(value)})`;
}

function typstLength(value: string): string {
  if (!/^\d+(?:\.\d+)?(?:%|mm|cm|pt)$/.test(value)) {
    throw new Error(`Invalid length: ${value}`);
  }
  return value;
}

const ADVANCED_LAYOUT_TYPES = new Set<string>(["advanced-image", "feature-spread", "thesis-page", "cross-grid"]);

type AdvancedLayoutNode = Extract<EditorialNode, { type: "advanced-image" | "feature-spread" | "thesis-page" | "cross-grid" }>;

function isAdvancedLayoutNode(node: EditorialNode): node is AdvancedLayoutNode {
  return ADVANCED_LAYOUT_TYPES.has(node.type);
}

function typstTuple(values: string[]): string {
  return `(${values.join(", ")}${values.length === 1 ? "," : ""})`;
}

function typstArray(values: string[]): string {
  return typstTuple(values.map(typstString));
}

function reportImageDetails(id: string, src: string): string {
  return `(node-id: ${typstString(id)}, source: ${typstString(src)}${isMeasuredRaster(src) ? ", raster: true" : ""})`;
}

const codeGraphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

function inlineCode(value: string, budget = 28): { source: string; wraps: boolean } {
  const unbroken = { source: `#raw(${typstString(value)}, block: false)`, wraps: false };
  if (value.length <= budget / 2) return unbroken;
  const segments = Array.from(codeGraphemes.segment(value), ({ segment }) =>
    ({ segment, width: /^[\x00-\x7f]+$/.test(segment) ? segment.length : 2 }));
  if (segments.reduce((total, entry) => total + entry.width, 0) <= budget) {
    return unbroken;
  }
  // Independent inline boxes can break across lines without inserting invisible
  // characters or hyphens into the copied identifier.
  const limit = Math.min(12, budget);
  const boxes: string[] = [];
  let part = "";
  let width = 0;
  for (const entry of segments) {
    if (part && width + entry.width > limit) {
      boxes.push(`#box(raw(${typstString(part)}, block: false))`);
      part = "";
      width = 0;
    }
    part += entry.segment;
    width += entry.width;
  }
  if (part) boxes.push(`#box(raw(${typstString(part)}, block: false))`);
  return { source: boxes.join(""), wraps: true };
}

function isMeasuredRaster(src: string): boolean {
  return /\.(?:png|jpe?g)$/i.test(src);
}

function artworkExpression(src: string, width: string, alt: string, options: TypstRenderOptions, inline = false): string {
  const source = typstString(options.resolveImage(src));
  const report = options.reportNodeId && isMeasuredRaster(src) ? reportImageDetails(options.reportNodeId, src) : undefined;
  const name = options.bookArtwork ? "knowledge-book-artwork" : report ? "editorial-measured-image" : "image";
  const description = alt ? `, alt: ${typstString(alt)}` : "";
  const length = typstLength(width);
  if (inline && report && !options.bookArtwork) {
    return `box(width: ${length}, editorial-measured-image(${source}, width: 100%${description}, report-image: ${report}))`;
  }
  return `${name}(${source}, width: ${length}${description}${report ? `, report-image: ${report}` : ""})`;
}

function renderRuns(runs: InlineRun[], options: TypstRenderOptions, paragraph = false): string {
  let wrapsCode = false;
  const body = runs
    .map((run) => {
      switch (run.type) {
        case "text":
          return `#${typstText(run.text)}`;
        case "strong":
          return `#strong(${typstText(run.text)})`;
        case "emphasis":
          return `#emph(${typstText(run.text)})`;
        case "code": {
          const code = inlineCode(run.text, options.inlineCodeBudget);
          wrapsCode ||= code.wraps;
          return code.source;
        }
        case "link":
          return `#link(${typstString(run.href)})[#${typstText(run.text)}]`;
        case "image": {
          const drawing = `#${artworkExpression(run.src, run.width ?? "80%", options.bookArtwork || run.href !== undefined ? run.alt : "", options, true)}`;
          const mark = options.reportNodeId && !isMeasuredRaster(run.src)
            ? `#editorial-a4-marker(${typstString(options.reportNodeId)}, "image", details: (source: ${typstString(run.src)}))`
            : "";
          return run.href === undefined ? `${mark}${drawing}` : `#link(${typstString(run.href)})[${mark}${drawing}]`;
        }
        default:
          return "";
      }
    })
    // No separator: the runs are adjacent, and any space the source had is part of a text run.
    .join("");
  // Justification can stretch the space before a wrapped identifier across the line.
  return paragraph && wrapsCode ? `#{ set par(justify: false); [${body}] }` : body;
}

/**
 * A list item: its own text, then the blocks nested in it. Typst takes the blank lines as
 * paragraph breaks inside the item, so a sub-list or a code block stays under its bullet.
 */
function renderListItem(item: ListItem, document: EditorialDocument, options: TypstRenderOptions): string {
  const runs = renderRuns(listItemRuns(item), options);
  const blocks = listItemBlocks(item).map((node) => renderNode(node, document, options));
  if (blocks.length === 0) return `[${runs}]`;
  return `[\n${runs}\n\n${blocks.join("\n\n")}\n]`;
}

const MIN_COLUMN_WEIGHT = 10;
const MAX_COLUMN_WEIGHT = 36;
const FULL_WIDTH_GLYPH = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\u3000-\u303f\uff01-\uff60]/u;

// Estimate relative demand. Cap a prose cell so a short label column retains room.
function cellWidthWeight(cell: string): number {
  let weight = 0;
  for (const character of cell.trim()) {
    weight += FULL_WIDTH_GLYPH.test(character) ? 2 : 1;
    if (weight >= MAX_COLUMN_WEIGHT) return MAX_COLUMN_WEIGHT;
  }
  return Math.max(MIN_COLUMN_WEIGHT, weight);
}

function inferTableWidths(headers: string[], rows: string[][]): number[] | undefined {
  if (headers.length < 2) return undefined;
  const weights = headers.map(cellWidthWeight);
  for (const row of rows) {
    for (let column = 0; column < weights.length; column++) {
      if (weights[column] === MAX_COLUMN_WEIGHT) continue;
      weights[column] = Math.max(weights[column], cellWidthWeight(row[column] ?? ""));
    }
  }
  const widest = Math.max(...weights);
  // Keep a regular grid for short or similarly sized columns.
  return widest >= 24 && widest >= 2 * Math.min(...weights) ? weights : undefined;
}

function professionalTableWidths(headers: string[], rows: string[][]): number[] | undefined {
  if (headers.length < 4 || rows.length < 3) return undefined;
  const numeric = headers.map((_,i) => rows.every(row => /^[+-]?\d+(?:[.,]\d+)?%?$/.test((row[i] ?? "").trim())));
  if (numeric.filter(Boolean).length < 2) return undefined;
  const demand = (s:string) => Array.from(s.trim()).reduce((sum,c) => sum + (FULL_WIDTH_GLYPH.test(c) ? 2 : 1),0);
  return headers.map((h,i) => {
    let max = demand(h);
    for (const row of rows) { max = Math.max(max,demand(row[i] ?? "")); if (max >= 34) break; }
    return Math.max(6, Math.min(36, 2 + max));
  });
}

function renderTable(headers: string[], rows: string[][], widths: number[] | undefined, theme: string, id?: string, professional = false): string {
  const renderedRows = typstTuple(rows.map(typstArray));
  const suggested = widths === undefined && id !== undefined ? ((professional ? professionalTableWidths(headers,rows) : undefined) ?? inferTableWidths(headers, rows)) : undefined;
  const widthArg = widths ? `widths: ${typstTuple(widths.map(String))},` :
    suggested ? `suggested-widths: ${typstTuple(suggested.map(String))},` : "";
  return `#editorial-table(${typstArray(headers)}, ${renderedRows}, ${widthArg} theme: ${typstString(theme)}${id === undefined ? "" : `, id: ${typstString(id)}`})`;
}

function renderAdvancedImage(node: Extract<EditorialNode, { type: "advanced-image" }>, document: EditorialDocument, options: TypstRenderOptions): string {
  return `#editorial-adv-image(${typstString(options.resolveImage(node.src))}, width: ${typstLength(node.width ?? "100%")}, height: ${typstLength(node.height)}, fit: ${typstString(node.fit ?? "cover")}, align-x: ${typstString(node.alignX ?? "center")}, align-y: ${typstString(node.alignY ?? "center")}, caption: ${node.caption ? typstText(node.caption) : "none"}, alt: ${typstString(node.alt)}, border: ${node.border === false ? "none" : "auto"}, report-image: ${reportImageDetails(node.id, node.src)}, theme: ${typstString(document.theme)})`;
}

function renderFeatureSpread(node: Extract<EditorialNode, { type: "feature-spread" }>, document: EditorialDocument, options: TypstRenderOptions): string {
  const image = node.image;
  const continuation = node.continuation ? `[${renderRuns(node.continuation, options)}]` : "none";
  return `#editorial-adv-feature-spread(${typstString(node.kicker)}, ${typstString(node.title)}, [${renderRuns(node.body, options)}], ${typstString(options.resolveImage(image.src))}, continuation: ${continuation}, continuation-title: ${node.continuationTitle ? typstString(node.continuationTitle) : "none"}, theme: ${typstString(document.theme)}, fit: ${typstString(image.fit ?? "cover")}, height: ${typstLength(node.height ?? "211mm")}, image-ratio: ${node.imageRatio ?? 0.58}, id: ${typstString(node.id)}, image-source: ${typstString(image.src)}${isMeasuredRaster(image.src) ? ", image-raster: true" : ""}, gap: ${typstLength(node.gap ?? "10mm")}, caption: ${image.caption ? typstText(image.caption) : "none"})`;
}

function renderThesisPage(node: Extract<EditorialNode, { type: "thesis-page" }>, document: EditorialDocument, options: TypstRenderOptions): string {
  const args = [
    `[${renderRuns(node.statement, options)}]`,
    `kicker: ${typstString(node.kicker ?? "CORE THESIS")}`,
    `theme: ${typstString(document.theme)}`,
    `height: ${typstLength(node.height ?? "211mm")}`,
  ];
  if (node.title) args.push(`title: ${typstString(node.title)}`);
  if (node.support) args.push(`support: [${renderRuns(node.support, options)}]`);
  if (node.attribution) args.push(`attribution: ${typstString(node.attribution)}`);
  if (node.number) args.push(`number: ${typstString(node.number)}`);
  return `#editorial-adv-thesis-page(${args.join(", ")})`;
}

function lengthToPt(value: string): number {
  const match = /^(\d+(?:\.\d+)?)(mm|cm|pt)$/.exec(value);
  if (!match) throw new Error(`Cross-grid geometry must use mm, cm or pt: ${value}`);
  const amount = Number(match[1]);
  if (match[2] === "mm") return (amount * 72) / 25.4;
  if (match[2] === "cm") return (amount * 720) / 25.4;
  return amount;
}

function renderCrossGrid(node: Extract<EditorialNode, { type: "cross-grid" }>, document: EditorialDocument, options: TypstRenderOptions): string {
  const theme = typstString(document.theme);
  const ratio = node.rowRatio ?? 1;
  const total = lengthToPt(node.height ?? "211mm");
  const gutter = lengthToPt(node.gutter ?? "8mm");
  const rows = [(total - gutter) * ratio / (ratio + 1), (total - gutter) / (ratio + 1)];
  const captionReservePt = 17;
  const cells = node.cells.map((cell, index) => {
    if (cell.kind === "article") {
      return `editorial-adv-grid-cell(${typstString(cell.label)}, ${typstString(cell.title)}, [${renderRuns(cell.body, options)}], theme: ${theme})`;
    }
    const available = rows[index < 2 ? 0 : 1] - (cell.caption ? captionReservePt : 0);
    const height = typstLength(cell.height ?? `${Math.round(available * 100) / 100}pt`);
    return `editorial-adv-image(${typstString(options.resolveImage(cell.src))}, width: 100%, height: ${height}, fit: ${typstString(cell.fit ?? "cover")}, align-x: ${typstString(cell.alignX ?? "center")}, align-y: ${typstString(cell.alignY ?? "center")}, caption: ${cell.caption ? typstText(cell.caption) : "none"}, alt: ${typstString(cell.alt)}, border: ${cell.border === false ? "none" : "auto"}, report-image: ${reportImageDetails(node.id, cell.src)}, theme: ${theme})`;
  });
  return `#editorial-adv-cross-grid(${cells.join(", ")}, theme: ${theme}, height: ${typstLength(node.height ?? "211mm")}, gutter: ${typstLength(node.gutter ?? "8mm")}, row-ratio: ${ratio})`;
}

function renderMarginaliaBlock(block: MarginaliaBlock, document: EditorialDocument, options: TypstRenderOptions, index: number): string {
  switch (block.type) {
    case "paragraph":
      return renderRuns(block.runs, options, true);
    case "list": {
      const items = block.items.map((item) => `[${renderRuns(item, options)}]`).join(", ");
      const start = block.ordered && block.start !== undefined && block.start !== 1 ? `start: ${block.start}, ` : "";
      return `#${block.ordered ? "enum" : "list"}(${start}${items})`;
    }
    case "table":
      return renderTable(block.headers, block.rows, undefined, document.theme, options.reportNodeId ? `${options.reportNodeId}-table-${index + 1}` : undefined);
    case "image": {
      const usesWrapper = options.bookArtwork || (options.reportNodeId && isMeasuredRaster(block.src));
      const figure = `${artworkExpression(block.src, block.width ?? "88%", options.bookArtwork ? block.alt : "", options)}${usesWrapper ? ", kind: image" : ""}`;
      const mark = options.reportNodeId && !isMeasuredRaster(block.src)
        ? `#editorial-a4-marker(${typstString(options.reportNodeId)}, "image", details: (source: ${typstString(block.src)}))`
        : "";
      return block.caption
        ? `${mark}#figure(${figure}, caption: ${typstText(block.caption)})`
        : `${mark}#figure(${figure})`;
    }
  }
}

function renderNode(node: EditorialNode, document: EditorialDocument, options: TypstRenderOptions): string {
  if (document.mode === "deck" && isAdvancedLayoutNode(node)) {
    throw new Error(`Advanced layout node ${node.id} (${node.type}) is only supported in a4 documents`);
  }
  if (document.mode === "a4") options = { ...options, reportNodeId: node.id, bookArtwork: !!document.template };
  const theme = typstString(document.theme);
  const themeDict = `editorial-themes.at(${theme})`;
  switch (node.type) {
    case "heading":
      return `#heading(level: ${node.depth})[${renderRuns(node.runs, options)}]`;
    case "paragraph":
      return `${renderRuns(node.runs, options, true)}\n#v(0.25em)`;
    case "list": {
      const items = node.items.map((item) => renderListItem(item, document, options)).join(", ");
      const start = node.ordered && node.start !== undefined && node.start !== 1 ? `start: ${node.start}, ` : "";
      return `#${node.ordered ? "enum" : "list"}(${start}${items})`;
    }
    case "quote":
      return `#editorial-pull-quote([${renderRuns(node.runs, options)}], attribution: ${node.attribution ? typstString(node.attribution) : "none"}, theme: ${theme})`;
    case "code":
      return `#block(width: 100%, inset: 3mm, fill: ${themeDict}.surface, radius: 2mm, raw(${typstString(node.text)}, block: true))`;
    case "table":
      return renderTable(node.headers, node.rows, node.widths, document.theme, document.mode === "a4" ? node.id : undefined,
        document.template === "technical-report" || document.template === "project-proposal");
    case "image": {
      const usesWrapper = options.bookArtwork || (options.reportNodeId && isMeasuredRaster(node.src));
      const figure = `${artworkExpression(node.src, node.width ?? "88%", options.bookArtwork ? node.alt : "", options)}${usesWrapper ? ", kind: image" : ""}`;
      const label = document.mode === "a4" ? ` #label(${typstString(`editorial-a4-image:${node.id}`)})` : "";
      return node.caption
        ? `#figure(${figure}, caption: ${typstText(node.caption)})${label}`
        : `#figure(${figure})${label}`;
    }
    case "divider":
      return `#line(length: 100%, stroke: 0.6pt + ${themeDict}.rule)`;
    case "pagebreak":
      return "#pagebreak()";
    case "callout":
      return `#editorial-callout(${typstString(node.title)}, [${renderRuns(node.runs, options)}], tone: ${typstString(node.tone)}, theme: ${theme})`;
    case "marginalia": {
      const body = node.body.map((block, index) => `[${renderMarginaliaBlock(block, document, options, index)}]`).join(",\n");
      const label = node.label ? `[${renderRuns([{ type: "text", text: node.label }], options)}]` : "none";
      return `#editorial-marginalia(${typstString(node.id)}, (${body},), [${renderRuns(node.note, document.mode === "a4" ? { ...options, inlineCodeBudget: 12 } : options)}], label: ${label}, mode: ${typstString(document.mode)}, theme: ${theme})`;
    }
    case "diagram": {
      if (node.kind === "cetz") {
        if (!node.nodes?.length) throw new Error(`CeTZ diagram ${node.id} requires nodes`);
        const drawing = renderCetzFlow({ nodes: node.nodes, edges: node.edges ?? [] }, document.theme);
        return node.caption
          ? `#figure(${drawing}, caption: ${typstText(node.caption)})`
          : `#figure(${drawing})`;
      }
      const source = typstString(options.resolveDiagram(node));
      const figure = document.template
        ? `knowledge-book-artwork(${source}, width: 100%), kind: image`
        : node.kind === "flow"
          ? `image(${source}, width: 100%)`
          : `image(${source}, width: 100%, height: 120mm, fit: "contain")`;
      return node.caption
        ? `#figure(${figure}, caption: ${typstText(node.caption)})`
        : `#figure(${figure})`;
    }
    case "advanced-image":
      return renderAdvancedImage(node, document, options);
    case "feature-spread":
      return renderFeatureSpread(node, document, options);
    case "thesis-page":
      return renderThesisPage(node, document, options);
    case "cross-grid":
      return renderCrossGrid(node, document, options);
    default:
      return "";
  }
}

/**
 * 展示级标题的词级断行保护（A4 封面标题 / Deck 幻灯片标题）。
 *
 * CJK 正文逐字断行是中文排版惯例，不能改动；但展示级标题必须只在词边界断行：
 * 42pt 的封面主标题曾把「自动化」渲染成「自动 / 化」两行，把词拆开。
 *
 * 做法：用 Node 自带的 `Intl.Segmenter("zh", { granularity: "word" })` 分词，在
 * **词内**相邻汉字之间插入 U+2060 WORD JOINER（UAX #14 的 WJ 类，Typst 的断行
 * 规则 LB11 规定 WJ 前后都不允许断行）。词与词之间、标点/空白两侧不插标记，因此
 * 断行机会仍然保留，只是退到词边界上。
 *
 * 为什么还要处理「单字词」：ICU 78（Node 24）把「自动化」切成「自动 | 化」，把
 * 「素材库」切成「素材 | 库」。只按 isWordLike 段内拼接的话，「动」和「化」之间
 * 依然可以断行，报告里的缺陷会原样保留。这类单字是**构词后缀**，中文排版里不能
 * 与前面的词拆开，所以它挂到前一个词的词尾（单元最多 3 个字，约 1.5em，折行粒度
 * 足够细）。其余单字词（「高」「超」「长」「与」这类可以独立成词的）保持独立：
 * 它们本来就在 Segmenter 的词边界上，词与词之间允许断行是正确行为。
 * 实测差别：把**所有**单字都往后粘，108 字的极端标题会从 2 行变 3 行（行末被
 * 3 字单元浪费），只粘后缀则与逐字断行的行数一致（见 .editorial/tmp/exp 对照实验）。
 *
 * 只在「生成 Typst 源」这一步调用；AST、节点 id、critic 文本、`textFromRuns`、
 * 幻灯片切分逻辑都看不到这个变换（id 仍由未变换的 AST 计算）。
 */
const WORD_JOINER = "\u2060";
/** 单个不可断单元的字数上限：够「自动+化」「素材+库」，又不牺牲折行粒度。 */
const DISPLAY_UNIT_MAX_CHARS = 3;
/**
 * 会被 ICU 单独切出来、但在中文里必须跟前面词连写的单字构词后缀。
 * 闭集合：只用于判断「这个单字词要不要挂到前一个词尾」，不影响分词本身。
 */
const CJK_SUFFIXES = new Set([
  "化", "性", "者", "员", "家", "度", "力", "感", "观", "品", "法", "学", "型", "式",
  "级", "层", "界", "局", "库", "站", "网", "端", "期", "时", "量", "率", "史", "论",
  "制", "系", "统", "业", "类", "组", "队", "会", "社", "院", "部", "馆", "场", "团",
]);
/** 参与词内粘合的字符：汉字、假名、谚文（拉丁字母本来就不会在词内断行）。 */
const CJK_CHAR = /^[\u3040-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF\uAC00-\uD7AF]$/u;
const HAS_CJK = /[\u3040-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF\uAC00-\uD7AF]/u;

const displaySegmenter = new Intl.Segmenter("zh", { granularity: "word" });

function codePointLength(value: string): number {
  return Array.from(value).length;
}

/**
 * ICU 偶尔会把长专名整体作为一个 word-like segment（例如「精密机械」）。
 * 这种原始片段同样受单元上限约束：优先按中文常见的双字词组细分，奇数长度
 * 把最后一组留成三字，避免固定三字切块把「精密 / 机械」切成「精密机 / 械」。
 */
function splitLongDisplaySegment(value: string): string[] {
  const chars = Array.from(value);
  const pieces: string[] = [];
  let offset = 0;
  while (chars.length - offset > DISPLAY_UNIT_MAX_CHARS) {
    pieces.push(chars.slice(offset, offset + 2).join(""));
    offset += 2;
  }
  if (offset < chars.length) pieces.push(chars.slice(offset).join(""));
  return pieces;
}

/**
 * 把展示级标题拆成「不可断单元」，并在单元内部的汉字之间插入 WORD JOINER。
 *
 * 纯函数：不读全局状态、不改入参，同样的输入永远得到同样的输出；不含汉字（纯
 * 英文/数字/符号）或没有可粘合边界的标题原样返回，因此英文标题是无害的 no-op。
 */
export function joinWordsForDisplay(text: string): string {
  if (!text || !HAS_CJK.test(text)) return text;

  const pieces: { text: string; wordLike: boolean }[] = [];
  for (const segment of displaySegmenter.segment(text)) {
    const wordLike = segment.isWordLike === true;
    const split = wordLike && codePointLength(segment.segment) > DISPLAY_UNIT_MAX_CHARS
      ? splitLongDisplaySegment(segment.segment)
      : [segment.segment];
    for (const piece of split) pieces.push({ text: piece, wordLike });
  }

  // unitOf[i]：片段 i 所属的不可断单元；非词片段（标点、空白）为 -1，永不粘合。
  const unitOf: number[] = new Array<number>(pieces.length).fill(-1);
  const unitChars: number[] = [];
  let previousWord = -1;
  for (let index = 0; index < pieces.length; index++) {
    const piece = pieces[index]!;
    if (!piece.wordLike) {
      previousWord = -1;
      continue;
    }
    const length = codePointLength(piece.text);
    const adjacent = previousWord === index - 1;
    const previousUnit = adjacent ? unitOf[previousWord]! : -1;
    // 只有构词后缀才挂到前一个词尾（「自动+化」「素材+库」）；其它单字词留在自己的边界上。
    const canAbsorb = previousUnit >= 0
      && length === 1
      && CJK_SUFFIXES.has(piece.text)
      && unitChars[previousUnit]! + length <= DISPLAY_UNIT_MAX_CHARS;
    if (canAbsorb) {
      unitOf[index] = previousUnit;
      unitChars[previousUnit]! += length;
    } else {
      unitOf[index] = unitChars.length;
      unitChars.push(length);
    }
    previousWord = index;
  }

  // 展开成逐字符的单元序列，再在「同一单元 + 两侧都是汉字」的边界上插标记。
  const chars: string[] = [];
  const charUnit: number[] = [];
  for (let index = 0; index < pieces.length; index++) {
    for (const char of pieces[index]!.text) {
      chars.push(char);
      charUnit.push(unitOf[index]!);
    }
  }

  let result = chars[0]!;
  for (let index = 1; index < chars.length; index++) {
    const previous = chars[index - 1]!;
    const current = chars[index]!;
    const joined = charUnit[index]! >= 0
      && charUnit[index] === charUnit[index - 1]
      && CJK_CHAR.test(previous)
      && CJK_CHAR.test(current);
    result += joined ? `${WORD_JOINER}${current}` : current;
  }
  return result;
}

function renderCover(document: EditorialDocument): string {
  return `#editorial-cover(${typstString(joinWordsForDisplay(document.title))}, subtitle: ${document.subtitle ? typstString(document.subtitle) : "none"}, author: ${document.author ? typstString(document.author) : "none"}, theme: ${typstString(document.theme)})`;
}

function renderReport(document: EditorialDocument, options: TypstRenderOptions): string {
  const body = document.children
    .map((node) => {
      const rendered = renderNode(node, document, options);
      return isAdvancedLayoutNode(node)
        ? `#pagebreak(weak: true)\n\n${rendered}\n\n#pagebreak(weak: true)`
        : rendered;
    })
    .join("\n\n");
  return `${renderCover(document)}\n\n#pagebreak()\n\n${body}`;
}

function bookTitle(title: string): { marker?: string; title: string; description?: string } {
  const marked = /^([【［][^】］]{1,20}[】］])\s*(.+)$/u.exec(title);
  const remainder = marked?.[2] ?? title;
  const divided = /^(.{2,22}?(?:：|:(?=\s)))\s*(.+)$/u.exec(remainder);
  return { marker: marked?.[1], title: divided?.[1] ?? remainder, description: divided?.[2] };
}

function renderKnowledgeBook(document: EditorialDocument, options: TypstRenderOptions): string {
  const theme = typstString(document.theme);
  const { marker, title, description } = bookTitle(document.title);
  const optional = (value: string | undefined) => value === undefined ? "none" : typstString(value);
  const chapter = `#knowledge-book-chapter(${typstString(joinWordsForDisplay(title))}, marker: ${optional(marker)}, description: ${optional(description && joinWordsForDisplay(description))}, subtitle: ${optional(document.subtitle)}, author: ${optional(document.author)}, theme: ${theme})`;
  let seenChapter = false;
  const flow = planKnowledgeBook(document).map(({ role, nodes }) => {
    const rendered = nodes.map((node) => renderNode(node, document, options));
    if (role === "chapter") {
      const html = (seenChapter ? "#pagebreak(weak: true)\n\n" : "") + rendered[0];
      seenChapter = true;
      return html;
    }
    if (role === "paired-outcomes") {
      return `#knowledge-book-outcomes([
${rendered.slice(0, 2).join("\n\n")}
], [
${rendered.slice(2).join("\n\n")}
], theme: ${theme})`;
    }
    if (role === "chapter-lead") return `#knowledge-book-lead([
${rendered[0]}
], theme: ${theme})`;
    if (role === "actions") return `#knowledge-book-actions([
${rendered[0]}
], theme: ${theme})`;
    return isAdvancedLayoutNode(nodes[0]) ? `#pagebreak(weak: true)

${rendered[0]}

#pagebreak(weak: true)` : rendered[0];
  });
  return [chapter, ...flow].join("\n\n");
}

export interface DeckSlide {
  title: string;
  titleNode?: EditorialNode;
  nodes: EditorialNode[];
}

export function splitDeckSlides(document: EditorialDocument): DeckSlide[] {
  const slides: DeckSlide[] = [];
  let current: DeckSlide | null = null;
  for (const node of document.children) {
    if (node.type === "heading" && (node.depth === 1 || node.depth === 2)) {
      if (current) slides.push(current);
      const title = node.runs.map((run) => (run.type === "image" ? run.alt : run.text)).join("");
      current = { title, titleNode: node, nodes: [] };
    } else if (current) {
      current.nodes.push(node);
    } else {
      current = { title: document.subtitle ?? "概览", nodes: [node] };
    }
  }
  if (current) slides.push(current);
  if (slides.length === 0) slides.push({ title: document.subtitle ?? "概览", nodes: [] });
  return slides;
}

export function findDeckSlideNumber(document: EditorialDocument, nodeId: string): number {
  const index = splitDeckSlides(document).findIndex(
    (slide) => slide.titleNode?.id === nodeId || slide.nodes.some((node) => node.id === nodeId),
  );
  if (index < 0) throw new Error(`Deck node does not belong to a slide: ${nodeId}`);
  return index + 1;
}

export function deckSlideDocument(document: EditorialDocument, slideNumber: number): EditorialDocument {
  const slide = splitDeckSlides(document).at(slideNumber - 1);
  if (!slide) throw new Error(`Deck slide out of range: ${slideNumber}`);
  return {
    ...document,
    id: `${document.id}-slide-${slideNumber}`,
    children: slide.titleNode ? [slide.titleNode, ...slide.nodes] : slide.nodes,
  };
}

export type DeckLayout = "standard" | "statement" | "evidence";

export interface DeckSlideGroup {
  /** 0-based index of the first physical slide in this logical group. */
  start: number;
  slides: DeckSlide[];
  /** Union of the body nodes across the group's physical slides. */
  nodes: EditorialNode[];
}

/** Groups continuation slides (created by auto reflow) with their source logical page. */
export function groupDeckSlides(slides: DeckSlide[]): DeckSlideGroup[] {
  const groups: DeckSlideGroup[] = [];
  slides.forEach((slide, index) => {
    const continuation = slide.titleNode?.type === "heading" ? slide.titleNode.continuation : undefined;
    if (continuation && groups.length > 0) {
      const group = groups[groups.length - 1];
      group.slides.push(slide);
      group.nodes.push(...slide.nodes);
    } else {
      groups.push({ start: index, slides: [slide], nodes: [...slide.nodes] });
    }
  });
  return groups;
}

function preferredLayout(nodes: EditorialNode[]): DeckLayout {
  const hasStructuredDiagram = nodes.some((node) => node.type === "diagram" && node.kind !== "cetz" && node.kind !== "svg" && node.kind !== "flow");
  if (nodes.some((node) => node.type === "quote") && !hasStructuredDiagram) return "statement";
  if (hasStructuredDiagram) return "standard";
  if (nodes.some((node) => node.type === "diagram" || node.type === "image" || node.type === "table")) return "evidence";
  if (nodes.length === 0) return "statement";
  return "standard";
}

function rhythmSafe(nodes: EditorialNode[]): boolean {
  return nodes.every((node) => ["heading", "paragraph", "list", "quote", "callout", "code", "divider"].includes(node.type));
}

export function planDeckLayouts(slides: DeckSlide[]): DeckLayout[] {
  const layouts: DeckLayout[] = new Array(slides.length);
  const groupLayouts: DeckLayout[] = [];
  for (const group of groupDeckSlides(slides)) {
    let preferred = preferredLayout(group.nodes);
    const index = groupLayouts.length;
    if (index >= 2 && groupLayouts[index - 1] === preferred && groupLayouts[index - 2] === preferred) {
      preferred = rhythmSafe(group.nodes) ? (preferred === "standard" ? "statement" : "standard") : preferred === "evidence" ? "standard" : preferred;
    }
    groupLayouts.push(preferred);
    group.slides.forEach((_, offset) => {
      layouts[group.start + offset] = preferred;
    });
  }
  return layouts;
}

function renderDeck(document: EditorialDocument, options: TypstRenderOptions): string {
  const slides = splitDeckSlides(document);
  const layouts = planDeckLayouts(slides);
  return slides
    .map((slide, index) => {
      const body = slide.nodes.map((node) => renderNode(node, document, options)).join("\n\n");
      const layout = options.deckLayout ?? layouts[index];
      const primitive = layout === "statement"
        ? "editorial-slide-statement"
        : layout === "evidence"
          ? "editorial-slide-evidence"
          : "editorial-slide";
      return `#${primitive}(${typstString(joinWordsForDisplay(slide.title))}, [\n${body}\n], theme: ${typstString(document.theme)})`;
    })
    .join("\n\n#pagebreak()\n\n");
}

function typstPreamble(document: EditorialDocument, options: TypstRenderOptions): string {
  const tokensImport = options.tokensPath.replaceAll("\\", "/");
  const primitivesImport = options.primitivesPath.replaceAll("\\", "/");
  const usesCetz = document.children.some((node) => node.type === "diagram" && node.kind === "cetz");
  return `#import ${typstString(tokensImport)}: *\n#import ${typstString(primitivesImport)}: *\n${usesCetz ? `${CETZ_IMPORT}\n` : ""}`;
}

export function generateTypst(document: EditorialDocument, options: TypstRenderOptions): string {
  if (document.template === "technical-report" || document.template === "project-proposal") {
    const theme = typstString(document.theme), title = typstString(document.title);
    const label = document.template === "technical-report" ? "技术报告" : "项目方案";
    const section = (text: string) => typstString(joinWordsForDisplay(text));
    const chapters = planProfessional(document).map(({role,nodes}) => {
      const node = nodes[0], body = renderNode(node,document,options);
      const tag = proLabels[role];
      if (tag && node.type === "heading" && tag !== nodeText(node).trim()) return `#professional-heading(${section(tag)}, [${body}], theme: ${theme})`;
      return isAdvancedLayoutNode(node) ? "#pagebreak(weak: true)\n\n" + body + "\n\n#pagebreak(weak: true)" : body;
    });
    const heading = `#professional-title(${section(document.title)}, ${section(label)}, subtitle: ${document.subtitle ? section(document.subtitle) : "none"}, author: ${document.author ? section(document.author) : "none"}, theme: ${theme})`;
    return typstPreamble(document,options) + `\n#apply-knowledge-book(theme: ${theme}, language: ${typstString(document.language)}, running-title: ${title})[\n` + [heading,...chapters].join("\n\n") + "\n]\n";
  }
  if (document.template === "knowledge-book") {
    const title = Array.from(document.title);
    const running = title.length > 32 ? title.slice(0, 32).join("") + "…" : document.title;
    return `${typstPreamble(document, options)}
#apply-knowledge-book(theme: ${typstString(document.theme)}, language: ${typstString(document.language)}, running-title: ${typstString(running)})[
${renderKnowledgeBook(document, options)}
]
`;
  }
  const preamble = `${typstPreamble(document, options)}\n#apply-editorial-base(theme: ${typstString(document.theme)}, mode: ${typstString(document.mode)}, language: ${typstString(document.language)})[\n`;
  const body = document.mode === "deck" ? renderDeck(document, options) : renderReport(document, options);
  return `${preamble}${body}\n]\n`;
}

export function generateDeckMeasurementTypst(document: EditorialDocument, options: TypstRenderOptions): string {
  if (document.mode !== "deck") throw new Error("Physical slide measurement requires a deck document");
  const slides = splitDeckSlides(document);
  const layouts = planDeckLayouts(slides);
  const measurements = slides.map((slide, index) => {
    const body = slide.nodes.map((node) => renderNode(node, document, options)).join("\n\n");
    const layout = options.deckLayout ?? layouts[index];
    const slideNumber = options.deckSlides?.[index] ?? index + 1;
    const bodyWidth = layout === "evidence" ? "226.667mm" : "306.667mm";
    // Same title transform as the real render: the measuring document must see the
    // exact same line breaks, otherwise `titleHeight` drifts between measure and render.
    return `#editorial-slide-measurement(${slideNumber}, ${typstString(joinWordsForDisplay(slide.title))}, [\n${body}\n], ${typstString(layout)}, ${bodyWidth}, theme: ${typstString(document.theme)})`;
  });
  return `${typstPreamble(document, options)}\n#apply-editorial-base(theme: ${typstString(document.theme)}, mode: "deck", language: ${typstString(document.language)})[\n${measurements.join("\n\n")}\n]\n`;
}
