import { createHash } from "node:crypto";
import { textFromRuns, type EditorialDocument, type EditorialNode, type InlineRun } from "@editorial/semantic-schema";
import type { DeckSlideMeasurement } from "./measure.ts";
import { splitDeckSlides, type DeckSlide } from "./typst.ts";

export interface DeckReflowChange {
  sourceSlide: number;
  nodeId: string;
  strategy: "node-boundary" | "list-items" | "table-rows" | "text-runs";
  resultingSlides: number;
}

export interface DeckReflowResult {
  document: EditorialDocument;
  /** Legacy signal: at least one overflowing slide was inspected, even if none could be split. */
  changed: boolean;
  /** True when this pass produced a new candidate that another measurement pass can continue from. */
  canContinue: boolean;
  changes: DeckReflowChange[];
  unresolved: number[];
  /** Source node id -> ids of the nodes it was split or cloned into in this pass. */
  sourceNodeMap: Record<string, string[]>;
}

function cloneNode(node: EditorialNode, suffix: string): EditorialNode {
  return { ...structuredClone(node), id: `${node.id}-${suffix}` };
}

function splitNodes(nodes: EditorialNode[], count: number): EditorialNode[][] {
  if (count < 2 || nodes.length < 2) return [nodes];
  const groups: EditorialNode[][] = [];
  const size = Math.ceil(nodes.length / count);
  for (let index = 0; index < nodes.length; index += size) groups.push(nodes.slice(index, index + size));
  return groups;
}

const graphemeSegmenter = new Intl.Segmenter("und", { granularity: "grapheme" });

function splitInlineRuns(runs: InlineRun[], ratio = 0.5): [InlineRun[], InlineRun[]] | undefined {
  if (runs.some((run) => run.type === "image")) return undefined;
  const graphemes = runs.map((run) => run.type === "image" ? [] : Array.from(graphemeSegmenter.segment(run.text), (part) => part.segment));
  const total = graphemes.reduce((sum, parts) => sum + parts.length, 0);
  if (total < 2) return undefined;
  const cut = Math.max(1, Math.min(total - 1, Math.floor(total * ratio)));
  const left: InlineRun[] = [];
  const right: InlineRun[] = [];
  let used = 0;
  for (const [index, run] of runs.entries()) {
    if (run.type === "image") return undefined;
    const parts = graphemes[index];
    const remaining = cut - used;
    if (remaining <= 0) {
      right.push(structuredClone(run));
    } else if (remaining >= parts.length) {
      left.push(structuredClone(run));
      used += parts.length;
    } else {
      left.push({ ...structuredClone(run), text: parts.slice(0, remaining).join("") });
      right.push({ ...structuredClone(run), text: parts.slice(remaining).join("") });
      used += remaining;
    }
  }
  return left.length && right.length ? [left, right] : undefined;
}

function splitNode(node: EditorialNode): [EditorialNode, EditorialNode] | undefined {
  if (node.type === "paragraph" || node.type === "quote") {
    const parts = splitInlineRuns(node.runs);
    if (!parts) return undefined;
    return [
      { ...structuredClone(node), id: `${node.id}-a`, runs: parts[0] },
      { ...structuredClone(node), id: `${node.id}-b`, runs: parts[1] },
    ];
  }
  if (node.type === "list" && node.items.length >= 2) {
    const middle = Math.ceil(node.items.length / 2);
    return [
      { ...structuredClone(node), id: `${node.id}-a`, items: structuredClone(node.items.slice(0, middle)) },
      {
        ...structuredClone(node),
        id: `${node.id}-b`,
        items: structuredClone(node.items.slice(middle)),
        ...(node.ordered ? { start: (node.start ?? 1) + middle } : {}),
      },
    ];
  }
  if (node.type === "table" && node.rows.length >= 2) {
    const middle = Math.ceil(node.rows.length / 2);
    return [
      { ...structuredClone(node), id: `${node.id}-a`, rows: structuredClone(node.rows.slice(0, middle)) },
      { ...structuredClone(node), id: `${node.id}-b`, rows: structuredClone(node.rows.slice(middle)) },
    ];
  }
  return undefined;
}

const CONTINUATION_SUFFIX = /(?:[（(]续\s*\d+[）)])+$/u;

/** Drops one or more stacked "（续 N）" suffixes so multi-round splits never compound titles. */
function stripContinuationSuffix(text: string): string {
  return text.replace(CONTINUATION_SUFFIX, "").trimEnd();
}

/** Resolves the original (unsuffixed) title behind a continuation chain. */
function continuationBaseTitle(document: EditorialDocument, of: string, fallback: string): string {
  const original = document.children.find((node) => node.id === of && node.type === "heading");
  const text = original?.type === "heading" ? textFromRuns(original.runs) : fallback;
  return stripContinuationSuffix(text) || stripContinuationSuffix(fallback) || fallback;
}

/**
 * Builds the extra title node for one continuation group.
 *
 * The numbering written here is provisional: `renumberContinuationHeadings` rewrites every
 * continuation heading of the document in a single pass before the result is returned.
 */
function continuationHeading(slide: DeckSlide, document: EditorialDocument, baseTitles: Map<string, string>): EditorialNode {
  const source = slide.titleNode;
  const inherited = source?.type === "heading" ? source.continuation : undefined;
  const of = inherited?.of ?? source?.id ?? `slide-${createHash("sha256").update(slide.title).digest("hex").slice(0, 12)}`;
  const baseTitle = continuationBaseTitle(document, of, stripContinuationSuffix(slide.title));
  baseTitles.set(of, baseTitle);
  if (source?.type === "heading") {
    return {
      ...structuredClone(source),
      id: `${of}-continued-0`,
      runs: [{ type: "text", text: baseTitle }],
      continuation: { of, part: 0 },
    };
  }
  const semantic = { type: "heading", depth: 2, text: baseTitle };
  return {
    id: `heading-${createHash("sha256").update(JSON.stringify({ ...semantic, of })).digest("hex").slice(0, 12)}`,
    type: "heading",
    depth: 2,
    runs: [{ type: "text", text: baseTitle }],
    continuation: { of, part: 0 },
  };
}

/**
 * Numbers continuation headings absolutely per original heading, in document order.
 *
 * Auto reflow runs for several rounds and may re-split an already continued page. A per-slide
 * local counter rebased from the inherited part then produced the same "（续 N）" twice (and the
 * same `${source.id}-continued-N` id twice) within one round. Absolute numbering keeps
 * `continuation.part` at 1..n without duplicates or gaps for every `continuation.of`.
 */
function renumberContinuationHeadings(
  children: EditorialNode[],
  document: EditorialDocument,
  baseTitles: Map<string, string>,
): void {
  const counts = new Map<string, number>();
  children.forEach((node, index) => {
    if (node.type !== "heading" || !node.continuation) return;
    const of = node.continuation.of;
    const part = (counts.get(of) ?? 0) + 1;
    counts.set(of, part);
    const baseTitle = continuationBaseTitle(document, of, baseTitles.get(of) ?? stripContinuationSuffix(textFromRuns(node.runs)));
    children[index] = {
      ...node,
      id: `${of}-continued-${part}`,
      runs: [{ type: "text", text: `${baseTitle}（续 ${part}）` }],
      continuation: { of, part },
    };
  });
}

function needsSplit(measurement: DeckSlideMeasurement): boolean {
  return measurement.overflowPt > 0.01 || measurement.titleOverflowPt > 0.01;
}

/** Deterministically splits only physically overflowing slides. Whitespace warnings remain editorial decisions. */
export function reflowDeckDocument(
  document: EditorialDocument,
  measurements: DeckSlideMeasurement[],
): DeckReflowResult {
  if (document.mode !== "deck") throw new Error("Deck reflow requires a deck document");
  const slides = splitDeckSlides(document);
  const children: EditorialNode[] = [];
  const changes: DeckReflowChange[] = [];
  const unresolved: number[] = [];
  const sourceNodeMap: Record<string, string[]> = {};
  /** `continuation.of` -> original title, captured while groups are generated. */
  const baseTitles = new Map<string, string>();
  let changed = false;

  slides.forEach((slide, index) => {
    const measurement = measurements[index];
    if (!measurement || !needsSplit(measurement)) {
      if (slide.titleNode) children.push(slide.titleNode);
      children.push(...slide.nodes);
      return;
    }
    changed = true;
    if (measurement.titleOverflowPt > 0.01) {
      unresolved.push(index + 1);
      if (slide.titleNode) children.push(slide.titleNode);
      children.push(...slide.nodes);
      return;
    }

    const count = Math.max(2, Math.ceil(measurement.bodyHeight / Math.max(1, measurement.bodyAvailableHeight * 0.8)));
    let groups = splitNodes(slide.nodes, count);
    let splitParts: [EditorialNode, EditorialNode] | undefined;
    if (groups.length === 1 && slide.nodes.length === 1) {
      splitParts = splitNode(slide.nodes[0]);
      if (splitParts) groups = [[splitParts[0]], [splitParts[1]]];
    }
    if (groups.length < 2) {
      unresolved.push(index + 1);
      if (slide.titleNode) children.push(slide.titleNode);
      children.push(...slide.nodes);
      return;
    }
    if (slide.titleNode) children.push(slide.titleNode);
    const groupPlans = groups.map((group, groupIndex) => ({
      originals: group,
      rendered: group.map((node) => groupIndex === 0 ? node : cloneNode(node, `reflow-${groupIndex + 1}`)),
    }));
    groupPlans.forEach((plan, groupIndex) => {
      if (groupIndex > 0) children.push(continuationHeading(slide, document, baseTitles));
      children.push(...plan.rendered);
    });
    if (splitParts) {
      sourceNodeMap[slide.nodes[0].id] = [groupPlans[0].rendered[0].id, groupPlans[1].rendered[0].id];
    } else {
      groupPlans.forEach((plan, groupIndex) => {
        if (groupIndex === 0) return;
        plan.originals.forEach((node, nodeIndex) => {
          const ids = (sourceNodeMap[node.id] ??= [node.id]);
          ids.push(plan.rendered[nodeIndex].id);
        });
      });
    }
    changes.push({
      sourceSlide: index + 1,
      nodeId: slide.nodes[0]?.id ?? slide.titleNode?.id ?? slide.title,
      strategy: slide.nodes.length > 1 ? "node-boundary" : slide.nodes[0]?.type === "list" ? "list-items" : slide.nodes[0]?.type === "table" ? "table-rows" : "text-runs",
      resultingSlides: groups.length,
    });
  });

  // Continuation numbering is finalised once, over the whole document, in reading order.
  renumberContinuationHeadings(children, document, baseTitles);

  // An unsplittable slide is local to that slide: it must not prevent successful candidates from
  // being measured and split again. `changed` remains the legacy "overflow was handled" signal.
  const canContinue = changes.length > 0;
  return { document: { ...document, children }, changed, canContinue, changes, unresolved, sourceNodeMap };
}
