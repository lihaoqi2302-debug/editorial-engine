import { existsSync, readFileSync } from "node:fs";
import { extname, isAbsolute, relative, resolve, sep } from "node:path";
import {
  documentText,
  listItemBlocks,
  listItemRuns,
  nodeText,
  type EditorialDocument,
  type EditorialNode,
  type InlineRun,
} from "@editorial/semantic-schema";
import { editorialModes, editorialThemes } from "@editorial/tokens";
import {
  DECK_MIN_WHITESPACE_RATIO,
  deckMeasurementsPath,
  groupDeckSlides,
  planDeckLayouts,
  splitDeckSlides,
  type DeckMeasurementReport,
  type DeckSlideMeasurement,
} from "@editorial/layout-engine";

import { runMoonBit } from "../../moonbit-bridge.ts";
import { observeA4Layout, type A4LayoutChecks } from "./a4.ts";

export interface CriticCheck {
  id: string;
  nodeId?: string;
  page?: number;
  status: "pass" | "warn" | "error" | "info";
  message: string;
}

export interface CriticReport {
  documentId: string;
  score: number;
  scoreScope: "deterministic-structure";
  publicationReady: boolean;
  visualReview: {
    status: "not-run" | "partial" | "complete";
    score?: number;
    issueCount?: number;
  };
  status: "pass" | "warn" | "fail";
  errors: CriticCheck[];
  warnings: CriticCheck[];
  checks: CriticCheck[];
  metrics: {
    characters: number;
    nodes: number;
    slides: number;
    maxSlideCharacters: number;
    slideLayouts: string[];
    physicalMeasurement: {
      status: "not-run" | "complete" | "unavailable";
      unit?: "pt";
      source?: "typst-context-measure";
      protocol?: "eval";
      minWhitespaceRatio?: number;
      measurementDurationMs?: number;
    };
    slideMeasurements: DeckSlideMeasurement[];
    a4Layout?: A4LayoutChecks;
    images: number;
    pageCount?: number;
    pdfBytes?: number;
  };
  limitations: string[];
}

export interface CriticOptions {
  root: string;
  assetRoot?: string;
  pdfPath?: string;
  deckMeasurements?: DeckMeasurementReport;
}

interface ImageInfo {
  width: number;
  height: number;
  format: string;
}

function isWithin(parent: string, child: string): boolean {
  const path = relative(parent, child);
  return path === "" || (!path.startsWith(`..${sep}`) && path !== ".." && !isAbsolute(path));
}

function readPng(buffer: Buffer): ImageInfo {
  if (buffer.length < 24 || buffer.toString("ascii", 1, 4) !== "PNG") throw new Error("Invalid PNG");
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20), format: "png" };
}

function readJpeg(buffer: Buffer): ImageInfo {
  if (buffer.length < 4 || buffer[0] !== 0xff || buffer[1] !== 0xd8) throw new Error("Invalid JPEG");
  let offset = 2;
  while (offset < buffer.length) {
    if (buffer[offset] !== 0xff) {
      offset += 1;
      continue;
    }
    while (buffer[offset] === 0xff) offset += 1;
    const marker = buffer[offset];
    offset += 1;
    if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (offset + 2 > buffer.length) break;
    const length = buffer.readUInt16BE(offset);
    if (length < 2 || offset + length > buffer.length) break;
    const sofMarkers = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);
    if (sofMarkers.has(marker)) {
      const height = buffer.readUInt16BE(offset + 3);
      const width = buffer.readUInt16BE(offset + 5);
      return { width, height, format: "jpeg" };
    }
    offset += length;
  }
  throw new Error("JPEG dimensions not found");
}

function imageInfo(path: string): ImageInfo {
  const buffer = readFileSync(path);
  const extension = extname(path).toLowerCase();
  if (extension === ".png") return readPng(buffer);
  if (extension === ".jpg" || extension === ".jpeg") return readJpeg(buffer);
  throw new Error(`Unsupported raster format: ${extension}`);
}

/** Every image of a block, including inline images and those nested in list items. */
interface DocumentImage { src: string; width?: string; nodeId: string }

export function collectDocumentImages(document: EditorialDocument): DocumentImage[] {
  const images: DocumentImage[] = [];
  for (const node of document.children) collectImages(node, images);
  return images;
}

function collectImages(node: EditorialNode, images: DocumentImage[]): void {
  const pushRuns = (runs: InlineRun[]) => {
    for (const run of runs) {
      if (run.type === "image") images.push({ src: run.src, width: run.width ?? "80%", nodeId: node.id });
    }
  };
  switch (node.type) {
    case "image":
      images.push({ src: node.src, width: node.width, nodeId: node.id });
      break;
    case "heading":
    case "paragraph":
    case "quote":
    case "callout":
      pushRuns(node.runs);
      break;
    case "list":
      for (const item of node.items) {
        pushRuns(listItemRuns(item));
        for (const block of listItemBlocks(item)) collectImages(block, images);
      }
      break;
    case "advanced-image":
      images.push({ src: node.src, width: node.width ?? "100%", nodeId: node.id });
      break;
    case "feature-spread":
      images.push({ src: node.image.src, width: `${(node.imageRatio ?? 0.58) * 100}%`, nodeId: node.id });
      pushRuns(node.body);
      if (node.continuation) pushRuns(node.continuation);
      break;
    case "thesis-page":
      pushRuns(node.statement);
      if (node.support) pushRuns(node.support);
      break;
    case "cross-grid":
      for (const cell of node.cells) {
        if (cell.kind === "image") images.push({ src: cell.src, width: "50%", nodeId: node.id });
        else pushRuns(cell.body);
      }
      break;
    case "marginalia":
      for (const block of node.body) {
        if (block.type === "image") images.push({ src: block.src, width: block.width, nodeId: node.id });
        else if (block.type === "paragraph") pushRuns(block.runs);
        else if (block.type === "list") for (const item of block.items) pushRuns(item);
      }
      pushRuns(node.note);
      break;
    default:
      break;
  }
}

function colorChannels(hex: string): number[] {
  const value = hex.replace("#", "");
  return [0, 2, 4].map((offset) => parseInt(value.slice(offset, offset + 2), 16));
}
function imageWidthInches(width: string | undefined, contentWidthInches: number, fallbackPercent = 88): number {
  const value = width ?? `${fallbackPercent}%`;
  const percent = /^([\d.]+)%$/.exec(value);
  if (percent) return (contentWidthInches * Number(percent[1])) / 100;
  const mm = /^([\d.]+)mm$/.exec(value);
  if (mm) return Number(mm[1]) / 25.4;
  const cm = /^([\d.]+)cm$/.exec(value);
  if (cm) return (Number(cm[1]) * 10) / 25.4;
  const pt = /^([\d.]+)pt$/.exec(value);
  if (pt) return Number(pt[1]) / 72;
  return contentWidthInches;
}

type ImageObservation = Pick<DocumentImage, "src" | "nodeId"> & (
  | { kind: "remote" | "unavailable" | "vector" }
  | { kind: "unreadable"; detail: string }
  | { kind: "raster"; width: number; height: number; widthInches: number }
);

function observeImages(
  images: DocumentImage[],
  root: string,
  assetRoot: string,
  contentWidthInches: number,
): ImageObservation[] {
  const observations: ImageObservation[] = [];
  for (const image of images) {
    const identity = { src: image.src, nodeId: image.nodeId };
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(image.src)) {
      observations.push({ ...identity, kind: "remote" });
      continue;
    }
    const path = resolve(assetRoot, image.src);
    if (!isWithin(assetRoot, path) || !isWithin(root, path) || !existsSync(path)) {
      observations.push({ ...identity, kind: "unavailable" });
      continue;
    }
    if (extname(path).toLowerCase() === ".svg") {
      observations.push({ ...identity, kind: "vector" });
      continue;
    }

    try {
      const { width, height } = imageInfo(path);
      observations.push({
        ...identity,
        kind: "raster",
        width,
        height,
        widthInches: imageWidthInches(image.width, contentWidthInches),
      });
    } catch (error) {
      observations.push({ ...identity, kind: "unreadable", detail: (error as Error).message });
    }
  }
  return observations;
}

function validateMeasurementReport(report: DeckMeasurementReport, slideCount: number): void {
  if (!Array.isArray(report?.slides)) throw new Error("缺少物理测高页列表");
  if (report.slides.length !== slideCount) {
    throw new Error(`测量页数 ${report.slides.length} 与 Deck 页数 ${slideCount} 不一致`);
  }
  const fields = [
    "titleHeight", "bodyHeight", "bodyAvailableHeight",
    "titleOverflowPt", "fillRatio", "whitespaceRatio", "overflowPt",
  ] as const;
  for (const slide of report.slides) {
    if (!slide || !Number.isInteger(slide.slide) || slide.slide < 1 || typeof slide.layout !== "string") {
      throw new Error("无效的物理测高页码或版面");
    }
    for (const field of fields) {
      if (!Number.isFinite(slide[field])) throw new Error(`第 ${slide.slide} 页的 ${field} 不是有限数值`);
    }
  }
}

interface MeasurementObservation {
  status: CriticReport["metrics"]["physicalMeasurement"]["status"];
  report?: DeckMeasurementReport;
  error?: string;
}

function observeDeckMeasurements(isDeck: boolean, slides: number, options: CriticOptions): MeasurementObservation {
  let report: DeckMeasurementReport | undefined;
  try {
    if (options.deckMeasurements) {
      validateMeasurementReport(options.deckMeasurements, slides);
      report = options.deckMeasurements;
    } else if (isDeck && options.pdfPath) {
      const path = deckMeasurementsPath(options.pdfPath);
      if (!existsSync(path)) return { status: "unavailable", error: `缺少物理测高数据: ${path}` };
      report = JSON.parse(readFileSync(path, "utf8")) as DeckMeasurementReport;
      validateMeasurementReport(report, slides);
    } else {
      return { status: "not-run" };
    }
  } catch (error) {
    return { status: "unavailable", report, error: `物理测高数据不可用: ${(error as Error).message}` };
  }
  return { status: "complete", report };
}

function observePdf(path: string): { pages: number; bytes: number } {
  const buffer = readFileSync(path);
  return { pages: buffer.toString("latin1").match(/\/Type\s*\/Page\b/g)?.length ?? 0, bytes: buffer.byteLength };
}

interface QualityResult extends Pick<CriticReport, "score" | "status" | "errors" | "warnings" | "checks"> {
  maxSlideCharacters: number;
  a4Layout?: A4LayoutChecks;
}

export function criticDocument(document: EditorialDocument, options: CriticOptions): CriticReport {
  const root = resolve(options.root);
  const assetRoot = resolve(options.assetRoot ?? root);
  const theme = editorialThemes[document.theme];
  const mode = editorialModes[document.mode];
  const isDeck = document.mode === "deck";
  const contentWidthInches = (mode.widthMm - (isDeck ? 32 : 40)) / 25.4;

  const a4 = document.mode === "a4" ? observeA4Layout(document, options.pdfPath) : undefined;
  const images = collectDocumentImages(document);
  const deckSlides = isDeck ? splitDeckSlides(document) : [];
  const slideCharacters = deckSlides.map((slide) => {
    const nodes = slide.titleNode ? [slide.titleNode, ...slide.nodes] : slide.nodes;
    return nodes.map(nodeText).join("\n").replace(/\s/g, "").length;
  });
  const slideLayouts = isDeck ? planDeckLayouts(deckSlides) : [];
  const logicalLayouts = groupDeckSlides(deckSlides).map((group) => slideLayouts[group.start]);
  const measurement = observeDeckMeasurements(isDeck, deckSlides.length, options);
  const measurementReport = measurement.report;
  const slideMeasurements = Array.isArray(measurementReport?.slides) ? measurementReport.slides : [];
  const pdf = options.pdfPath ? observePdf(options.pdfPath) : undefined;

  const decision = runMoonBit<QualityResult>("quality", {
    title: document.title,
    ink: colorChannels(theme.ink),
    muted: colorChannels(theme.muted),
    background: colorChannels(theme.bg),
    headings: document.children.filter((node) => node.type === "heading").map(({ id, depth }) => ({ id, depth })),
    tables: document.children.filter((node) => node.type === "table").map(({ id, headers, rows }) => ({
      id,
      headerColumns: headers.length,
      rowColumns: rows.map((row) => row.length),
    })),
    a4,
    images: observeImages(images, root, assetRoot, contentWidthInches),
    isDeck,
    slideCharacters,
    slideLayouts,
    logicalLayouts,
    measurement: {
      status: measurement.status,
      error: measurement.error,
      slides: measurement.status === "complete" ? slideMeasurements : [],
      inProcess: Boolean(options.deckMeasurements),
      duration: String(measurementReport?.measurementDurationMs ?? 0),
      minWhitespaceRatio: DECK_MIN_WHITESPACE_RATIO,
    },
    pdf,
  });

  return {
    documentId: document.id,
    score: decision.score,
    scoreScope: "deterministic-structure",
    publicationReady: false,
    visualReview: { status: "not-run" },
    status: decision.status,
    errors: decision.errors,
    warnings: decision.warnings,
    checks: decision.checks,
    metrics: {
      characters: documentText(document).replace(/\s/g, "").length,
      nodes: document.children.length,
      slides: deckSlides.length,
      maxSlideCharacters: decision.maxSlideCharacters,
      slideLayouts,
      physicalMeasurement: {
        status: measurement.status,
        unit: measurementReport?.unit,
        source: measurementReport?.source,
        protocol: measurementReport?.protocol,
        minWhitespaceRatio: measurementReport?.minWhitespaceRatio,
        measurementDurationMs: measurementReport?.measurementDurationMs,
      },
      slideMeasurements,
      ...(decision.a4Layout ? { a4Layout: decision.a4Layout } : {}),
      images: images.length,
      pageCount: pdf?.pages,
      pdfBytes: pdf?.bytes,
    },
    limitations: [
      "确定性质检不覆盖复杂图解内的文字重叠与视觉风格一致性。",
      "跨平台字体漂移需在 CI 中使用同一离线字体目录复核。",
      "可选 VLM 质检应作为第二道关卡，不替代 Schema 与尺寸校验。",
    ],
  };
}
