import { existsSync, readFileSync } from "node:fs";
import { extname, isAbsolute, relative, resolve, sep } from "node:path";
import {
  documentText,
  marginaliaBodyText,
  textFromRuns,
  type EditorialDocument,
  type EditorialNode,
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

export interface CriticCheck {
  id: string;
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

function nodeText(node: EditorialNode): string {
  switch (node.type) {
    case "heading":
    case "paragraph":
    case "quote":
      return textFromRuns(node.runs);
    case "list":
      return node.items.map(textFromRuns).join("\n");
    case "callout":
      return `${node.title}\n${textFromRuns(node.runs)}`;
    case "code":
      return node.text;
    case "table":
      return [...node.headers, ...node.rows.flat()].join("\n");
    case "image":
      return `${node.alt}\n${node.caption ?? ""}`;
    case "advanced-image":
      return `${node.alt}\n${node.caption ?? ""}`;
    case "feature-spread":
      return [
        node.kicker,
        node.title,
        textFromRuns(node.body),
        node.continuationTitle ?? "",
        node.continuation ? textFromRuns(node.continuation) : "",
        node.image.alt,
        node.image.caption ?? "",
      ].filter(Boolean).join("\n");
    case "thesis-page":
      return [
        textFromRuns(node.statement),
        node.kicker ?? "",
        node.title ?? "",
        node.support ? textFromRuns(node.support) : "",
        node.attribution ?? "",
        node.number ?? "",
      ].filter(Boolean).join("\n");
    case "cross-grid":
      return node.cells
        .map((cell) => cell.kind === "article"
          ? `${cell.label}\n${cell.title}\n${textFromRuns(cell.body)}`
          : `${cell.alt}\n${cell.caption ?? ""}`)
        .join("\n");
    case "marginalia":
      return [node.label ?? "", marginaliaBodyText(node.body), textFromRuns(node.note)].filter(Boolean).join("\n");
    case "diagram":
      return `${node.title ?? ""}\n${node.caption ?? ""}\n${(node.nodes ?? []).join("\n")}`;
    default:
      return "";
  }
}

function slideMetrics(document: EditorialDocument): { slides: number; maxSlideCharacters: number; overflows: Array<{ index: number; characters: number }> } {
  if (document.mode !== "deck") return { slides: 0, maxSlideCharacters: 0, overflows: [] };
  const slides = splitDeckSlides(document);
  const counts = slides.map((slide) => {
    const nodes = slide.titleNode ? [slide.titleNode, ...slide.nodes] : slide.nodes;
    return nodes.map(nodeText).join("\n").replace(/\s/g, "").length;
  });
  return {
    slides: counts.length,
    maxSlideCharacters: Math.max(0, ...counts),
    overflows: counts.flatMap((characters, index) => (characters > 120 ? [{ index: index + 1, characters }] : [])),
  };
}

function luminance(hex: string): number {
  const value = hex.replace("#", "");
  const channels = [0, 2, 4].map((offset) => parseInt(value.slice(offset, offset + 2), 16) / 255);
  const linear = channels.map((channel) => (channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4));
  return linear[0] * 0.2126 + linear[1] * 0.7152 + linear[2] * 0.0722;
}

function contrast(a: string, b: string): number {
  const first = luminance(a);
  const second = luminance(b);
  return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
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

function countPdfPages(pdfPath: string): number {
  const buffer = readFileSync(pdfPath);
  return buffer.toString("latin1").match(/\/Type\s*\/Page\b/g)?.length ?? 0;
}

export function criticDocument(document: EditorialDocument, options: CriticOptions): CriticReport {
  const errors: CriticCheck[] = [];
  const warnings: CriticCheck[] = [];
  const checks: CriticCheck[] = [];
  const add = (id: string, status: CriticCheck["status"], message: string) => checks.push({ id, status, message });
  const root = resolve(options.root);
  const assetRoot = resolve(options.assetRoot ?? root);
  const theme = editorialThemes[document.theme];
  const mode = editorialModes[document.mode];
  const contentWidthInches = (mode.widthMm - (document.mode === "deck" ? 32 : 40)) / 25.4;

  if (!document.title.trim()) {
    errors.push({ id: "title", status: "error", message: "Document title is empty" });
  }
  add("title", document.title.trim() ? "pass" : "error", "文档标题存在性");

  const inkContrast = contrast(theme.ink, theme.bg);
  const mutedContrast = contrast(theme.muted, theme.bg);
  if (inkContrast < 10) errors.push({ id: "contrast-ink", status: "error", message: `正文对比度 ${inkContrast.toFixed(2)}:1 低于 10:1` });
  if (mutedContrast < 4.5) warnings.push({ id: "contrast-muted", status: "warn", message: `次级文字对比度 ${mutedContrast.toFixed(2)}:1 低于 4.5:1` });
  add("contrast", inkContrast >= 10 ? "pass" : "error", `正文对比度 ${inkContrast.toFixed(2)}:1`);

  let previousDepth = 0;
  for (const node of document.children) {
    if (node.type !== "heading") continue;
    if (previousDepth && node.depth > previousDepth + 1) {
      warnings.push({ id: `heading-${node.id}`, status: "warn", message: `标题层级从 ${previousDepth} 跳至 ${node.depth}` });
    }
    previousDepth = node.depth;
  }
  add("heading-hierarchy", warnings.some((item) => item.id.startsWith("heading-")) ? "warn" : "pass", "标题层级连续性");

  for (const node of document.children) {
    if (node.type === "table") {
      const invalid = node.rows.some((row) => row.length !== node.headers.length);
      if (invalid) errors.push({ id: `table-${node.id}`, status: "error", message: `表格 ${node.id} 存在列数不一致` });
      else add(`table-${node.id}`, "pass", `表格 ${node.id} 列数一致`);
    }
  }

  const images: Array<{ src: string; width?: string; nodeId: string }> = [];
  for (const node of document.children) {
    if (node.type === "image") images.push({ src: node.src, width: node.width, nodeId: node.id });
    if (node.type === "paragraph" || node.type === "quote" || node.type === "callout") {
      for (const run of node.runs) {
        if (run.type === "image") images.push({ src: run.src, width: run.width, nodeId: node.id });
      }
    }
    if (node.type === "advanced-image") {
      images.push({ src: node.src, width: node.width ?? "100%", nodeId: node.id });
    }
    if (node.type === "feature-spread") {
      images.push({ src: node.image.src, width: `${(node.imageRatio ?? 0.58) * 100}%`, nodeId: node.id });
      for (const runs of [node.body, node.continuation ?? []]) {
        for (const run of runs) {
          if (run.type === "image") images.push({ src: run.src, width: run.width, nodeId: node.id });
        }
      }
    }
    if (node.type === "thesis-page") {
      for (const runs of [node.statement, node.support ?? []]) {
        for (const run of runs) {
          if (run.type === "image") images.push({ src: run.src, width: run.width, nodeId: node.id });
        }
      }
    }
    if (node.type === "cross-grid") {
      for (const cell of node.cells) {
        if (cell.kind === "image") images.push({ src: cell.src, width: "50%", nodeId: node.id });
      }
    }
    if (node.type === "marginalia") {
      for (const block of node.body) {
        if (block.type === "image") {
          images.push({ src: block.src, width: block.width, nodeId: node.id });
          continue;
        }
        if (block.type === "paragraph" || block.type === "list") {
          const runGroups = block.type === "paragraph" ? [block.runs] : block.items;
          for (const runs of runGroups) {
            for (const run of runs) {
              if (run.type === "image") images.push({ src: run.src, width: run.width, nodeId: node.id });
            }
          }
        }
      }
      for (const run of node.note) {
        if (run.type === "image") images.push({ src: run.src, width: run.width, nodeId: node.id });
      }
    }
  }
  for (const image of images) {
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(image.src)) {
      errors.push({ id: `image-${image.nodeId}`, status: "error", message: `离线管线拒绝远程图像: ${image.src}` });
      continue;
    }
    const path = resolve(assetRoot, image.src);
    if (!isWithin(assetRoot, path) || !isWithin(root, path) || !existsSync(path)) {
      errors.push({ id: `image-${image.nodeId}`, status: "error", message: `图像不可用或越界: ${image.src}` });
      continue;
    }
    if (extname(path).toLowerCase() === ".svg") {
      add(`image-${image.nodeId}`, "pass", `矢量图像: ${image.src}`);
      continue;
    }
    try {
      const info = imageInfo(path);
      const widthInches = imageWidthInches(image.width, contentWidthInches);
      const dpi = info.width / widthInches;
      if (dpi < 200) errors.push({ id: `image-${image.nodeId}`, status: "error", message: `图像 ${image.src} 有效分辨率 ${dpi.toFixed(0)} DPI 低于 200` });
      else add(`image-${image.nodeId}`, "pass", `图像 ${image.src} 有效分辨率 ${dpi.toFixed(0)} DPI`);
      if (Math.max(info.width, info.height) < 1600) warnings.push({ id: `image-size-${image.nodeId}`, status: "warn", message: `图像 ${image.src} 长边 ${Math.max(info.width, info.height)} px 低于 1600 px` });
    } catch (error) {
      warnings.push({ id: `image-${image.nodeId}`, status: "warn", message: `无法解析图像尺寸: ${(error as Error).message}` });
    }
  }

  const slides = slideMetrics(document);
  const deckSlides = document.mode === "deck" ? splitDeckSlides(document) : [];
  const slideLayouts = document.mode === "deck" ? planDeckLayouts(deckSlides) : [];
  const logicalLayouts = document.mode === "deck"
    ? groupDeckSlides(deckSlides).map((group) => slideLayouts[group.start])
    : [];
  const repeatedLayout = logicalLayouts.some(
    (layout, index) => index >= 2 && logicalLayouts[index - 1] === layout && logicalLayouts[index - 2] === layout,
  );
  if (document.mode === "deck") {
    if (repeatedLayout) errors.push({ id: "deck-rhythm", status: "error", message: "连续三页使用相同版面骨架" });
    add("deck-rhythm", repeatedLayout ? "error" : "pass", `版面节奏：${slideLayouts.join(" → ")}`);
  }
  for (const overflow of slides.overflows) {
    warnings.push({ id: `slide-${overflow.index}`, status: "warn", message: `第 ${overflow.index} 页 ${overflow.characters} 字，超过 120 字阈值` });
  }
  add("slide-density", slides.overflows.length ? "warn" : "pass", `最大单页 ${slides.maxSlideCharacters} 字`);

  let deckMeasurementReport: DeckMeasurementReport | undefined;
  let measurementStatus: "not-run" | "complete" | "unavailable" = "not-run";
  if (options.deckMeasurements) {
    try {
      if (options.deckMeasurements.slides.length !== slides.slides) {
        throw new Error(`测量页数 ${options.deckMeasurements.slides.length} 与 Deck 页数 ${slides.slides} 不一致`);
      }
      deckMeasurementReport = options.deckMeasurements;
      measurementStatus = "complete";
    } catch (error) {
      measurementStatus = "unavailable";
      errors.push({ id: "deck-measurement", status: "error", message: `物理测高数据不可用: ${(error as Error).message}` });
    }
  } else if (document.mode === "deck" && options.pdfPath) {
    const measurementPath = deckMeasurementsPath(options.pdfPath);
    if (existsSync(measurementPath)) {
      try {
        deckMeasurementReport = JSON.parse(readFileSync(measurementPath, "utf8")) as DeckMeasurementReport;
        if (deckMeasurementReport.slides.length !== slides.slides) {
          throw new Error(`测量页数 ${deckMeasurementReport.slides.length} 与 Deck 页数 ${slides.slides} 不一致`);
        }
        measurementStatus = "complete";
      } catch (error) {
        measurementStatus = "unavailable";
        errors.push({ id: "deck-measurement", status: "error", message: `物理测高数据不可用: ${(error as Error).message}` });
      }
    } else {
      measurementStatus = "unavailable";
      errors.push({ id: "deck-measurement", status: "error", message: `缺少物理测高数据: ${measurementPath}` });
    }
  }
  const slideMeasurements = deckMeasurementReport?.slides ?? [];
  if (measurementStatus === "complete") {
    for (const measurement of slideMeasurements) {
      const percent = (value: number) => `${(value * 100).toFixed(1)}%`;
      if (measurement.overflowPt > 0.01 || measurement.titleOverflowPt > 0.01) {
        errors.push({
          id: `slide-overflow-${measurement.slide}`,
          status: "error",
          message: `第 ${measurement.slide} 页物理溢出：正文 ${measurement.overflowPt.toFixed(2)}pt，标题 ${measurement.titleOverflowPt.toFixed(2)}pt（正文 ${measurement.bodyHeight.toFixed(2)}pt / 可用 ${measurement.bodyAvailableHeight.toFixed(2)}pt）`,
        });
      }
      if (measurement.whitespaceRatio < DECK_MIN_WHITESPACE_RATIO) {
        warnings.push({
          id: `slide-whitespace-${measurement.slide}`,
          status: "warn",
          message: `第 ${measurement.slide} 页留白 ${percent(measurement.whitespaceRatio)}，低于 ${percent(DECK_MIN_WHITESPACE_RATIO)}`,
        });
      }
      add(
        `slide-physical-${measurement.slide}`,
        measurement.overflowPt > 0.01 || measurement.titleOverflowPt > 0.01 ? "error" : measurement.whitespaceRatio < DECK_MIN_WHITESPACE_RATIO ? "warn" : "pass",
        `第 ${measurement.slide} 页 ${measurement.layout}：标题 ${measurement.titleHeight.toFixed(2)}pt，正文 ${measurement.bodyHeight.toFixed(2)}pt，填充 ${percent(measurement.fillRatio)}，留白 ${percent(measurement.whitespaceRatio)}`,
      );
    }
  }
  add(
    "deck-measurement",
    measurementStatus === "complete" ? "pass" : measurementStatus === "unavailable" ? "error" : "info",
    measurementStatus === "complete"
      ? `Typst 物理测高完成：${slideMeasurements.length} 页${options.deckMeasurements ? "（渲染进程内数据）" : ` / ${deckMeasurementReport?.measurementDurationMs ?? 0} ms`}`
      : measurementStatus === "unavailable" ? "Deck 物理测高不可用" : "非 Deck 或未提供 PDF，未读取物理测高",
  );

  let pageCount: number | undefined;
  let pdfBytes: number | undefined;
  if (options.pdfPath) {
    pageCount = countPdfPages(options.pdfPath);
    pdfBytes = readFileSync(options.pdfPath).byteLength;
    if (pageCount < 1) errors.push({ id: "pdf-pages", status: "error", message: "PDF 无有效页面" });
    else add("pdf-pages", "pass", `PDF ${pageCount} 页 / ${pdfBytes} bytes`);
  }

  add("visual-review", "info", "当前分数仅覆盖确定性结构规则，不代表视觉复核或出版就绪");
  const score = Math.max(0, 100 - errors.length * 20 - warnings.length * 5);
  return {
    documentId: document.id,
    score,
    scoreScope: "deterministic-structure",
    publicationReady: false,
    visualReview: { status: "not-run" },
    status: errors.length ? "fail" : warnings.length ? "warn" : "pass",
    errors,
    warnings,
    checks,
    metrics: {
      characters: documentText(document).replace(/\s/g, "").length,
      nodes: document.children.length,
      slides: slides.slides,
      maxSlideCharacters: slides.maxSlideCharacters,
      slideLayouts,
      physicalMeasurement: {
        status: measurementStatus,
        unit: deckMeasurementReport?.unit,
        source: deckMeasurementReport?.source,
        protocol: deckMeasurementReport?.protocol,
        minWhitespaceRatio: deckMeasurementReport?.minWhitespaceRatio,
        measurementDurationMs: deckMeasurementReport?.measurementDurationMs,
      },
      slideMeasurements,
      images: images.length,
      pageCount,
      pdfBytes,
    },
    limitations: [
      "确定性质检不覆盖复杂图解内的文字重叠与视觉风格一致性。",
      "跨平台字体漂移需在 CI 中使用同一离线字体目录复核。",
      "可选 VLM 质检应作为第二道关卡，不替代 Schema 与尺寸校验。",
    ],
  };
}
