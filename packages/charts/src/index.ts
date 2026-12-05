import { editorialThemes } from "@editorial/tokens";
import type { EditorialTheme } from "@editorial/semantic-schema";

export interface FlowDiagram {
  kind?: "flow";
  /** Defaults to the original variable-size layered layout. */
  layout?: "layered" | "compact";
  nodes: string[];
  edges: Array<[string, string]>;
}

export interface ArchitectureLayer {
  label: string;
  items: string[];
}

export interface ArchitectureDiagram {
  kind: "architecture";
  title?: string;
  layers: ArchitectureLayer[];
}

export interface TimelineEvent {
  date: string;
  label: string;
  description?: string;
}

export interface TimelineDiagram {
  kind: "timeline";
  title?: string;
  events: TimelineEvent[];
}

export type StepItem = string | { label: string; description?: string };

export interface StepsDiagram {
  kind: "steps";
  title?: string;
  items: StepItem[];
}

export interface BarsDiagram {
  kind: "bars";
  title?: string;
  labels: string[];
  values: number[];
  unit?: string;
}

export interface KpiItem {
  label: string;
  value: number | string;
  unit?: string;
  note?: string;
}

export interface KpiDiagram {
  kind: "kpi";
  title?: string;
  items: KpiItem[];
}

export type Diagram =
  | FlowDiagram
  | ArchitectureDiagram
  | TimelineDiagram
  | StepsDiagram
  | BarsDiagram
  | KpiDiagram;

const DIAGRAM_WIDTH = 960;
const DIAGRAM_HEIGHT = 540;
const FONT_FAMILY = "Noto Sans SC, sans-serif";

function xmlEscape(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function assertText(value: unknown, field: string): asserts value is string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new Error(`${field} must be a non-empty string`);
  }
}

function assertItems<T>(value: T[] | undefined, field: string): asserts value is T[] {
  if (!Array.isArray(value) || value.length === 0) throw new Error(`${field} must not be empty`);
}

/**
 * Advance width of one character in em, as a deliberately high estimate for Noto Sans SC:
 * an estimate that overcounts leaves slack, one that undercounts lets text spill out of its box.
 * CJK, kana, hangul, full-width forms and emoji are square (1 em).
 */
function characterWidth(character: string): number {
  const code = character.codePointAt(0)!;
  if (code >= 0x1100 && (code <= 0x115f || code >= 0x2e80 && code <= 0xa4cf || code >= 0xac00 && code <= 0xd7ff
    || code >= 0xf900 && code <= 0xfaff || code >= 0xfe30 && code <= 0xfe6f || code >= 0xff00 && code <= 0xff60
    || code >= 0x1f300 && code <= 0x1faff || code >= 0x20000 && code <= 0x3fffd)) return 1;
  // Combining marks, variation selectors and joiners take no space.
  if (code >= 0x0300 && code <= 0x036f || code >= 0x200b && code <= 0x200f || code >= 0xfe00 && code <= 0xfe0f) return 0;
  if (character === " ") return 0.3;
  if (/^[.,:;'|!ijl]$/.test(character)) return 0.3;
  if (/^[0-9]$/.test(character)) return 0.6;
  if (/^[mw]$/.test(character)) return 0.85;
  if (/^[A-Z]$/.test(character)) return 0.75;
  if (/^[a-z]$/.test(character)) return 0.58;
  return code < 0x250 ? 0.6 : 1;
}

/** Estimated width of a single line of text in em. */
export function estimatedWidthEm(text: string): number {
  let width = 0;
  for (const character of text) width += characterWidth(character);
  return width;
}

/** Width in em of the widest line of a label, including the spaces of explicit line breaks. */
function widestLine(lines: string[]): number {
  return Math.max(0, ...lines.map(estimatedWidthEm));
}

/**
 * Wrap by estimated width and truncate the final line deterministically. `maxChars` is the
 * width budget in em: for square (CJK) characters this is a character count, for Latin text it
 * lets about twice as many characters onto a line as a plain count would.
 */
function fitLabel(label: string, maxChars: number, maxLines: number): string[] {
  assertText(label, "Label");
  const budget = Math.max(1, maxChars);
  const lineLimit = Math.max(1, Math.floor(maxLines));
  const characters = Array.from(label.replaceAll("\r\n", "\n").replaceAll("\r", "\n"));
  const lines: string[] = [];
  let current = "";
  let currentWidth = 0;
  let consumed = 0;

  const pushLine = () => {
    if (current.length > 0) {
      lines.push(current);
      current = "";
      currentWidth = 0;
    }
  };

  while (consumed < characters.length && lines.length < lineLimit) {
    const character = characters[consumed];
    if (character === "\n") {
      pushLine();
      consumed += 1;
      continue;
    }
    const width = characterWidth(character);
    if (currentWidth + width > budget) {
      pushLine();
      continue;
    }
    current += character;
    currentWidth += width;
    consumed += 1;
  }
  pushLine();
  const truncated = consumed < characters.length;
  if (lines.length === 0) lines.push("");
  if (truncated) {
    // Make room for the ellipsis (a full-width character) without splitting a code point.
    const last = Array.from(lines[lines.length - 1]);
    let lastWidth = widestLine([last.join("")]);
    while (last.length > 0 && lastWidth + 1 > budget) {
      lastWidth -= characterWidth(last.pop()!);
    }
    lines[lines.length - 1] = `${last.join("")}…`;
  }
  return lines;
}

/**
 * Font size at which `text` fits a width budget in px, between a minimum and the preferred
 * size. Used for values, which must never be cut short with an ellipsis.
 */
function fitFontSize(text: string, budgetPx: number, preferredPx: number, minimumPx: number): number {
  const fitted = Math.floor(budgetPx / Math.max(1, estimatedWidthEm(text)));
  return Math.max(minimumPx, Math.min(preferredPx, fitted));
}

function textElement(
  x: number,
  y: number,
  label: string,
  options: {
    maxChars: number;
    maxLines?: number;
    fontSize?: number;
    lineHeight?: number;
    fill: string;
    anchor?: "start" | "middle" | "end";
    weight?: number;
  },
): string {
  const lines = fitLabel(label, options.maxChars, options.maxLines ?? 1);
  const fontSize = options.fontSize ?? 18;
  const lineHeight = options.lineHeight ?? Math.round(fontSize * 1.35);
  const spans = lines
    .map((line, index) => {
      // SVG `dy` is relative to the previous line, not to `y`. Only the first line carries
      // the centring offset; taking it for every line stacked the lines on top of each other.
      const dy = index === 0 ? -((lines.length - 1) / 2) * lineHeight : lineHeight;
      return `<tspan x="${x}" dy="${dy}">${xmlEscape(line)}</tspan>`;
    })
    .join("");
  return `<text x="${x}" y="${y}" text-anchor="${options.anchor ?? "middle"}" font-family="${FONT_FAMILY}" font-size="${fontSize}" font-weight="${options.weight ?? 400}" fill="${options.fill}">${spans}</text>`;
}

function svgDocument(content: string, title: string, background: string): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${DIAGRAM_WIDTH}" height="${DIAGRAM_HEIGHT}" viewBox="0 0 ${DIAGRAM_WIDTH} ${DIAGRAM_HEIGHT}" role="img" aria-label="${xmlEscape(title)}"><rect width="${DIAGRAM_WIDTH}" height="${DIAGRAM_HEIGHT}" fill="${background}"/>${content}</svg>`;
}

function diagramTitle(title: string | undefined, fallback: string, ink: string): string {
  return textElement(48, 52, title ?? fallback, {
    maxChars: 44,
    maxLines: 1,
    fontSize: 28,
    fill: ink,
    anchor: "start",
    weight: 700,
  });
}

function formatValue(value: number | string): string {
  if (typeof value === "string") {
    assertText(value, "KPI value");
    return value;
  }
  if (!Number.isFinite(value)) throw new Error("Numeric values must be finite");
  return Object.is(value, -0) ? "0" : String(value);
}

const FLOW_MAX_EDGES = 500;

/**
 * Depth of every flow node: the longest path from a source, relaxed until stable. Also the
 * validation both flow layouts share. A returning edge does not raise its target's depth.
 */
function flowDepths(diagram: FlowDiagram, maxNodes: number): number[] {
  assertItems(diagram.nodes, "Flow nodes");
  if (diagram.nodes.length > maxNodes) throw new Error(`Flow supports at most ${maxNodes} nodes`);
  const indexOf = new Map(diagram.nodes.map((node, index) => [node, index]));
  if (indexOf.size !== diagram.nodes.length) throw new Error("Flow node names must be unique");
  diagram.nodes.forEach((node, index) => assertText(node, `Flow node ${index + 1}`));
  if (!Array.isArray(diagram.edges)) throw new Error("Flow edges must be an array");
  if (diagram.edges.length > FLOW_MAX_EDGES) throw new Error(`Flow supports at most ${FLOW_MAX_EDGES} edges`);
  for (const edge of diagram.edges) {
    if (!Array.isArray(edge) || edge.length !== 2) throw new Error("Flow edges must be pairs [from, to]");
    for (const endpoint of edge as unknown[]) {
      // An edge to a name that is not a node used to vanish silently.
      assertText(endpoint, "Flow edge endpoint");
      if (!indexOf.has(endpoint)) throw new Error(`Flow edge names a node that does not exist: ${JSON.stringify(endpoint)}`);
    }
  }
  const depths = diagram.nodes.map(() => 0);
  // Edges may be listed in any order, so the relaxation is repeated until no depth changes.
  for (let iteration = 0; iteration < diagram.nodes.length; iteration += 1) {
    let changed = false;
    for (const [from, to] of diagram.edges) {
      const fromIndex = indexOf.get(from)!;
      const toIndex = indexOf.get(to)!;
      if (fromIndex === toIndex) continue;
      if (depths[toIndex] < depths[fromIndex] + 1) {
        depths[toIndex] = depths[fromIndex] + 1;
        changed = true;
      }
    }
    if (!changed) break;
  }
  return depths;
}

function flowLayers(diagram: FlowDiagram, depths: number[]): string[][] {
  return Array.from({ length: Math.max(...depths, 0) + 1 }, (_, depth) =>
    diagram.nodes.flatMap((node, index) => (depths[index] === depth ? [node] : [])),
  );
}

export function renderFlowSvg(diagram: FlowDiagram, theme: EditorialTheme = "paper"): string {
  if (diagram.layout === "compact") return renderDeckFlowSvg(diagram, theme);
  const t = editorialThemes[theme];
  const indexOf = new Map(diagram.nodes.map((node, index) => [node, index]));
  const depths = flowDepths(diagram, 200);
  const layers = flowLayers(diagram, depths);
  const width = Math.max(720, layers.length * 210);
  const height = Math.max(240, Math.max(...layers.map((layer) => layer.length), 1) * 120 + 80);
  const boxWidth = 170;
  const boxHeight = 72;
  const fontSize = 16;
  const centers = diagram.nodes.map((node, index) => {
    const depth = depths[index];
    const layer = layers[depth];
    const row = layer.indexOf(node);
    return {
      x: layers.length === 1 ? width / 2 : depth * 210 + boxWidth / 2,
      y: height / 2 + (row - (layer.length - 1) / 2) * 120,
    };
  });
  const edges = diagram.edges
    .map(([from, to]) => {
      const fromIndex = indexOf.get(from)!;
      const toIndex = indexOf.get(to)!;
      if (fromIndex === toIndex) return "";
      const start = centers[fromIndex];
      const end = centers[toIndex];
      const dx = end.x - start.x;
      const dy = end.y - start.y;
      if (dx === 0 && dy === 0) return "";
      const scale = Math.min(
        dx === 0 ? Number.POSITIVE_INFINITY : boxWidth / 2 / Math.abs(dx),
        dy === 0 ? Number.POSITIVE_INFINITY : boxHeight / 2 / Math.abs(dy),
      );
      const x1 = start.x + dx * scale;
      const y1 = start.y + dy * scale;
      const x2 = end.x - dx * scale;
      const y2 = end.y - dy * scale;
      return `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${t.muted}" stroke-width="2" marker-end="url(#arrow)"/>`;
    })
    .join("");
  const boxes = diagram.nodes
    .map((node, index) => {
      const center = centers[index];
      const rect = `<rect x="${center.x - boxWidth / 2}" y="${center.y - boxHeight / 2}" width="${boxWidth}" height="${boxHeight}" rx="4" fill="${t.surface}" stroke="${t.rule}" stroke-width="1.5"/>`;
      // The name is fitted to the box: twelve characters per line ran past its 170 px width.
      const text = textElement(center.x, center.y + 6, node, {
        maxChars: (boxWidth - 16) / fontSize,
        maxLines: Math.floor((boxHeight - 12) / Math.round(fontSize * 1.35)),
        fontSize,
        fill: t.ink,
      });
      return `<g>${rect}${text}</g>`;
    })
    .join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img"><defs><marker id="arrow" markerWidth="10" markerHeight="10" refX="8" refY="3" orient="auto" markerUnits="strokeWidth"><path d="M0,0 L0,6 L9,3 z" fill="${t.muted}"/></marker></defs>${edges}${boxes}</svg>`;
}

/** A bounded landscape strip for deck evidence panels and branching DAGs. */
export function renderDeckFlowSvg(diagram: FlowDiagram, theme: EditorialTheme = "paper"): string {
  const t = editorialThemes[theme];
  const indexOf = new Map(diagram.nodes.map((node, index) => [node, index]));
  const depths = flowDepths(diagram, 16);
  const layers = flowLayers(diagram, depths);
  const width = 960;
  const height = 220;
  const left = 40;
  const top = 16;
  const availableWidth = 880;
  const availableHeight = 188;
  const columnSlot = availableWidth / layers.length;
  const boxWidth = Math.min(176, columnSlot - 24);
  const maxRows = Math.max(...layers.map((layer) => layer.length));
  const rowSlot = Math.min(100, availableHeight / maxRows);
  const contentHeight = rowSlot * maxRows;
  const contentTop = top + (availableHeight - contentHeight) / 2;
  const boxHeight = Math.min(72, rowSlot - 12);
  const fontSize = Math.max(11, Math.min(16, Math.floor(boxWidth / 11)));
  const centers = diagram.nodes.map((node, index) => {
    const depth = depths[index];
    const layer = layers[depth];
    const row = layer.indexOf(node);
    return {
      x: left + columnSlot * depth + columnSlot / 2,
      y: contentTop + rowSlot * row + rowSlot / 2,
    };
  });
  let content = `<defs><marker id="deck-flow-arrow" markerWidth="10" markerHeight="10" refX="8" refY="3" orient="auto" markerUnits="strokeWidth"><path d="M0,0 L0,6 L9,3 z" fill="${t.muted}"/></marker></defs>`;
  diagram.edges.forEach(([from, to]) => {
    const fromIndex = indexOf.get(from);
    const toIndex = indexOf.get(to);
    if (fromIndex === undefined || toIndex === undefined || fromIndex === toIndex) return;
    const start = centers[fromIndex];
    const end = centers[toIndex];
    const dx = end.x - start.x;
    const dy = end.y - start.y;
    if (dx === 0 && dy === 0) return;
    const scale = Math.min(
      dx === 0 ? Number.POSITIVE_INFINITY : boxWidth / 2 / Math.abs(dx),
      dy === 0 ? Number.POSITIVE_INFINITY : boxHeight / 2 / Math.abs(dy),
    );
    content += `<line x1="${start.x + dx * scale}" y1="${start.y + dy * scale}" x2="${end.x - dx * scale}" y2="${end.y - dy * scale}" stroke="${t.muted}" stroke-width="2" marker-end="url(#deck-flow-arrow)"/>`;
  });
  diagram.nodes.forEach((node, index) => {
    const center = centers[index];
    content += `<rect x="${center.x - boxWidth / 2}" y="${center.y - boxHeight / 2}" width="${boxWidth}" height="${boxHeight}" rx="5" fill="${t.surface}" stroke="${t.rule}" stroke-width="1.5"/>`;
    content += textElement(center.x, center.y + 5, node, {
      maxChars: Math.max(2, Math.floor((boxWidth - 20) / fontSize)),
      maxLines: Math.max(1, Math.min(3, Math.floor((boxHeight - 16) / (fontSize * 1.35)))),
      fontSize,
      fill: t.ink,
    });
  });
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="流程图"><rect width="${width}" height="${height}" fill="${t.surface}"/>${content}</svg>`;
}

export function renderArchitectureSvg(diagram: ArchitectureDiagram, theme: EditorialTheme = "paper"): string {
  assertItems(diagram.layers, "Architecture layers");
  if (diagram.layers.length > 6) throw new Error("Architecture supports at most 6 layers");
  const t = editorialThemes[theme];
  const title = diagram.title ?? "分层架构";
  let content = diagramTitle(diagram.title, title, t.ink);
  const top = 92;
  const bottom = 500;
  const slot = (bottom - top) / diagram.layers.length;

  diagram.layers.forEach((layer, layerIndex) => {
    assertText(layer.label, `Architecture layer ${layerIndex + 1} label`);
    assertItems(layer.items, `Architecture layer ${layerIndex + 1} items`);
    if (layer.items.length > 8) throw new Error("Architecture layers support at most 8 items");
    const y = top + layerIndex * slot;
    const height = slot - 14;
    content += `<rect x="48" y="${y}" width="864" height="${height}" rx="8" fill="${t.surface}" stroke="${t.rule}"/>`;
    content += textElement(72, y + height / 2, layer.label, {
      maxChars: 7,
      maxLines: 3,
      fontSize: 18,
      fill: t.ink,
      anchor: "start",
      weight: 700,
    });
    const itemAreaX = 224;
    const itemAreaWidth = 664;
    const itemSlot = itemAreaWidth / layer.items.length;
    const itemHeight = Math.min(54, height - 20);
    const fontSize = Math.max(11, Math.min(16, Math.floor(itemSlot / 7)));
    layer.items.forEach((item, itemIndex) => {
      assertText(item, `Architecture layer ${layerIndex + 1} item ${itemIndex + 1}`);
      const x = itemAreaX + itemIndex * itemSlot + 6;
      const itemY = y + (height - itemHeight) / 2;
      content += `<rect x="${x}" y="${itemY}" width="${itemSlot - 12}" height="${itemHeight}" rx="4" fill="${t.accent}" fill-opacity="0.1" stroke="${t.accent}" stroke-opacity="0.45"/>`;
      content += textElement(x + (itemSlot - 12) / 2, itemY + itemHeight / 2 + 5, item, {
        maxChars: Math.max(2, Math.floor((itemSlot - 24) / fontSize)),
        maxLines: 2,
        fontSize,
        fill: t.ink,
      });
    });
  });
  return svgDocument(content, title, t.surface);
}

export function renderTimelineSvg(diagram: TimelineDiagram, theme: EditorialTheme = "paper"): string {
  assertItems(diagram.events, "Timeline events");
  if (diagram.events.length > 8) throw new Error("Timeline supports at most 8 events");
  const t = editorialThemes[theme];
  const title = diagram.title ?? "演进时间轴";
  let content = diagramTitle(diagram.title, title, t.ink);
  const axisY = 278;
  const startX = 88;
  const endX = 872;
  const step = diagram.events.length === 1 ? 0 : (endX - startX) / (diagram.events.length - 1);
  content += `<defs><marker id="timeline-arrow" markerWidth="10" markerHeight="10" refX="8" refY="3" orient="auto"><path d="M0,0 L0,6 L9,3 z" fill="${t.muted}"/></marker></defs><line x1="${startX}" y1="${axisY}" x2="${endX}" y2="${axisY}" stroke="${t.muted}" stroke-width="2" marker-end="url(#timeline-arrow)"/>`;
  const margin = 24;
  // The first and last event lean outward so a long label is not cut off by the canvas edge.
  const lean = 48;
  diagram.events.forEach((event, index) => {
    assertText(event.date, `Timeline event ${index + 1} date`);
    assertText(event.label, `Timeline event ${index + 1} label`);
    if (event.description !== undefined) assertText(event.description, `Timeline event ${index + 1} description`);
    const x = diagram.events.length === 1 ? DIAGRAM_WIDTH / 2 : startX + index * step;
    const above = index % 2 === 0;
    const anchor = diagram.events.length > 1 && index === 0 ? "start"
      : diagram.events.length > 1 && index === diagram.events.length - 1 ? "end" : "middle";
    const textX = anchor === "start" ? startX - lean : anchor === "end" ? endX + lean : x;
    // Width the text may take: out to the next event's column, never past the canvas margin.
    const available = anchor === "start"
      ? Math.min(DIAGRAM_WIDTH - margin - textX, startX + step - margin - textX)
      : anchor === "end"
        ? Math.min(textX - margin, textX - (endX - step + margin))
        : diagram.events.length === 1 ? DIAGRAM_WIDTH - 2 * margin : step - 16;
    const dateY = above ? axisY - 114 : axisY + 62;
    const labelY = above ? axisY - 72 : axisY + 104;
    const descriptionY = above ? axisY - 26 : axisY + 150;
    content += `<circle cx="${x}" cy="${axisY}" r="8" fill="${t.accent}" stroke="${t.surface}" stroke-width="3"/>`;
    const fitted = (fontSize: number) => available / fontSize;
    content += textElement(textX, dateY, event.date, { anchor, maxChars: fitted(15), maxLines: 1, fontSize: 15, fill: t.muted, weight: 700 });
    content += textElement(textX, labelY, event.label, { anchor, maxChars: fitted(19), maxLines: 2, fontSize: 19, fill: t.ink, weight: 700 });
    if (event.description) {
      content += textElement(textX, descriptionY, event.description, { anchor, maxChars: fitted(14), maxLines: 2, fontSize: 14, fill: t.muted });
    }
  });
  return svgDocument(content, title, t.surface);
}

export function renderStepsSvg(diagram: StepsDiagram, theme: EditorialTheme = "paper"): string {
  assertItems(diagram.items, "Steps items");
  if (diagram.items.length > 6) throw new Error("Steps supports at most 6 items");
  const t = editorialThemes[theme];
  const title = diagram.title ?? "线性步骤流";
  let content = diagramTitle(diagram.title, title, t.ink);
  content += `<defs><marker id="steps-arrow" markerWidth="10" markerHeight="10" refX="8" refY="3" orient="auto"><path d="M0,0 L0,6 L9,3 z" fill="${t.muted}"/></marker></defs>`;
  const left = 48;
  const totalWidth = 864;
  const gap = 34;
  const boxWidth = (totalWidth - gap * (diagram.items.length - 1)) / diagram.items.length;
  const boxY = 158;
  const boxHeight = 232;

  diagram.items.forEach((rawItem, index) => {
    const item = typeof rawItem === "string" ? { label: rawItem } : rawItem;
    assertText(item.label, `Step ${index + 1} label`);
    if (item.description !== undefined) assertText(item.description, `Step ${index + 1} description`);
    const x = left + index * (boxWidth + gap);
    if (index < diagram.items.length - 1) {
      const lineY = boxY + boxHeight / 2;
      content += `<line x1="${x + boxWidth + 5}" y1="${lineY}" x2="${x + boxWidth + gap - 7}" y2="${lineY}" stroke="${t.muted}" stroke-width="2" marker-end="url(#steps-arrow)"/>`;
    }
    const fontSize = Math.max(13, Math.min(20, Math.floor(boxWidth / 7)));
    content += `<rect x="${x}" y="${boxY}" width="${boxWidth}" height="${boxHeight}" rx="8" fill="${t.surface}" stroke="${t.rule}" stroke-width="1.5"/><circle cx="${x + boxWidth / 2}" cy="${boxY + 46}" r="21" fill="${t.accent}"/><text x="${x + boxWidth / 2}" y="${boxY + 53}" text-anchor="middle" font-family="${FONT_FAMILY}" font-size="19" font-weight="700" fill="${t.surface}">${index + 1}</text>`;
    content += textElement(x + boxWidth / 2, boxY + 112, item.label, {
      maxChars: Math.max(2, Math.floor((boxWidth - 24) / fontSize)),
      maxLines: 3,
      fontSize,
      fill: t.ink,
      weight: 700,
    });
    if (item.description) {
      content += textElement(x + boxWidth / 2, boxY + 184, item.description, {
        maxChars: Math.max(2, Math.floor((boxWidth - 24) / 14)),
        maxLines: 3,
        fontSize: 14,
        fill: t.muted,
      });
    }
  });
  return svgDocument(content, title, t.surface);
}

export function renderBarsSvg(
  labelsOrDiagram: string[] | BarsDiagram,
  valuesOrTheme: number[] | EditorialTheme = "paper",
  legacyTheme: EditorialTheme = "paper",
): string {
  const legacy = Array.isArray(labelsOrDiagram);
  const labels = legacy ? labelsOrDiagram : labelsOrDiagram.labels;
  const values = legacy ? valuesOrTheme as number[] : labelsOrDiagram.values;
  const theme = legacy ? legacyTheme : valuesOrTheme as EditorialTheme;
  if (!Array.isArray(values)) throw new Error("Bar values must be an array when using the legacy signature");
  if (labels.length !== values.length) throw new Error("Bar labels and values must have equal length");
  assertItems(labels, "Bar labels");
  assertItems(values, "Bar values");
  if (labels.length > 24) throw new Error("Bars supports at most 24 values");
  labels.forEach((label, index) => assertText(label, `Bar label ${index + 1}`));
  values.forEach((value, index) => {
    if (!Number.isFinite(value)) throw new Error(`Bar value ${index + 1} must be finite`);
  });
  const diagram = legacy ? undefined : labelsOrDiagram;
  const t = editorialThemes[theme];
  const title = diagram?.title ?? "数据对比";
  let content = diagramTitle(diagram?.title, title, t.ink);
  const left = 64;
  const right = 896;
  const top = 116;
  const bottom = 414;
  const plotHeight = bottom - top;
  const positiveMax = Math.max(0, ...values);
  const negativeMin = Math.min(0, ...values);
  const range = positiveMax - negativeMin;
  const zeroY = range === 0 ? bottom : top + (positiveMax / range) * plotHeight;
  const slot = (right - left) / values.length;
  const barWidth = Math.min(72, slot * 0.58);
  const fontSize = Math.max(9, Math.min(14, Math.floor(slot / 5)));
  content += `<line x1="${left}" y1="${zeroY}" x2="${right}" y2="${zeroY}" stroke="${t.rule}" stroke-width="1.5"/>`;

  values.forEach((value, index) => {
    const x = left + index * slot + (slot - barWidth) / 2;
    // Divide before subtracting so [-Number.MAX_VALUE, Number.MAX_VALUE] cannot overflow.
    const valueY = range === 0 ? zeroY : top + (positiveMax / range - value / range) * plotHeight;
    const y = Math.min(zeroY, valueY);
    const height = Math.abs(valueY - zeroY);
    const centerX = x + barWidth / 2;
    content += `<rect x="${x}" y="${y}" width="${barWidth}" height="${height}" rx="2" fill="${t.accent}" fill-opacity="${value < 0 ? "0.55" : "0.9"}"/>`;
    // The printed value is data: it is never cut short with an ellipsis. The type shrinks to
    // fit the bar's slot instead, so neighbouring labels do not run into each other.
    const printed = formatValue(value);
    content += textElement(centerX, value >= 0 ? y - 14 : y + height + 18, printed, {
      maxChars: Number.POSITIVE_INFINITY,
      maxLines: 1,
      fontSize: fitFontSize(printed, slot, 13, 9),
      fill: t.ink,
      weight: 700,
    });
    content += textElement(centerX, 456, labels[index], {
      maxChars: Math.max(2, Math.floor((slot - 8) / fontSize)),
      maxLines: 2,
      fontSize,
      fill: t.muted,
    });
  });
  if (diagram?.unit) {
    assertText(diagram.unit, "Bar unit");
    content += textElement(896, 92, diagram.unit, { maxChars: 20, fontSize: 14, fill: t.muted, anchor: "end" });
  }
  return svgDocument(content, title, t.surface);
}

export function renderKpiSvg(diagram: KpiDiagram, theme: EditorialTheme = "paper"): string {
  assertItems(diagram.items, "KPI items");
  if (diagram.items.length > 6) throw new Error("KPI supports at most 6 items");
  const t = editorialThemes[theme];
  const title = diagram.title ?? "关键指标";
  let content = diagramTitle(diagram.title, title, t.ink);
  const columns = diagram.items.length <= 3 ? diagram.items.length : Math.ceil(diagram.items.length / 2);
  const rows = Math.ceil(diagram.items.length / columns);
  const areaTop = 112;
  const areaBottom = 496;
  const gap = 20;
  const cardWidth = (864 - gap * (columns - 1)) / columns;
  const cardHeight = (areaBottom - areaTop - gap * (rows - 1)) / rows;

  diagram.items.forEach((item, index) => {
    assertText(item.label, `KPI item ${index + 1} label`);
    if (item.unit !== undefined) assertText(item.unit, `KPI item ${index + 1} unit`);
    if (item.note !== undefined) assertText(item.note, `KPI item ${index + 1} note`);
    const value = formatValue(item.value);
    const column = index % columns;
    const row = Math.floor(index / columns);
    const x = 48 + column * (cardWidth + gap);
    const y = areaTop + row * (cardHeight + gap);
    const centerX = x + cardWidth / 2;
    const combinedValue = item.unit ? `${value} ${item.unit}` : value;
    // A KPI value is data: it is never cut short with an ellipsis. The type shrinks to fit
    // the card instead, down to a floor; past that floor an extreme value may overflow.
    const preferredValueSize = rows === 1 ? 58 : 46;
    const valueSize = fitFontSize(combinedValue, cardWidth - 40, preferredValueSize, 14);
    content += `<rect x="${x}" y="${y}" width="${cardWidth}" height="${cardHeight}" rx="8" fill="${t.surface}" stroke="${t.rule}"/><rect x="${x}" y="${y}" width="5" height="${cardHeight}" rx="2" fill="${t.accent}"/>`;
    content += textElement(centerX, y + 42, item.label, {
      maxChars: (cardWidth - 40) / 19,
      maxLines: 1,
      fontSize: 19,
      fill: t.muted,
      weight: 700,
    });
    content += textElement(centerX, y + cardHeight * (rows === 1 ? 0.59 : 0.57), combinedValue, {
      maxChars: Number.POSITIVE_INFINITY,
      maxLines: 1,
      fontSize: valueSize,
      fill: t.ink,
      weight: 700,
    });
    if (item.note) {
      content += textElement(centerX, y + cardHeight - 28, item.note, {
        maxChars: (cardWidth - 40) / 14,
        maxLines: 1,
        fontSize: 14,
        fill: t.muted,
      });
    }
  });
  return svgDocument(content, title, t.surface);
}

/** Render a kind-discriminated diagram; legacy {nodes, edges} remains a flow. */
export function renderDiagramSvg(diagram: Diagram, theme: EditorialTheme = "paper"): string {
  if (!diagram || typeof diagram !== "object") throw new Error("Diagram must be an object");
  switch (diagram.kind) {
    case undefined:
    case "flow":
      if (!("nodes" in diagram) || !("edges" in diagram)) throw new Error("Flow diagrams require nodes and edges");
      return renderFlowSvg(diagram, theme);
    case "architecture":
      return renderArchitectureSvg(diagram, theme);
    case "timeline":
      return renderTimelineSvg(diagram, theme);
    case "steps":
      return renderStepsSvg(diagram, theme);
    case "bars":
      return renderBarsSvg(diagram, theme);
    case "kpi":
      return renderKpiSvg(diagram, theme);
    default:
      throw new Error(`Unsupported diagram kind: ${String((diagram as { kind?: unknown }).kind)}`);
  }
}

export const CETZ_IMPORT = '#import "@preview/cetz:0.3.4": canvas, draw';

/** A CeTZ flow is drawn on a single line, so it is bounded by the width of the text column. */
const CETZ_MAX_NODES = 12;
const CETZ_MAX_WIDTH_CM = 16.5;

export function renderCetzFlow(diagram: FlowDiagram, theme: EditorialTheme = "paper"): string {
  const t = editorialThemes[theme];
  const indexOf = new Map(diagram.nodes.map((node, index) => [node, index]));
  flowDepths(diagram, CETZ_MAX_NODES);
  for (const [from, to] of diagram.edges) {
    // The nodes sit in one row and are drawn over the edges: an edge pointing left, or back
    // to its own node, would be hidden under the boxes in between.
    if (indexOf.get(to)! <= indexOf.get(from)!) {
      throw new Error(`A CeTZ flow draws its nodes in one line, so every edge must point from an earlier node to a later one: ${JSON.stringify(from)} -> ${JSON.stringify(to)}. Use kind "flow" for branching or returning edges.`);
    }
  }
  const fontSize = 9;
  // Each box is sized from an estimate of its name (in cm: 9 pt type, 5 pt of padding on each
  // side, the same 0.72 cm height as before), so a long name stays inside its frame.
  const gap = 0.7;
  const cmPerPt = 2.54 / 72;
  const widths = diagram.nodes.map((node) => estimatedWidthEm(node) * fontSize * cmPerPt + 10 * cmPerPt);
  const boxHeight = 0.72;
  const total = widths.reduce((sum, width) => sum + width, 0) + gap * (widths.length - 1);
  if (total > CETZ_MAX_WIDTH_CM) {
    throw new Error(
      `A CeTZ flow is drawn on a single line and this one would be ${total.toFixed(1)} cm wide, more than the ${CETZ_MAX_WIDTH_CM} cm text column. Shorten the node names or use kind "flow".`,
    );
  }
  const centers: number[] = [];
  let cursor = -total / 2;
  for (const width of widths) {
    centers.push(cursor + width / 2);
    cursor += width + gap;
  }
  const round = (value: number) => Math.round(value * 100) / 100;
  const edgeCode = diagram.edges
    .map(([from, to]) => {
      const fromIndex = indexOf.get(from)!;
      const toIndex = indexOf.get(to)!;
      const start = centers[fromIndex]! + widths[fromIndex]! / 2;
      const end = centers[toIndex]! - widths[toIndex]! / 2;
      return `line((${round(start)}, 0), (${round(end)}, 0), stroke: rgb("${t.muted}"), mark: (end: "stealth"))`;
    })
    .join("\n");
  const nodeCode = diagram.nodes
    .map((node, index) => {
      const center = centers[index]!;
      return `rect((${round(center - widths[index]! / 2)}, ${-boxHeight / 2}), (${round(center + widths[index]! / 2)}, ${boxHeight / 2}), fill: rgb("${t.surface}"), stroke: 0.8pt + rgb("${t.rule}"))\ncontent((${round(center)}, 0), text(size: ${fontSize}pt, fill: rgb("${t.ink}"), ${JSON.stringify(node)}))`;
    })
    .join("\n");
  return `canvas({\n  import draw: *\n  ${edgeCode}\n  ${nodeCode}\n})`;
}
