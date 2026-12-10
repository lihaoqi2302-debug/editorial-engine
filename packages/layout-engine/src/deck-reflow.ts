import { createHash } from "node:crypto";
import { textFromRuns, type EditorialDocument, type EditorialNode, type InlineRun } from "@editorial/semantic-schema";
import { runMoonBit } from "../../moonbit-bridge.ts";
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

type NodeSplitPlan =
  | { kind: "list-items"; at: number; nextStart?: number }
  | { kind: "table-rows"; at: number }
  | { kind: "text-runs"; run: number; graphemesBeforeCut: number };

type SlidePlan =
  | { kind: "keep" }
  | { kind: "unresolved" }
  | { kind: "node-boundary"; groups: [start: number, end: number][] }
  | NodeSplitPlan;

const graphemeSegmenter = new Intl.Segmenter("und", { granularity: "grapheme" });

function graphemeCount(run: InlineRun): number | null {
  if (run.type === "image") return null;
  let count = 0;
  for (const _ of graphemeSegmenter.segment(run.text)) count += 1;
  return count;
}

function describeNode(node: EditorialNode) {
  switch (node.type) {
    case "paragraph":
    case "quote":
      return { kind: "text", runLengths: node.runs.map(graphemeCount) };
    case "list":
      return {
        kind: "list",
        length: node.items.length,
        ordered: node.ordered,
        start: node.start === undefined ? undefined : encodeNumber(node.start),
      };
    case "table":
      return { kind: "table", length: node.rows.length };
    default:
      return undefined;
  }
}

// MoonBit's Double decoder accepts strings for non-finite numbers, which JSON otherwise drops.
function encodeNumber(value: number): number | string {
  return Number.isFinite(value) ? value : String(value);
}

function describeSlide(slide: DeckSlide, measurement: DeckSlideMeasurement | undefined) {
  return {
    nodeCount: slide.nodes.length,
    measurement: measurement && {
      overflowPt: encodeNumber(measurement.overflowPt),
      titleOverflowPt: encodeNumber(measurement.titleOverflowPt),
      bodyHeight: encodeNumber(measurement.bodyHeight),
      bodyAvailableHeight: encodeNumber(measurement.bodyAvailableHeight),
    },
    node: measurement && slide.nodes.length === 1 ? describeNode(slide.nodes[0]) : undefined,
  };
}

function splitPlannedRuns(runs: InlineRun[], plan: Extract<NodeSplitPlan, { kind: "text-runs" }>): [InlineRun[], InlineRun[]] {
  const splitRun = runs[plan.run];
  if (splitRun.type === "image") throw new Error("Deck reflow plan cuts through an inline image");

  // Intl reports UTF-16 indices. MoonBit chooses the grapheme boundary within the original run.
  let cut = splitRun.text.length;
  let index = 0;
  for (const segment of graphemeSegmenter.segment(splitRun.text)) {
    if (index === plan.graphemesBeforeCut) {
      cut = segment.index;
      break;
    }
    index += 1;
  }

  const left = structuredClone(runs.slice(0, plan.run + 1));
  const right = structuredClone(runs.slice(plan.run + 1));
  if (cut < splitRun.text.length) {
    left[left.length - 1] = { ...structuredClone(splitRun), text: splitRun.text.slice(0, cut) };
    right.unshift({ ...structuredClone(splitRun), text: splitRun.text.slice(cut) });
  }
  return [left, right];
}

function applyNodeSplit(node: EditorialNode, plan: NodeSplitPlan): [EditorialNode, EditorialNode] {
  const leftId = `${node.id}-a`;
  const rightId = `${node.id}-b`;
  switch (plan.kind) {
    case "text-runs": {
      if (node.type !== "paragraph" && node.type !== "quote") break;
      const [left, right] = splitPlannedRuns(node.runs, plan);
      return [
        { ...structuredClone(node), id: leftId, runs: left },
        { ...structuredClone(node), id: rightId, runs: right },
      ];
    }
    case "list-items":
      if (node.type !== "list") break;
      return [
        { ...structuredClone(node), id: leftId, items: structuredClone(node.items.slice(0, plan.at)) },
        {
          ...structuredClone(node),
          id: rightId,
          items: structuredClone(node.items.slice(plan.at)),
          ...(plan.nextStart === undefined ? {} : { start: plan.nextStart }),
        },
      ];
    case "table-rows":
      if (node.type !== "table") break;
      return [
        { ...structuredClone(node), id: leftId, rows: structuredClone(node.rows.slice(0, plan.at)) },
        { ...structuredClone(node), id: rightId, rows: structuredClone(node.rows.slice(plan.at)) },
      ];
  }
  throw new Error(`Deck reflow plan ${plan.kind} does not apply to ${node.type}`);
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
  const plans = runMoonBit<SlidePlan[]>("reflow", slides.map((slide, index) => describeSlide(slide, measurements[index])));

  slides.forEach((slide, index) => {
    const plan = plans[index];
    if (slide.titleNode) children.push(slide.titleNode);
    if (plan.kind === "keep" || plan.kind === "unresolved") {
      if (plan.kind === "unresolved") unresolved.push(index + 1);
      children.push(...slide.nodes);
      return;
    }

    const groups = plan.kind === "node-boundary"
      ? plan.groups.map(([start, end]) => slide.nodes.slice(start, end))
      : applyNodeSplit(slide.nodes[0], plan).map((node) => [node]);
    const groupPlans = groups.map((group, groupIndex) => ({
      originals: group,
      rendered: group.map((node) => groupIndex === 0 ? node : cloneNode(node, `reflow-${groupIndex + 1}`)),
    }));
    groupPlans.forEach((plan, groupIndex) => {
      if (groupIndex > 0) children.push(continuationHeading(slide, document, baseTitles));
      children.push(...plan.rendered);
    });
    if (plan.kind !== "node-boundary") {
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
      nodeId: slide.nodes[0].id,
      strategy: plan.kind,
      resultingSlides: groups.length,
    });
  });

  // Continuation numbering is finalised once, over the whole document, in reading order.
  renumberContinuationHeadings(children, document, baseTitles);

  // An unsplittable slide is local to that slide: it must not prevent successful candidates from
  // being measured and split again. `changed` remains the legacy "overflow was handled" signal.
  const canContinue = changes.length > 0;
  const changed = canContinue || unresolved.length > 0;
  return { document: { ...document, children }, changed, canContinue, changes, unresolved, sourceNodeMap };
}
