import type { CriticCheck } from "./critic.ts";

export const PT_PER_MM = 72 / 25.4;
export const A4_WIDTH = 210 * PT_PER_MM;
export const A4_HEIGHT = 297 * PT_PER_MM;
export const GEOMETRY_EPS = 0.5;
type Rect = { x: number; y: number; width: number; height: number };
export type MeasuredFrame = Rect & { id: string; page: number };

export function region({ x, y, width, height }: Rect) {
  return { x, y, width, height, pageWidth: A4_WIDTH, pageHeight: A4_HEIGHT };
}

// Only explicitly measured foreground viewports participate. Backgrounds, anchors,
// outlines and the contents inside an intended artwork crop are not independent boxes.
export function checkFrames(frames: MeasuredFrame[]): CriticCheck[] {
  const issues: CriticCheck[] = [];
  const pages = new Map<number, MeasuredFrame[]>();
  for (const frame of frames) {
    const { id, page, x, y, width, height } = frame;
    const exceeds = Math.max(-x, -y, x + width - A4_WIDTH, y + height - A4_HEIGHT);
    if (exceeds > GEOMETRY_EPS) {
      issues.push({ id: `a4-frame-clipped-${id}-${page}`, nodeId: id, page, status: "error", region: region(frame),
        message: `第 ${page} 页 图框越出纸张 ${exceeds.toFixed(1)} pt，成品会裁切。` });
    }
    const samePage = pages.get(page) ?? [];
    samePage.push(frame); pages.set(page, samePage);
  }
  for (const [page, samePage] of pages) {
    const sorted = samePage.sort((a,b) => a.x - b.x || a.y - b.y || a.id.localeCompare(b.id));
    for (let i = 0; i < sorted.length; i++) {
      const a = sorted[i];
      for (let j = i + 1; j < sorted.length; j++) {
        const b = sorted[j];
        if (b.x >= a.x + a.width - GEOMETRY_EPS) break;
        if (a.id === b.id) continue;
        const x = b.x, y = Math.max(a.y, b.y);
        const width = Math.min(a.x + a.width, b.x + b.width) - x;
        const height = Math.min(a.y + a.height, b.y + b.height) - y;
        if (width <= GEOMETRY_EPS || height <= GEOMETRY_EPS) continue;
        issues.push({ id: `a4-frame-overlap-${a.id}-${b.id}-${page}`, nodeId: a.id, relatedNodeId: b.id, page, status: "error",
          region: region({ x, y, width, height }), message: `第 ${page} 页 两个图框重叠 ${width.toFixed(1)} × ${height.toFixed(1)} pt。` });
      }
    }
  }
  return issues;
}
