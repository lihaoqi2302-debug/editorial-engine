import { existsSync, readFileSync } from "node:fs";
import { reportLayoutPath, reportLayoutSchema, reportLayoutTargets, type ReportImageGeometry, type ReportLayout } from "@editorial/layout-engine";
import type { EditorialDocument } from "@editorial/semantic-schema";
import type { CriticCheck } from "./critic.ts";
import { checkFrames, region, PT_PER_MM, type MeasuredFrame } from "./frame-check.ts";

export interface A4TableCoverage {
  nodeId: string;
  pages: number[];
  headerPages: number[];
}

export interface A4LayoutChecks {
  status: "not-needed" | "not-run" | "complete" | "unavailable";
  tables: A4TableCoverage[];
  notes: number;
  featurePanes: number;
}

export interface ImagePlacement extends ReportImageGeometry {
  page: number;
}

const PAGE_BOTTOM = 277 / 25.4 * 72;
const TOLERANCE_PT = 0.5;

export function imagePageKey(id: string, source: string): string {
  return `${id}\0${source}`;
}

export function checkA4Layout(document: EditorialDocument, pdfPath: string | undefined, errors: CriticCheck[]) {
  const metrics: A4LayoutChecks = { status: "not-needed", tables: [], notes: 0, featurePanes: 0 };
  const imagePages = new Map<string, number>();
  const imagePlacements = new Map<string, ImagePlacement[]>();
  const targets = reportLayoutTargets(document.children);
  if (!targets.length) return { metrics, imagePages, imagePlacements };
  metrics.status = "not-run";
  if (!pdfPath) return { metrics, imagePages, imagePlacements };

  const path = reportLayoutPath(pdfPath);
  let layout: ReportLayout;
  try {
    if (!existsSync(path)) throw new Error("缺少 A4 .layout.json");
    layout = reportLayoutSchema.parse(JSON.parse(readFileSync(path, "utf8")));
    const counts = new Map<string, number>();
    for (const { id, kind } of layout.markers) {
      const key = `${kind}:${id}`;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    const missing = targets.find(({ id, kind, count }) => (counts.get(`${kind}:${id}`) ?? 0) < (count ?? 1));
    if (missing) throw new Error(`缺少 ${missing.id} 的 ${missing.kind} 定位数据`);
  } catch (error) {
    metrics.status = "unavailable";
    errors.push({ id: "a4-layout", status: "error", message: `无法复核 A4 版面：${(error as Error).message}` });
    return { metrics, imagePages, imagePlacements };
  }
  metrics.status = "complete";
  const frames: MeasuredFrame[] = [];
  const byPage = (a: number, b: number) => a - b;
  const tables = new Map<string, { rows: Set<number>; headers: Set<number> }>();
  const notes = new Map<string, { start?: ReportLayout["markers"][number]; end?: ReportLayout["markers"][number] }>();
  const addError = (id: string, nodeId: string, page: number, message: string, location?: CriticCheck["region"], relatedNodeId?: string) => {
    errors.push({ id: `a4-${id}-${nodeId}-${page}`, nodeId, page, ...(location && { region: location }), ...(relatedNodeId && { relatedNodeId }), status: "error", message: `第 ${page} 页 ${message}` });
  };

  for (const marker of layout.markers) {
    const { id, kind, page } = marker;
    switch (kind) {
      case "frame": frames.push(marker); break;
      case "image": {
        const key = marker.source ? imagePageKey(id, marker.source) : id;
        if (!imagePages.has(key)) imagePages.set(key, page);
        if (marker.geometry) {
          const placements = imagePlacements.get(key) ?? [];
          placements.push({ page, ...marker.geometry });
          imagePlacements.set(key, placements);
        }
        break;
      }
      case "feature-text":
        metrics.featurePanes += 1;
        if (marker.height > marker.available + TOLERANCE_PT) {
          addError("feature-overflow", id, page, `图文跨页的文本栏超出 ${(marker.height - marker.available).toFixed(1)} pt`,
            marker.x !== undefined && marker.width ? region({ x: marker.x, y: marker.y + marker.available, width: marker.width, height: marker.height - marker.available }) : undefined);
        }
        break;
      case "table-header":
      case "table-row": {
        const table = tables.get(id) ?? { rows: new Set(), headers: new Set() };
        (kind === "table-header" ? table.headers : table.rows).add(page);
        tables.set(id, table);
        break;
      }
      case "note-start":
      case "note-end": {
        const note = notes.get(id) ?? {};
        if (kind === "note-start") note.start = marker;
        else note.end = marker;
        notes.set(id, note);
        break;
      }
    }
  }

  errors.push(...checkFrames(frames));
  for (const [nodeId, { rows, headers }] of tables) {
    for (const page of rows) {
      if (!headers.has(page)) addError("table-header", nodeId, page, "跨页表格缺少表头");
    }
    metrics.tables.push({ nodeId, pages: [...rows].sort(byPage), headerPages: [...headers].sort(byPage) });
  }

  metrics.notes = notes.size;
  const sortedNotes = [...notes.values()].sort((a, b) =>
    (a.start?.page ?? 0) - (b.start?.page ?? 0) || (a.start?.y ?? 0) - (b.start?.y ?? 0));
  let previousEnd: { id: string; page: number; y: number } | undefined;
  for (const { start, end } of sortedNotes) {
    if (!start || !end) {
      const marker = (start ?? end)!;
      addError("note-bounds", marker.id, marker.page, "边注定位不完整");
      continue;
    }
    if (end.y > PAGE_BOTTOM + TOLERANCE_PT) addError("note-bounds", end.id, end.page, "边注越过页底安全区");
    if (previousEnd && (start.page < previousEnd.page
      || (start.page === previousEnd.page && start.y + TOLERANCE_PT < previousEnd.y))) {
      addError("note-overlap", start.id, start.page, "边注与上一条边注重叠", start.x !== undefined && start.page === previousEnd.page ? region({ x: start.x, y: start.y, width: 34 * PT_PER_MM, height: Math.max(0, Math.min(previousEnd.y, end.page === start.page ? end.y : previousEnd.y) - start.y) }) : undefined, previousEnd.id);
    }
    if (!previousEnd || end.page > previousEnd.page || (end.page === previousEnd.page && end.y > previousEnd.y)) {
      previousEnd = end;
    }
  }
  return { metrics, imagePages, imagePlacements };
}
