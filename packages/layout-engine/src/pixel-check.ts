import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { decodePng } from "./png.ts";
import type { DecodedPng } from "./png.ts";

export type ArtifactKind = "pdf" | "png";
export type PngDecoder = "builtin" | "unavailable";

export interface ArtifactDigest {
  path: string;
  kind: ArtifactKind;
  bytes: number;
  sha256: string;
}

export interface PlatformManifest {
  schemaVersion: 1;
  platform: string;
  node: string;
  pngDecoder: PngDecoder;
  artifacts: ArtifactDigest[];
}

export interface PixelMetrics {
  status: "passed" | "failed" | "unsupported";
  reason: string;
  pixelMatchRate: number | null;
  maxChannelDifference: number | null;
}

export interface ArtifactComparison {
  path: string;
  kind: ArtifactKind;
  status: "passed" | "failed";
  byteIdentical: boolean;
  left?: ArtifactDigest;
  right?: ArtifactDigest;
  pixels?: PixelMetrics;
}

export interface ComparisonThresholds {
  /** Minimum fraction of exactly equal RGBA pixels required for a PNG pass. */
  minMatch: number;
  /** Maximum absolute per-channel difference tolerated for a PNG pass. */
  maxChannel: number;
}

export interface ComparisonReport {
  schemaVersion: 1;
  status: "not-run" | "incomplete" | "passed" | "failed";
  comparison: "strict-file-hash" | "byte-hash+pixel-metrics";
  thresholds: ComparisonThresholds;
  limitations: string[];
  left?: PlatformManifest;
  right?: PlatformManifest;
  artifacts: ArtifactComparison[];
}

export interface CompareOptions {
  minMatch?: number;
  maxChannel?: number;
  /** Directory holding the left artifacts; required to decode differing PNGs. */
  leftRoot?: string;
  /** Directory holding the right artifacts; required to decode differing PNGs. */
  rightRoot?: string;
}

export const DEFAULT_MIN_MATCH = 0.995;
export const DEFAULT_MAX_CHANNEL = 8;

const USAGE =
  "Usage: pixel-check.ts [--write] [--output <file>] [--root <artifact-dir>] [--left-root <dir>] [--right-root <dir>] " +
  "[--min-match 0..1] [--max-channel 0..255] [--platform <name>] <manifest-or-directory> [<other-manifest-or-directory>]";

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function validateThresholds(minMatch: number, maxChannel: number): void {
  if (!Number.isFinite(minMatch) || minMatch < 0 || minMatch > 1) {
    throw new Error(`minMatch must be a number between 0 and 1, received ${minMatch}`);
  }
  if (!Number.isInteger(maxChannel) || maxChannel < 0 || maxChannel > 255) {
    throw new Error(`maxChannel must be an integer between 0 and 255, received ${maxChannel}`);
  }
}

function digest(path: string, root: string): ArtifactDigest {
  const bytes = readFileSync(path);
  return {
    path: relative(root, path).split(sep).join("/"),
    kind: path.toLowerCase().endsWith(".png") ? "png" : "pdf",
    bytes: bytes.length,
    sha256: createHash("sha256").update(bytes).digest("hex"),
  };
}

function artifactFiles(root: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const path = resolve(root, entry.name);
    if (entry.isDirectory()) files.push(...artifactFiles(path));
    else if (entry.isFile() && /\.(pdf|png)$/i.test(entry.name)) files.push(path);
  }
  return files.sort((a, b) => a.localeCompare(b));
}

/** Create a portable manifest; artifact paths are relative to root. */
export function createManifest(root: string, platform: string = process.platform): PlatformManifest {
  const absoluteRoot = resolve(root);
  if (!existsSync(absoluteRoot) || !statSync(absoluteRoot).isDirectory()) {
    throw new Error(`Artifact directory does not exist: ${absoluteRoot}`);
  }
  return {
    schemaVersion: 1,
    platform,
    node: process.version,
    pngDecoder: "builtin",
    artifacts: artifactFiles(absoluteRoot).map((path) => digest(path, absoluteRoot)),
  };
}

function safeArtifactPath(root: string, artifactPath: string): string {
  if (isAbsolute(artifactPath)) throw new Error(`Manifest artifact path must be relative: ${artifactPath}`);
  const path = resolve(root, artifactPath);
  const rel = relative(root, path);
  if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    throw new Error(`Manifest artifact escapes its root: ${artifactPath}`);
  }
  return path;
}

function readJson(path: string): unknown {
  return JSON.parse(readFileSync(path, "utf8")) as unknown;
}

function isManifest(value: unknown): value is PlatformManifest {
  return typeof value === "object" && value !== null && Array.isArray((value as PlatformManifest).artifacts)
    && (value as PlatformManifest).artifacts.every((item) => typeof item?.path === "string" && typeof item?.sha256 === "string");
}

function hydrateManifest(manifest: PlatformManifest, input: string, rootOverride?: string): PlatformManifest {
  const root = resolve(rootOverride ?? (statSync(input).isDirectory() ? input : dirname(input)));
  return {
    ...manifest,
    schemaVersion: 1,
    // Manifests recorded before the built-in decoder existed say "unavailable";
    // keep that label instead of pretending those runs had pixel support.
    pngDecoder: manifest.pngDecoder === "builtin" ? "builtin" : "unavailable",
    artifacts: manifest.artifacts.map((artifact) => {
      const path = safeArtifactPath(root, artifact.path);
      if (!existsSync(path)) throw new Error(`Manifest artifact not found: ${path}`);
      const actual = digest(path, root);
      if (actual.bytes !== artifact.bytes || actual.sha256 !== artifact.sha256) {
        throw new Error(`Manifest artifact changed since it was recorded: ${artifact.path}`);
      }
      return actual;
    }),
  };
}

/** Accept either a manifest/comparison JSON file or an artifact directory. */
export function loadManifest(input: string, rootOverride?: string, platform: string = process.platform): PlatformManifest {
  const path = resolve(input);
  if (!existsSync(path)) throw new Error(`Input does not exist: ${path}`);
  if (statSync(path).isDirectory()) return createManifest(path, platform);
  const value = readJson(path);
  if (!isManifest(value)) {
    if (typeof value === "object" && value !== null && "left" in value && isManifest(value.left)) {
      return hydrateManifest(value.left, path, rootOverride);
    }
    if (typeof value === "object" && value !== null && "right" in value && isManifest(value.right)) {
      return hydrateManifest(value.right, path, rootOverride);
    }
    throw new Error(`Expected a platform manifest or comparison report: ${path}`);
  }
  return hydrateManifest(value, path, rootOverride);
}

/** Without a right-hand input this deliberately cannot report a pass. */
export function notRunComparison(
  left?: PlatformManifest,
  thresholds: ComparisonThresholds = { minMatch: DEFAULT_MIN_MATCH, maxChannel: DEFAULT_MAX_CHANNEL },
): ComparisonReport {
  const empty = left !== undefined && left.artifacts.length === 0;
  return {
    schemaVersion: 1,
    status: empty ? "incomplete" : "not-run",
    comparison: "strict-file-hash",
    thresholds,
    limitations: [
      "No second platform report was supplied; cross-platform comparison was not run.",
      ...(empty ? ["The available platform manifest contains no PDF or PNG artifacts."] : []),
      "PNG pixel match rate and maximum channel difference were not computed because only one platform manifest is available.",
    ],
    ...(left ? { left } : {}),
    artifacts: [],
  };
}

function unsupportedPixels(reason: string): PixelMetrics {
  return { status: "unsupported", reason, pixelMatchRate: null, maxChannelDifference: null };
}

function failedPixels(reason: string): PixelMetrics {
  return { status: "failed", reason, pixelMatchRate: null, maxChannelDifference: null };
}

function evaluatePixels(left: DecodedPng, right: DecodedPng, thresholds: ComparisonThresholds): PixelMetrics {
  if (left.width !== right.width || left.height !== right.height) {
    return failedPixels(
      `PNG dimensions differ: left ${left.width}x${left.height}, right ${right.width}x${right.height}; pixel metrics cannot be computed.`,
    );
  }
  const total = left.width * left.height;
  let equal = 0;
  let maxChannelDifference = 0;
  for (let i = 0; i < left.data.length; i += 4) {
    let pixelEqual = true;
    for (let channel = 0; channel < 4; channel++) {
      const delta = Math.abs(left.data[i + channel]! - right.data[i + channel]!);
      if (delta > maxChannelDifference) maxChannelDifference = delta;
      if (delta !== 0) pixelEqual = false;
    }
    if (pixelEqual) equal += 1;
  }
  // The verdict is decided on the raw ratio. `pixelMatchRate` is rounded only so
  // the report stays readable, and MUST NOT feed any threshold decision: a raw
  // rate such as 0.9949996 rounds to 0.995 at six decimals and would otherwise
  // pass the default minMatch of 0.995 despite real pixel differences.
  const rawMatchRate = total === 0 ? 1 : equal / total;
  const pixelMatchRate = Number(rawMatchRate.toFixed(6));
  const summary = `Decoded ${left.width}x${left.height} RGBA: ${equal}/${total} pixels exactly equal (rate ${pixelMatchRate}), max channel difference ${maxChannelDifference}`;
  const problems: string[] = [];
  if (rawMatchRate < thresholds.minMatch) {
    // Name the unrounded rate so the shortfall is visible next to the summary.
    problems.push(`pixel match rate ${rawMatchRate} is below minMatch ${thresholds.minMatch}`);
  }
  if (maxChannelDifference > thresholds.maxChannel) {
    problems.push(`max channel difference ${maxChannelDifference} exceeds maxChannel ${thresholds.maxChannel}`);
  }
  return problems.length === 0
    ? { status: "passed", reason: `${summary}; meets minMatch ${thresholds.minMatch} and maxChannel ${thresholds.maxChannel}.`, pixelMatchRate, maxChannelDifference }
    : { status: "failed", reason: `${summary}; ${problems.join("; ")}.`, pixelMatchRate, maxChannelDifference };
}

function decodeAndCompare(leftPath: string, rightPath: string, thresholds: ComparisonThresholds): PixelMetrics {
  let left: DecodedPng;
  let right: DecodedPng;
  try {
    left = decodePng(readFileSync(leftPath));
  } catch (error) {
    return failedPixels(`Left PNG could not be decoded: ${errorMessage(error)}`);
  }
  try {
    right = decodePng(readFileSync(rightPath));
  } catch (error) {
    return failedPixels(`Right PNG could not be decoded: ${errorMessage(error)}`);
  }
  return evaluatePixels(left, right, thresholds);
}

export function compareManifests(left: PlatformManifest, right: PlatformManifest, options: CompareOptions = {}): ComparisonReport {
  const thresholds: ComparisonThresholds = {
    minMatch: options.minMatch ?? DEFAULT_MIN_MATCH,
    maxChannel: options.maxChannel ?? DEFAULT_MAX_CHANNEL,
  };
  validateThresholds(thresholds.minMatch, thresholds.maxChannel);
  const leftRoot = options.leftRoot === undefined ? undefined : resolve(options.leftRoot);
  const rightRoot = options.rightRoot === undefined ? undefined : resolve(options.rightRoot);
  const rootsAvailable = leftRoot !== undefined && rightRoot !== undefined;

  const paths = [...new Set([...left.artifacts, ...right.artifacts].map((item) => item.path))].sort();
  const leftByPath = new Map(left.artifacts.map((item) => [item.path, item]));
  const rightByPath = new Map(right.artifacts.map((item) => [item.path, item]));
  let decodedPixels = false;

  const artifacts = paths.map((path): ArtifactComparison => {
    const a = leftByPath.get(path);
    const b = rightByPath.get(path);
    const kind = a?.kind ?? b?.kind ?? "pdf";
    const byteIdentical = a !== undefined && b !== undefined && a.bytes === b.bytes && a.sha256 === b.sha256;
    let status: "passed" | "failed" = byteIdentical ? "passed" : "failed";
    let pixels: PixelMetrics | undefined;

    if (kind === "png") {
      if (byteIdentical) {
        pixels = {
          status: "passed",
          reason: "Byte-identical PNG artifacts; decoded RGBA pixels are identical by definition.",
          pixelMatchRate: 1,
          maxChannelDifference: 0,
        };
      } else if (a === undefined || b === undefined) {
        pixels = unsupportedPixels(`Artifact is missing on the ${a === undefined ? "left" : "right"} side; pixel metrics were not computed.`);
      } else if (!rootsAvailable) {
        pixels = unsupportedPixels(
          "PNG bytes differ but an artifact root was not supplied for at least one side; pixel metrics were not computed.",
        );
      } else {
        decodedPixels = true;
        try {
          pixels = decodeAndCompare(
            safeArtifactPath(leftRoot!, path),
            safeArtifactPath(rightRoot!, path),
            thresholds,
          );
        } catch (error) {
          pixels = failedPixels(`Artifact could not be read for pixel comparison: ${errorMessage(error)}`);
        }
        status = pixels.status === "passed" ? "passed" : "failed";
      }
    }

    return {
      path,
      kind,
      status,
      byteIdentical,
      ...(a ? { left: a } : {}),
      ...(b ? { right: b } : {}),
      ...(pixels ? { pixels } : {}),
    };
  });

  const limitations: string[] = [];
  if (decodedPixels) {
    limitations.push(
      "PNG artifacts were decoded with the built-in node:zlib decoder (8-bit, non-interlaced RGB/RGBA) and compared as RGBA pixels; ancillary chunks such as gamma, ICC or text metadata are ignored.",
    );
  } else {
    limitations.push("No PNG pixels were decoded for this report; PNG artifacts were judged by SHA-256 bytes only.");
  }
  if (!rootsAvailable && artifacts.some((item) => item.kind === "png" && !item.byteIdentical)) {
    limitations.push("An artifact root was missing for at least one side, so differing PNGs could not be decoded into pixel metrics.");
  }
  limitations.push("PDF artifacts are compared strictly by SHA-256 bytes; PDF content is not compared visually.");
  limitations.push("VLM judgment is not run by this tool; visual similarity beyond the pixel thresholds is not evaluated.");

  return {
    schemaVersion: 1,
    status: artifacts.length > 0 && artifacts.every((item) => item.status === "passed") ? "passed" : "failed",
    comparison: decodedPixels ? "byte-hash+pixel-metrics" : "strict-file-hash",
    thresholds,
    limitations,
    left,
    right,
    artifacts,
  };
}

export function writeComparison(path: string, report: ComparisonReport): void {
  mkdirSync(dirname(resolve(path)), { recursive: true });
  writeFileSync(path, `${JSON.stringify(report, null, 2)}\n`, "utf8");
}

function parseMinMatch(value: string | undefined): number {
  if (value === undefined) return DEFAULT_MIN_MATCH;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 1) {
    throw new Error(`--min-match must be a number between 0 and 1, received "${value}"`);
  }
  return parsed;
}

function parseMaxChannel(value: string | undefined): number {
  if (value === undefined) return DEFAULT_MAX_CHANNEL;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 0 || parsed > 255) {
    throw new Error(`--max-channel must be an integer between 0 and 255, received "${value}"`);
  }
  return parsed;
}

/**
 * Root used to resolve an input's artifacts: directories compare themselves and
 * ignore the override (matching loadManifest), while manifest files resolve
 * relative to the override or their own directory.
 */
function artifactRoot(input: string, override?: string): string {
  const path = resolve(input);
  if (statSync(path).isDirectory()) return path;
  return resolve(override ?? dirname(path));
}

export function runCli(argv: string[]): ComparisonReport | PlatformManifest {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      write: { type: "boolean", default: false },
      output: { type: "string" },
      root: { type: "string" },
      "left-root": { type: "string" },
      "right-root": { type: "string" },
      "min-match": { type: "string" },
      "max-channel": { type: "string" },
      platform: { type: "string" },
    },
  });
  const minMatch = parseMinMatch(values["min-match"]);
  const maxChannel = parseMaxChannel(values["max-channel"]);
  if (positionals.length < 1 || positionals.length > 2) throw new Error(USAGE);
  const platform = values.platform ?? process.platform;

  if (values.write) {
    if (positionals.length !== 1 || !values.output) throw new Error("--write requires one input directory and --output");
    const root = resolve(values.root ?? positionals[0]!);
    const manifest = createManifest(root, platform);
    mkdirSync(dirname(resolve(values.output)), { recursive: true });
    writeFileSync(values.output, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
    return manifest;
  }

  const leftInput = positionals[0]!;
  const leftOverride = values["left-root"] ?? values.root;
  const left = loadManifest(leftInput, leftOverride, platform);

  if (positionals.length === 1) {
    const report = notRunComparison(left, { minMatch, maxChannel });
    if (values.output) writeComparison(values.output, report);
    return report;
  }

  const rightInput = positionals[1]!;
  const rightOverride = values["right-root"] ?? values.root;
  const right = loadManifest(rightInput, rightOverride, platform);
  const report = compareManifests(left, right, {
    minMatch,
    maxChannel,
    leftRoot: artifactRoot(leftInput, leftOverride),
    rightRoot: artifactRoot(rightInput, rightOverride),
  });
  if (values.output) writeComparison(values.output, report);
  return report;
}

const invokedPath = process.argv[1] ? pathToFileURL(resolve(process.argv[1])).href : undefined;
if (invokedPath === import.meta.url) {
  try {
    const result = runCli(process.argv.slice(2));
    console.log(JSON.stringify(result, null, 2));
    if ("status" in result && result.status !== "passed") process.exitCode = 1;
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
