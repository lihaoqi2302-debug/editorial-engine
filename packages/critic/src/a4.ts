import { existsSync, readFileSync } from "node:fs";
import { reportLayoutPath, reportLayoutSchema, reportLayoutTargets, type ReportLayout } from "@editorial/layout-engine";
import type { EditorialDocument } from "@editorial/semantic-schema";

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

type A4Observation =
  | { status: "not-needed" | "not-run" }
  | { status: "unavailable"; error: string }
  | { status: "loaded"; targets: ReturnType<typeof reportLayoutTargets>; markers: ReportLayout["markers"] };

export function observeA4Layout(document: EditorialDocument, pdfPath: string | undefined): A4Observation {
  const targets = reportLayoutTargets(document.children);
  if (!targets.length) return { status: "not-needed" };
  if (!pdfPath) return { status: "not-run" };

  try {
    const path = reportLayoutPath(pdfPath);
    if (!existsSync(path)) throw new Error("缺少 A4 .layout.json");
    const { markers } = reportLayoutSchema.parse(JSON.parse(readFileSync(path, "utf8")));
    return { status: "loaded", targets, markers };
  } catch (error) {
    return { status: "unavailable", error: (error as Error).message };
  }
}
