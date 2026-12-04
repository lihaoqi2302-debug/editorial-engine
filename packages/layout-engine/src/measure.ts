import { existsSync, readFileSync, writeFileSync } from "node:fs";
export const DECK_MIN_WHITESPACE_RATIO = 0.45;

export interface DeckSlideMeasurement {
  slide: number;
  layout: string;
  titleHeight: number;
  bodyHeight: number;
  bodyWidth: number;
  availableHeight: number;
  bodyAvailableHeight: number;
  titleOverflowPt: number;
  contentHeight: number;
  fillRatio: number;
  whitespaceRatio: number;
  overflowPt: number;
}

export interface DeckMeasurementReport {
  version: 1;
  source: "typst-context-measure";
  protocol: "eval";
  unit: "pt";
  minWhitespaceRatio: number;
  measurementDurationMs: number;
  slides: DeckSlideMeasurement[];
}

interface RawMeasurement {
  slide: number;
  layout: string;
  titleHeight: number;
  bodyHeight: number;
  bodyWidth: number;
  availableHeight: number;
  bodyAvailableHeight: number;
}

function finiteNumber(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) throw new Error(`Invalid Typst measurement field: ${field}`);
  return value;
}

export function normalizeDeckMeasurements(input: unknown, measurementDurationMs = 0): DeckMeasurementReport {
  if (!Array.isArray(input)) throw new Error("Typst slide measurement output must be an array");
  const slides = input.map((item): DeckSlideMeasurement => {
    if (!item || typeof item !== "object") throw new Error("Invalid Typst slide measurement entry");
    const raw = item as RawMeasurement;
    const slide = finiteNumber(raw.slide, "slide");
    if (!Number.isInteger(slide) || slide < 1 || typeof raw.layout !== "string") {
      throw new Error("Invalid Typst slide number or layout");
    }
    const titleHeight = finiteNumber(raw.titleHeight, "titleHeight");
    const bodyHeight = finiteNumber(raw.bodyHeight, "bodyHeight");
    const bodyWidth = finiteNumber(raw.bodyWidth, "bodyWidth");
    const availableHeight = finiteNumber(raw.availableHeight, "availableHeight");
    const bodyAvailableHeight = finiteNumber(raw.bodyAvailableHeight, "bodyAvailableHeight");
    if (availableHeight <= 0) throw new Error(`Slide ${slide} has no measurable content area`);
    const contentHeight = bodyAvailableHeight === availableHeight
      ? Math.max(titleHeight, bodyHeight)
      : titleHeight + (availableHeight - bodyAvailableHeight) + bodyHeight;
    const fillRatio = contentHeight / availableHeight;
    return {
      slide,
      layout: raw.layout,
      titleHeight,
      bodyHeight,
      bodyWidth,
      availableHeight,
      bodyAvailableHeight,
      titleOverflowPt: Math.max(0, titleHeight - availableHeight),
      contentHeight,
      fillRatio,
      whitespaceRatio: Math.max(0, 1 - fillRatio),
      overflowPt: Math.max(0, bodyHeight - bodyAvailableHeight),
    };
  });
  return {
    version: 1,
    source: "typst-context-measure",
    protocol: "eval",
    unit: "pt",
    minWhitespaceRatio: DECK_MIN_WHITESPACE_RATIO,
    measurementDurationMs,
    slides,
  };
}

export function deckMeasurementsPath(pdfPath: string): string {
  return `${pdfPath}.measurements.json`;
}

export function writeDeckMeasurements(pdfPath: string, report: DeckMeasurementReport): string {
  const path = deckMeasurementsPath(pdfPath);
  const serialized = JSON.stringify(report, null, 2);
  writeFileSync(path, serialized, "utf8");
  return path;
}

/** Merges an already-parsed existing report with a replacement (no filesystem access). */
export function mergeDeckMeasurementReports(
  existing: DeckMeasurementReport,
  replacement: DeckMeasurementReport,
): DeckMeasurementReport {
  if (existing.slides.length === 0) throw new Error("Existing deck measurements are empty");
  const bySlide = new Map(existing.slides.map((slide) => [slide.slide, slide]));
  for (const slide of replacement.slides) bySlide.set(slide.slide, slide);
  return {
    ...replacement,
    measurementDurationMs: replacement.measurementDurationMs,
    slides: [...bySlide.values()].sort((a, b) => a.slide - b.slide),
  };
}

export function mergeDeckMeasurements(
  pdfPath: string,
  replacement: DeckMeasurementReport,
): DeckMeasurementReport {
  const path = deckMeasurementsPath(pdfPath);
  if (!existsSync(path)) {
    throw new Error(`Deck measurements are missing; run a full deck render before patching: ${path}`);
  }
  const existing = JSON.parse(readFileSync(path, "utf8")) as DeckMeasurementReport;
  return mergeDeckMeasurementReports(existing, replacement);
}
