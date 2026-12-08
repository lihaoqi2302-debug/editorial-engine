import { listItemBlocks, listItemRuns, type EditorialNode, type InlineRun } from "@editorial/semantic-schema";
import { z } from "zod";

export interface ReportLayoutTarget {
  id: string;
  kind: "image" | "feature-text" | "table-header" | "note-start" | "note-end";
  count?: number;
}

function containsImage(runs: InlineRun[]): boolean {
  return runs.some((run) => run.type === "image");
}

export function reportLayoutTargets(nodes: EditorialNode[]): ReportLayoutTarget[] {
  return nodes.flatMap((node): ReportLayoutTarget[] => {
    const image: ReportLayoutTarget = { id: node.id, kind: "image" };
    switch (node.type) {
      case "feature-spread":
        return [image, { id: node.id, kind: "feature-text", count: 2 }];
      case "image":
      case "advanced-image":
        return [image];
      case "cross-grid":
        return node.cells.some((cell) => cell.kind === "image" || containsImage(cell.body)) ? [image] : [];
      case "thesis-page":
        return containsImage(node.statement) || containsImage(node.support ?? []) ? [image] : [];
      case "marginalia":
        return [
          { id: node.id, kind: "note-start" }, { id: node.id, kind: "note-end" },
          ...node.body.flatMap((block, index): ReportLayoutTarget[] =>
            block.type === "table" ? [{ id: `${node.id}-table-${index + 1}`, kind: "table-header" }] : []),
        ];
      case "table":
        return [{ id: node.id, kind: "table-header" }];
      case "heading":
      case "paragraph":
      case "quote":
      case "callout":
        return containsImage(node.runs) ? [image] : [];
      case "list":
        return [
          ...(node.items.some((item) => containsImage(listItemRuns(item))) ? [image] : []),
          ...node.items.flatMap((item) => reportLayoutTargets(listItemBlocks(item))),
        ];
      default:
        return [];
    }
  });
}

export function needsReportLayout(nodes: EditorialNode[]): boolean {
  return reportLayoutTargets(nodes).length > 0;
}

export const reportLayoutQuery = `{
  let markers = query(<editorial-a4-layout>).map(it => it.value)
  let notes = query(<editorial-marginalia-anchor>).map(it => {
    let anchor = it.value
    (
      id: anchor.id,
      kind: if anchor.at("end", default: false) { "note-end" } else { "note-start" },
      page: anchor.page,
      x: anchor.position.x.pt(), y: anchor.position.y.pt(),
    )
  })
  let prefix = "editorial-a4-image:"
  let images = query(figure).filter(it => it.has("label") and str(it.label).starts-with(prefix)).map(it => {
    let pos = it.location().position()
    (id: str(it.label).slice(prefix.len()), kind: "image", page: pos.page, y: pos.y.pt())
  })
  markers + notes + images
}`;

const position = { id: z.string(), page: z.number().int().positive(), x: z.number().finite().optional(), y: z.number().finite() };
const imageGeometrySchema = z.object({
  widthPt: z.number().finite().positive(),
  heightPt: z.number().finite().positive(),
  fit: z.enum(["contain", "cover", "stretch"]),
  intrinsicAspect: z.number().finite().positive().optional(),
});
export type ReportImageGeometry = z.infer<typeof imageGeometrySchema>;

const markerSchema = z.discriminatedUnion("kind", [
  z.object({ ...position, kind: z.literal("frame"), x: z.number().finite(), width: z.number().finite().positive(), height: z.number().finite().positive() }),
  z.object({
    ...position,
    kind: z.enum(["image", "table-header", "table-row", "note-start", "note-end"]),
    source: z.string().optional(),
    geometry: imageGeometrySchema.optional(),
  }),
  z.object({
    ...position, kind: z.literal("feature-text"), width: z.number().finite().positive().optional(),
    height: z.number().finite().nonnegative(), available: z.number().finite().nonnegative(),
  }),
]);

export const reportLayoutSchema = z.object({
  version: z.literal(1),
  markers: z.array(markerSchema),
});

export type ReportLayout = z.infer<typeof reportLayoutSchema>;
export const reportLayoutPath = (pdfPath: string): string => `${pdfPath}.layout.json`;
