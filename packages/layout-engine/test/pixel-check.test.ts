import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { after, test } from "node:test";
import { crc32, deflateSync } from "node:zlib";
import { findProjectRoot, renderMarkdown } from "../src/index.ts";
import { compareManifests, createManifest, loadManifest, notRunComparison, runCli } from "../src/pixel-check.ts";
import { decodePng } from "../src/png.ts";

type Filter = 0 | 1 | 2 | 3 | 4;
type Rgba = Uint8Array;

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const fixtures: string[] = [];

function fixture(): string {
  const directory = mkdtempSync(join(tmpdir(), "editorial-pixel-check-"));
  fixtures.push(directory);
  return directory;
}

// Every fixture directory is removed once this file's tests are over. They used to stay in the
// system temp directory for good: dozens per run, thousands after a few weeks.
after(() => {
  for (const directory of fixtures) rmSync(directory, { recursive: true, force: true });
});

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

function chunk(type: string, data: Buffer): Buffer {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, "ascii");
  data.copy(out, 8);
  out.writeUInt32BE(crc32(Buffer.concat([Buffer.from(type, "ascii"), data])) >>> 0, 8 + data.length);
  return out;
}

/** Forward PNG filter: turns a raw scanline into the filtered bytes a PNG stores. */
function filterRow(raw: Buffer, prior: Buffer | null, bpp: number, filter: Filter): Buffer {
  const out = Buffer.alloc(raw.length);
  for (let i = 0; i < raw.length; i++) {
    const left = i >= bpp ? raw[i - bpp]! : 0;
    const up = prior === null ? 0 : prior[i]!;
    const upLeft = prior === null || i < bpp ? 0 : prior[i - bpp]!;
    let predictor = 0;
    if (filter === 1) predictor = left;
    else if (filter === 2) predictor = up;
    else if (filter === 3) predictor = (left + up) >> 1;
    else if (filter === 4) predictor = paeth(left, up, upLeft);
    out[i] = (raw[i]! - predictor) & 0xff;
  }
  return out;
}

function makeImage(width: number, height: number, color: (x: number, y: number) => [number, number, number, number]): Rgba {
  const data = new Uint8Array(width * height * 4);
  let offset = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [r, g, b, a] = color(x, y);
      data[offset++] = r;
      data[offset++] = g;
      data[offset++] = b;
      data[offset++] = a;
    }
  }
  return data;
}

interface EncodeOptions {
  width: number;
  height: number;
  rgba: Rgba;
  filters?: Filter[];
  idatChunks?: number;
  colorType?: 2 | 6;
  /** Raw tRNS payload (without length/type/CRC); emitted before the first IDAT. */
  trns?: Buffer;
  /** Emit the tRNS chunk after the first IDAT instead (spec-invalid, for tests). */
  trnsAfterIdat?: boolean;
  /** Extra ancillary chunks emitted before the first IDAT, after any tRNS. */
  ancillary?: Buffer[];
  /** Extra chunks emitted after the last IDAT, before IEND. */
  ancillaryAfterIdat?: Buffer[];
}

/** tRNS payload for color type 2: three 16-bit big-endian samples, high byte only. */
function trnsRgb(r: number, g: number, b: number): Buffer {
  return Buffer.from([r, 0, g, 0, b, 0]);
}

function encodePng({
  width,
  height,
  rgba,
  filters,
  idatChunks = 1,
  colorType = 6,
  trns,
  trnsAfterIdat = false,
  ancillary = [],
  ancillaryAfterIdat = [],
}: EncodeOptions): Buffer {
  const channels = colorType === 6 ? 4 : 3;
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = colorType;
  const stride = width * channels;
  const rowFilters = filters ?? new Array<Filter>(height).fill(0);
  assert.equal(rowFilters.length, height, "one filter per scanline");
  const raw = Buffer.alloc((stride + 1) * height);
  const rawRow = (y: number): Buffer => {
    const row = Buffer.alloc(stride);
    if (channels === 4) {
      row.set(rgba.subarray(y * stride, (y + 1) * stride));
    } else {
      for (let x = 0; x < width; x++) {
        row[x * 3] = rgba[(y * width + x) * 4]!;
        row[x * 3 + 1] = rgba[(y * width + x) * 4 + 1]!;
        row[x * 3 + 2] = rgba[(y * width + x) * 4 + 2]!;
      }
    }
    return row;
  };
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = rowFilters[y]!;
    filterRow(rawRow(y), y === 0 ? null : rawRow(y - 1), channels, rowFilters[y]!).copy(raw, y * (stride + 1) + 1);
  }
  const compressed = deflateSync(raw);
  const idat: Buffer[] = [];
  const size = Math.ceil(compressed.length / idatChunks);
  for (let start = 0; start < compressed.length; start += size) {
    idat.push(chunk("IDAT", compressed.subarray(start, Math.min(start + size, compressed.length))));
  }
  if (idat.length === 0) idat.push(chunk("IDAT", Buffer.alloc(0)));
  const before: Buffer[] = [];
  if (trns !== undefined && !trnsAfterIdat) before.push(chunk("tRNS", trns));
  before.push(...ancillary);
  const after: Buffer[] = [];
  if (trns !== undefined && trnsAfterIdat) after.push(chunk("tRNS", trns));
  after.push(...ancillaryAfterIdat);
  return Buffer.concat([
    PNG_SIGNATURE,
    chunk("IHDR", ihdr),
    ...before,
    ...idat,
    ...after,
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/** Structurally valid PNG whose IHDR announces a variant the decoder must reject. */
function pngWithHeader(width: number, height: number, options: { bitDepth?: number; colorType?: number; interlace?: number }): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = options.bitDepth ?? 8;
  ihdr[9] = options.colorType ?? 6;
  ihdr[12] = options.interlace ?? 0;
  const idat = deflateSync(Buffer.alloc((width * 4 + 1) * height));
  return Buffer.concat([PNG_SIGNATURE, chunk("IHDR", ihdr), chunk("IDAT", idat), chunk("IEND", Buffer.alloc(0))]);
}

function writePng(root: string, relativePath: string, png: Buffer): void {
  const path = join(root, relativePath);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, png);
}

function solid(width: number, height: number, rgba: [number, number, number, number]): Rgba {
  return makeImage(width, height, () => rgba);
}

function reporterPixels(report: ReturnType<typeof compareManifests>): NonNullable<ReturnType<typeof compareManifests>["artifacts"][number]["pixels"]> {
  const png = report.artifacts.find((item) => item.kind === "png");
  assert.ok(png?.pixels, "PNG artifact carries pixel metrics");
  return png.pixels;
}

// ---------------------------------------------------------------------------
// Built-in PNG decoder
// ---------------------------------------------------------------------------

test("builtin decoder round-trips every scanline filter 0-4", () => {
  const width = 7;
  const height = 5;
  const rgba = makeImage(width, height, (x, y) => [(x * 31 + y) & 0xff, (y * 47 + x * 3) & 0xff, (x * 13 + y * 29) & 0xff, (x * y * 11) & 0xff]);
  const png = encodePng({ width, height, rgba, filters: [0, 1, 2, 3, 4] });
  const decoded = decodePng(png);
  assert.equal(decoded.width, width);
  assert.equal(decoded.height, height);
  assert.equal(decoded.data.length, width * height * 4);
  assert.deepEqual(decoded.data, rgba);
});

test("builtin decoder round-trips filtered rows for a single filter type applied to all rows", () => {
  const width = 5;
  const height = 4;
  const rgba = makeImage(width, height, (x, y) => [x * 10 + 1, y * 20 + 2, x + y, 200 + ((x + y) % 55)]);
  const still = encodePng({ width, height, rgba });
  const baseline = decodePng(still);
  for (const filter of [0, 1, 2, 3, 4] as const) {
    const filtered = encodePng({ width, height, rgba, filters: new Array<Filter>(height).fill(filter) });
    assert.deepEqual(decodePng(filtered).data, baseline.data, `filter ${filter} must round-trip`);
  }
});

test("builtin decoder accepts multiple IDAT chunks", () => {
  const width = 9;
  const height = 6;
  const rgba = makeImage(width, height, (x, y) => [(x * y) & 0xff, (x * 5) & 0xff, (y * 7) & 0xff, 255]);
  const png = encodePng({ width, height, rgba, idatChunks: 3 });
  const idatCount = png.toString("latin1").split("IDAT").length - 1;
  assert.equal(idatCount, 3);
  assert.deepEqual(decodePng(png).data, rgba);
});

test("builtin decoder expands RGB (color type 2) to opaque RGBA", () => {
  const width = 4;
  const height = 3;
  const rgba = makeImage(width, height, (x, y) => [x * 60, y * 80, 17, 0]);
  const png = encodePng({ width, height, rgba, colorType: 2 });
  const decoded = decodePng(png);
  const expected = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    expected[i * 4] = rgba[i * 4]!;
    expected[i * 4 + 1] = rgba[i * 4 + 1]!;
    expected[i * 4 + 2] = rgba[i * 4 + 2]!;
    expected[i * 4 + 3] = 255;
  }
  assert.deepEqual(decoded.data, expected);
});

test("builtin decoder applies an RGB tRNS transparent key color", () => {
  const width = 4;
  const height = 3;
  const rgba = makeImage(width, height, (x, y) => (x === 1 && y === 2 ? [12, 200, 34, 255] : [x * 20 + 1, y * 30 + 2, 99, 255]));
  const png = encodePng({ width, height, rgba, colorType: 2, trns: trnsRgb(12, 200, 34) });
  const decoded = decodePng(png);
  assert.equal(decoded.data.length, width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const keyed = x === 1 && y === 2;
      assert.equal(decoded.data[i]!, rgba[i]!, `red at ${x},${y}`);
      assert.equal(decoded.data[i + 1]!, rgba[i + 1]!, `green at ${x},${y}`);
      assert.equal(decoded.data[i + 2]!, rgba[i + 2]!, `blue at ${x},${y}`);
      assert.equal(decoded.data[i + 3]!, keyed ? 0 : 255, `alpha at ${x},${y}`);
    }
  }
});

test("builtin decoder keeps other ancillary chunks around tRNS ignored", () => {
  const width = 3;
  const height = 2;
  const rgba = makeImage(width, height, (x) => (x === 0 ? [1, 2, 3, 255] : [x * 30, x * 40, x * 50, 255]));
  const png = encodePng({
    width,
    height,
    rgba,
    colorType: 2,
    trns: trnsRgb(1, 2, 3),
    // Ancillary chunks both before and after the tRNS chunk must be skipped.
    ancillary: [
      chunk("gAMA", Buffer.from([0, 0, 0xb1, 0x8f])),
      chunk("pHYs", Buffer.from([0, 0, 0x0b, 0x13, 0, 0, 0x0b, 0x13, 1])),
      chunk("tEXt", Buffer.from("Comment\0before idat", "latin1")),
    ],
    ancillaryAfterIdat: [chunk("tEXt", Buffer.from("Comment\0after idat", "latin1"))],
  });
  const decoded = decodePng(png);
  assert.equal(decoded.data[3], 0, "key color pixel is transparent");
  assert.equal(decoded.data[(1 * width + 0) * 4 + 3], 0, "key color pixel on row 1 is transparent");
  for (let x = 1; x < width; x++) {
    assert.equal(decoded.data[x * 4 + 3], 255, `non-key pixel ${x} stays opaque`);
  }
});

test("builtin decoder rejects tRNS chunks the spec forbids", () => {
  const width = 2;
  const height = 2;
  const rgba = solid(width, height, [1, 2, 3, 255]);

  assert.throws(
    () => decodePng(encodePng({ width, height, rgba, colorType: 6, trns: trnsRgb(1, 2, 3) })),
    /Invalid PNG: tRNS chunk is not allowed for color type 6 \(RGBA\)/,
  );
  assert.throws(
    () => decodePng(encodePng({ width, height, rgba, colorType: 2, trns: Buffer.from([1, 2, 3]) })),
    /Invalid PNG: tRNS chunk for color type 2 must contain 6 bytes, found 3/,
  );
  assert.throws(
    () => decodePng(encodePng({ width, height, rgba, colorType: 2, trns: trnsRgb(1, 2, 3), trnsAfterIdat: true })),
    /Invalid PNG: tRNS chunk must appear before the first IDAT chunk/,
  );
});

test("builtin decoder rejects unsupported or corrupt PNGs with clear errors", () => {
  assert.throws(() => decodePng(Buffer.from("this is not a png")), /signature/);
  assert.throws(() => decodePng(pngWithHeader(2, 2, { bitDepth: 16 })), /bit depth 16/);
  assert.throws(() => decodePng(pngWithHeader(2, 2, { colorType: 3 })), /color type 3/);
  assert.throws(() => decodePng(pngWithHeader(2, 2, { interlace: 1 })), /interlaced/);

  const valid = encodePng({ width: 3, height: 3, rgba: solid(3, 3, [1, 2, 3, 4]) });
  const corrupt = Buffer.from(valid);
  corrupt[45] = corrupt[45]! ^ 0xff;
  assert.throws(() => decodePng(corrupt), /CRC/);
  assert.throws(() => decodePng(valid.subarray(0, 40)), /truncated/);
});

test("builtin decoder handles a PNG produced by the real Typst pipeline", () => {
  // Self-sufficient fixture: the previous version pointed at a leftover file in
  // .editorial/test-output and silently skipped whenever it was absent, which hid the
  // only check that the decoder copes with Typst's own PNG output.
  const root = findProjectRoot();
  const output = join(root, ".editorial/test-output/png-decoder-fixture.pdf");
  const rendered = renderMarkdown("## 解码夹具\n\nTypst 原始 PNG。", { mode: "deck", id: "png-decoder-fixture" }, {
    root,
    assetRoot: root,
    output,
    preview: true,
    ppi: 72,
  });
  try {
    assert.equal(rendered.previewPaths.length, 1);
    const path = rendered.previewPaths[0]!;
    assert.ok(existsSync(path), `missing Typst preview: ${path}`);
    const decoded = decodePng(readFileSync(path));
    assert.ok(decoded.width > 0 && decoded.height > 0);
    assert.equal(decoded.data.length, decoded.width * decoded.height * 4);
    // A rendered slide is opaque and not uniformly blank.
    let inked = 0;
    for (let offset = 0; offset < decoded.data.length; offset += 4) {
      if (decoded.data[offset]! < 245 || decoded.data[offset + 1]! < 245 || decoded.data[offset + 2]! < 245) inked += 1;
    }
    assert.ok(inked > 0, "decoded Typst PNG looks blank");
  } finally {
    for (const artifact of [output, `${output}.ast.json`, `${output}.measurements.json`, ...rendered.previewPaths]) {
      try {
        rmSync(artifact, { force: true });
      } catch {
        /* already gone */
      }
    }
  }
});

// ---------------------------------------------------------------------------
// Manifest recording and hydration
// ---------------------------------------------------------------------------

test("one platform produces not-run, never a passing comparison", () => {
  const root = fixture();
  writePng(root, "page-1.png", encodePng({ width: 2, height: 2, rgba: solid(2, 2, [10, 20, 30, 255]) }));
  const output = join(root, "comparison.json");
  runCli([root, "--output", output]);
  const report = JSON.parse(readFileSync(output, "utf8")) as ReturnType<typeof notRunComparison>;
  assert.equal(report.status, "not-run");
  assert.equal(report.artifacts.length, 0);
  assert.match(report.limitations.join(" "), /No second platform report/);
  assert.match(report.limitations.join(" "), /pixel match rate.*not computed/);
  assert.doesNotMatch(report.limitations.join(" "), /pngjs is not installed/);
});

test("an empty single-platform manifest is incomplete", () => {
  const report = notRunComparison(createManifest(fixture()));
  assert.equal(report.status, "incomplete");
  assert.match(report.limitations.join(" "), /contains no PDF or PNG artifacts/);
});

test("--write records the builtin png decoder and hydrates legacy manifests", () => {
  const root = fixture();
  writePng(root, "page-1.png", encodePng({ width: 2, height: 2, rgba: solid(2, 2, [1, 2, 3, 255]) }));
  const manifestPath = join(fixture(), "manifest.json");
  runCli(["--write", root, "--output", manifestPath, "--platform", "windows-latest"]);
  const recorded = JSON.parse(readFileSync(manifestPath, "utf8")) as ReturnType<typeof createManifest>;
  assert.equal(recorded.pngDecoder, "builtin");
  assert.equal(recorded.platform, "windows-latest");

  const legacyPath = join(fixture(), "legacy.json");
  writeFileSync(legacyPath, JSON.stringify({ ...recorded, pngDecoder: "unavailable" }));
  const legacy = loadManifest(legacyPath, root);
  assert.equal(legacy.pngDecoder, "unavailable");
  assert.equal(legacy.artifacts.length, 1);

  const { pngDecoder: _omitted, ...ancient } = recorded;
  const ancientPath = join(fixture(), "ancient.json");
  writeFileSync(ancientPath, JSON.stringify(ancient));
  assert.equal(loadManifest(ancientPath, root).pngDecoder, "unavailable");
});

// ---------------------------------------------------------------------------
// Comparison semantics
// ---------------------------------------------------------------------------

test("byte-identical artifacts pass without decoding and report implied pixel identity", () => {
  const leftRoot = fixture();
  const rightRoot = fixture();
  const png = encodePng({ width: 4, height: 4, rgba: solid(4, 4, [9, 8, 7, 255]) });
  writePng(leftRoot, "report-page-1.png", png);
  writePng(rightRoot, "report-page-1.png", png);
  const report = compareManifests(createManifest(leftRoot, "win32"), createManifest(rightRoot, "linux"));
  assert.equal(report.status, "passed");
  assert.equal(report.comparison, "strict-file-hash");
  const pngArtifact = report.artifacts.find((item) => item.kind === "png");
  assert.equal(pngArtifact?.byteIdentical, true);
  assert.equal(pngArtifact?.pixels?.status, "passed");
  assert.equal(pngArtifact?.pixels?.pixelMatchRate, 1);
  assert.equal(pngArtifact?.pixels?.maxChannelDifference, 0);
});

test("identical pixels encoded with different filters pass the pixel comparison", () => {
  const leftRoot = fixture();
  const rightRoot = fixture();
  const rgba = makeImage(8, 5, (x, y) => [(x * 17) & 0xff, (y * 41) & 0xff, (x + y) & 0xff, 255]);
  writePng(leftRoot, "page-1.png", encodePng({ width: 8, height: 5, rgba }));
  writePng(rightRoot, "page-1.png", encodePng({ width: 8, height: 5, rgba, filters: [0, 1, 2, 3, 4] }));
  const report = compareManifests(createManifest(leftRoot), createManifest(rightRoot), {
    leftRoot,
    rightRoot,
  });
  assert.equal(report.status, "passed");
  assert.equal(report.comparison, "byte-hash+pixel-metrics");
  const pngArtifact = report.artifacts.find((item) => item.kind === "png");
  assert.equal(pngArtifact?.byteIdentical, false);
  const pixels = reporterPixels(report);
  assert.equal(pixels.status, "passed");
  assert.equal(pixels.pixelMatchRate, 1);
  assert.equal(pixels.maxChannelDifference, 0);
});

test("a single changed pixel yields exact match-rate and channel-difference metrics", () => {
  const leftRoot = fixture();
  const rightRoot = fixture();
  const width = 100;
  const height = 100;
  const rgba = solid(width, height, [40, 50, 60, 255]);
  const near = new Uint8Array(rgba);
  near[(10 * width + 10) * 4] = 45; // red +5
  const far = new Uint8Array(rgba);
  far[(10 * width + 10) * 4] = 240; // red +200

  writePng(leftRoot, "page-1.png", encodePng({ width, height, rgba }));
  writePng(rightRoot, "page-1.png", encodePng({ width, height, rgba: near }));
  const passed = compareManifests(createManifest(leftRoot), createManifest(rightRoot), { leftRoot, rightRoot });
  assert.equal(passed.status, "passed");
  const passedPixels = reporterPixels(passed);
  assert.equal(passedPixels.pixelMatchRate, 0.9999);
  assert.equal(passedPixels.maxChannelDifference, 5);

  writePng(rightRoot, "page-1.png", encodePng({ width, height, rgba: far }));
  const failed = compareManifests(createManifest(leftRoot), createManifest(rightRoot), { leftRoot, rightRoot });
  assert.equal(failed.status, "failed");
  const failedPixels = reporterPixels(failed);
  assert.equal(failedPixels.status, "failed");
  assert.equal(failedPixels.pixelMatchRate, 0.9999);
  assert.equal(failedPixels.maxChannelDifference, 200);
  assert.match(failedPixels.reason, /exceeds maxChannel 8/);
});

test("dimension mismatches fail with a reason instead of metrics", () => {
  const leftRoot = fixture();
  const rightRoot = fixture();
  writePng(leftRoot, "page-1.png", encodePng({ width: 10, height: 10, rgba: solid(10, 10, [1, 2, 3, 255]) }));
  writePng(rightRoot, "page-1.png", encodePng({ width: 10, height: 11, rgba: solid(10, 11, [1, 2, 3, 255]) }));
  const report = compareManifests(createManifest(leftRoot), createManifest(rightRoot), { leftRoot, rightRoot });
  assert.equal(report.status, "failed");
  const pixels = reporterPixels(report);
  assert.equal(pixels.status, "failed");
  assert.equal(pixels.pixelMatchRate, null);
  assert.equal(pixels.maxChannelDifference, null);
  assert.match(pixels.reason, /dimensions differ: left 10x10, right 10x11/);
});

test("pixel thresholds accept and reject at the documented defaults", () => {
  const leftRoot = fixture();
  const rightRoot = fixture();
  const width = 10;
  const height = 10;
  const rgba = solid(width, height, [100, 100, 100, 255]);
  const slightlyOff = new Uint8Array(rgba);
  slightlyOff[0] = 101;
  slightlyOff[4] = 101;
  writePng(leftRoot, "page-1.png", encodePng({ width, height, rgba }));
  writePng(rightRoot, "page-1.png", encodePng({ width, height, rgba: slightlyOff }));

  const strict = compareManifests(createManifest(leftRoot), createManifest(rightRoot), { leftRoot, rightRoot });
  assert.equal(strict.status, "failed");
  assert.equal(reporterPixels(strict).pixelMatchRate, 0.98);
  assert.match(reporterPixels(strict).reason, /below minMatch 0.995/);

  const relaxed = compareManifests(createManifest(leftRoot), createManifest(rightRoot), {
    leftRoot,
    rightRoot,
    minMatch: 0.9,
  });
  assert.equal(relaxed.status, "passed");

  const wide = new Uint8Array(rgba);
  wide[0] = 109; // +9
  writePng(rightRoot, "page-1.png", encodePng({ width, height, rgba: wide }));
  const tight = compareManifests(createManifest(leftRoot), createManifest(rightRoot), { leftRoot, rightRoot });
  assert.equal(tight.status, "failed");
  assert.match(reporterPixels(tight).reason, /exceeds maxChannel 8/);
  const tolerant = compareManifests(createManifest(leftRoot), createManifest(rightRoot), {
    leftRoot,
    rightRoot,
    minMatch: 0.9,
    maxChannel: 9,
  });
  assert.equal(tolerant.status, "passed");
  assert.equal(reporterPixels(tolerant).maxChannelDifference, 9);
});

test("RGB PNGs whose only difference is a tRNS key color fail the pixel comparison", () => {
  const leftRoot = fixture();
  const rightRoot = fixture();
  const width = 6;
  const height = 6;
  // Identical RGB samples on both sides; only the tRNS chunk of the right PNG
  // makes part of it transparent, so a byte-level RGB comparison would pass.
  const rgba = makeImage(width, height, (x, y) => (x < 2 ? [0, 0, 0, 255] : [(x * 40) & 0xff, (y * 25) & 0xff, 60, 255]));
  const opaque = encodePng({ width, height, rgba, colorType: 2 });
  const keyed = encodePng({ width, height, rgba, colorType: 2, trns: trnsRgb(0, 0, 0) });

  const opaqueDecoded = decodePng(opaque);
  const keyedDecoded = decodePng(keyed);
  assert.ok(opaqueDecoded.data.some((value, index) => index % 4 === 3 && value === 255), "opaque PNG stays opaque");
  assert.equal(keyedDecoded.data[3], 0, "transparent key pixel decoded as alpha 0");

  writePng(leftRoot, "page-1.png", opaque);
  writePng(rightRoot, "page-1.png", keyed);
  const report = compareManifests(createManifest(leftRoot), createManifest(rightRoot), { leftRoot, rightRoot });
  assert.equal(report.status, "failed");
  const png = report.artifacts.find((item) => item.kind === "png");
  assert.equal(png?.byteIdentical, false);
  const pixels = reporterPixels(report);
  assert.equal(pixels.status, "failed");
  assert.ok((pixels.pixelMatchRate ?? 1) < 0.995, "key colored pixels count as differences");
  assert.match(pixels.reason, /pixels exactly equal/);
  assert.match(pixels.reason, /below minMatch 0\.995/);
});

test("minMatch boundary: exactly 0.995 passes, an unrounded 0.994975 fails", () => {
  const width = 200;
  const height = 200;
  const total = width * height; // 40000 pixels
  const base = solid(width, height, [50, 60, 70, 255]);
  const differing = (count: number): Rgba => {
    const out = new Uint8Array(base);
    for (let i = 0; i < count; i++) out[i * 4] = 51; // red +1 on the first `count` pixels
    return out;
  };
  const leftRoot = fixture();
  const rightRoot = fixture();
  writePng(leftRoot, "page-1.png", encodePng({ width, height, rgba: base }));

  // 39800/40000 = 0.995 exactly: meets the default threshold.
  writePng(rightRoot, "page-1.png", encodePng({ width, height, rgba: differing(200) }));
  const exactly = compareManifests(createManifest(leftRoot), createManifest(rightRoot), { leftRoot, rightRoot });
  const exactlyPixels = reporterPixels(exactly);
  assert.equal(exactlyPixels.pixelMatchRate, 0.995);
  assert.equal(exactlyPixels.status, "passed");
  assert.equal(exactly.status, "passed");

  // 39799/40000 = 0.994975: below minMatch even though maxChannel is small.
  assert.equal(total - 201, 39799);
  writePng(rightRoot, "page-1.png", encodePng({ width, height, rgba: differing(201) }));
  const below = compareManifests(createManifest(leftRoot), createManifest(rightRoot), { leftRoot, rightRoot });
  const belowPixels = reporterPixels(below);
  assert.equal(belowPixels.pixelMatchRate, 0.994975);
  assert.equal(belowPixels.status, "failed");
  assert.equal(below.status, "failed");
  assert.match(belowPixels.reason, /below minMatch 0\.995/);
});

test("a ratio that rounds up to minMatch must still fail the comparison", () => {
  // 2487499/2500000 = 0.9949996 is strictly below the 0.995 default, yet it
  // rounds to 0.995 at six decimals. A verdict taken from the rounded value
  // would wrongly pass, so the decision must use the raw ratio.
  const width = 2500;
  const height = 1000;
  const total = width * height;
  const equal = 2487499;
  const base = solid(width, height, [50, 60, 70, 255]);
  const shifted = new Uint8Array(base);
  for (let i = 0; i < total - equal; i++) shifted[i * 4] = 51; // red +1, well inside maxChannel

  const leftRoot = fixture();
  const rightRoot = fixture();
  writePng(leftRoot, "page-1.png", encodePng({ width, height, rgba: base }));
  writePng(rightRoot, "page-1.png", encodePng({ width, height, rgba: shifted }));
  const report = compareManifests(createManifest(leftRoot), createManifest(rightRoot), { leftRoot, rightRoot });
  const pixels = reporterPixels(report);
  assert.equal(pixels.pixelMatchRate, 0.995, "rounded display value hides the shortfall");
  assert.equal(pixels.maxChannelDifference, 1);
  assert.equal(pixels.status, "failed");
  assert.equal(report.status, "failed");
  assert.match(pixels.reason, /below minMatch 0\.995/);
  assert.match(pixels.reason, /0\.9949996/, "reason names the unrounded rate");
  assert.doesNotMatch(pixels.reason, /meets minMatch/);
});

test("differing PNGs cannot silently pass when artifact roots are missing", () => {
  const leftRoot = fixture();
  const rightRoot = fixture();
  writePng(leftRoot, "page-1.png", encodePng({ width: 4, height: 4, rgba: solid(4, 4, [0, 0, 0, 255]) }));
  writePng(rightRoot, "page-1.png", encodePng({ width: 4, height: 4, rgba: solid(4, 4, [255, 255, 255, 255]) }));
  const report = compareManifests(createManifest(leftRoot), createManifest(rightRoot));
  assert.equal(report.status, "failed");
  assert.equal(report.comparison, "strict-file-hash");
  const pixels = reporterPixels(report);
  assert.equal(pixels.status, "unsupported");
  assert.match(pixels.reason, /artifact root/);
});

test("changed or missing artifacts fail the comparison", () => {
  const leftRoot = fixture();
  const rightRoot = fixture();
  writePng(leftRoot, "page-1.png", encodePng({ width: 6, height: 6, rgba: solid(6, 6, [20, 30, 40, 255]) }));
  writePng(rightRoot, "page-1.png", encodePng({ width: 6, height: 6, rgba: solid(6, 6, [20, 30, 40, 255]) }));
  writeFileSync(join(leftRoot, "report.pdf"), "%PDF-left");
  writeFileSync(join(rightRoot, "report.pdf"), "%PDF-right");
  const changed = compareManifests(createManifest(leftRoot), createManifest(rightRoot), { leftRoot, rightRoot });
  assert.equal(changed.status, "failed");
  assert.equal(changed.artifacts.find((item) => item.kind === "pdf")?.status, "failed");
  assert.equal(changed.artifacts.find((item) => item.kind === "png")?.status, "passed");

  rmSync(join(rightRoot, "page-1.png"));
  const missing = compareManifests(createManifest(leftRoot), createManifest(rightRoot), { leftRoot, rightRoot });
  assert.equal(missing.status, "failed");
  const missingPng = missing.artifacts.find((item) => item.kind === "png");
  assert.equal(missingPng?.right, undefined);
  assert.match(missingPng?.pixels?.reason ?? "", /missing on the right side/);
});

// ---------------------------------------------------------------------------
// CLI plumbing
// ---------------------------------------------------------------------------

test("actual CLI process returns nonzero for failed, incomplete and not-run comparisons, zero for passed and write", () => {
  const root = fixture();
  const left = join(root, "left");
  const passed = join(root, "passed");
  const failed = join(root, "failed");
  const empty = join(root, "empty");
  mkdirSync(left);
  mkdirSync(passed);
  mkdirSync(failed);
  mkdirSync(empty);
  writeFileSync(join(left, "report.pdf"), "%PDF-left");
  writeFileSync(join(passed, "report.pdf"), "%PDF-left");
  writeFileSync(join(failed, "report.pdf"), "%PDF-right");
  const cli = fileURLToPath(new URL("../src/pixel-check.ts", import.meta.url));
  const run = (args: string[]): { status: number | null; report: ComparisonReportForCli } => {
    const result = spawnSync(process.execPath, ["--experimental-strip-types", cli, ...args], { encoding: "utf8" });
    assert.equal(result.signal, null);
    assert.equal(result.stderr, "", `unexpected CLI error: ${result.stderr}`);
    return { status: result.status, report: JSON.parse(result.stdout) as ComparisonReportForCli };
  };

  const failedResult = run([left, failed]);
  assert.notEqual(failedResult.status, 0);
  assert.equal(failedResult.report.status, "failed");

  const notRunResult = run([left]);
  assert.notEqual(notRunResult.status, 0);
  assert.equal(notRunResult.report.status, "not-run");

  const incompleteResult = run([empty]);
  assert.notEqual(incompleteResult.status, 0);
  assert.equal(incompleteResult.report.status, "incomplete");

  const passedResult = run([left, passed]);
  assert.equal(passedResult.status, 0);
  assert.equal(passedResult.report.status, "passed");

  const manifestPath = join(root, "manifest.json");
  const written = spawnSync(process.execPath, ["--experimental-strip-types", cli, "--write", left, "--output", manifestPath], { encoding: "utf8" });
  assert.equal(written.status, 0);
  assert.equal(written.stderr, "");
  assert.equal((JSON.parse(written.stdout) as ReturnType<typeof createManifest>).artifacts.length, 1);

  assert.ok("status" in runCli([left, failed]), "runCli continues returning failed reports to callers");
});

type ComparisonReportForCli = ReturnType<typeof compareManifests> | ReturnType<typeof notRunComparison>;

test("CLI validates --min-match and --max-channel ranges", () => {
  const root = fixture();
  writePng(root, "page-1.png", encodePng({ width: 2, height: 2, rgba: solid(2, 2, [1, 2, 3, 255]) }));
  assert.throws(() => runCli([root, "--min-match", "1.5"]), /--min-match must be a number between 0 and 1/);
  assert.throws(() => runCli([root, "--min-match", "abc"]), /--min-match/);
  assert.throws(() => runCli([root, "--max-channel", "256"]), /--max-channel must be an integer between 0 and 255/);
  assert.throws(() => runCli([root, "--max-channel", "2.5"]), /--max-channel/);
  assert.doesNotThrow(() => runCli([root, "--min-match", "0.5", "--max-channel", "0"]));
});

test("CLI compares two manifests whose artifact roots are not their own directories", () => {
  const leftRoot = fixture();
  const rightRoot = fixture();
  const rgba = makeImage(6, 4, (x, y) => [(x * 20) & 0xff, (y * 30) & 0xff, 7, 255]);
  writePng(leftRoot, "page-1.png", encodePng({ width: 6, height: 4, rgba }));
  writePng(rightRoot, "page-1.png", encodePng({ width: 6, height: 4, rgba, filters: [1, 2, 3, 4] }));
  const manifests = fixture();
  const leftManifest = join(manifests, "windows.json");
  const rightManifest = join(manifests, "ubuntu.json");
  writeFileSync(leftManifest, JSON.stringify(createManifest(leftRoot, "windows-latest")));
  writeFileSync(rightManifest, JSON.stringify(createManifest(rightRoot, "ubuntu-latest")));

  assert.throws(() => runCli([leftManifest, rightManifest]), /Manifest artifact not found/);

  const output = join(manifests, "report.json");
  const report = runCli([leftManifest, rightManifest, "--left-root", leftRoot, "--right-root", rightRoot, "--output", output]);
  assert.ok("status" in report);
  assert.equal(report.status, "passed");
  const png = report.artifacts.find((item) => item.kind === "png");
  assert.equal(png?.byteIdentical, false);
  assert.equal(png?.pixels?.pixelMatchRate, 1);
  const written = JSON.parse(readFileSync(output, "utf8")) as ReturnType<typeof compareManifests>;
  assert.deepEqual(written.thresholds, { minMatch: 0.995, maxChannel: 8 });
});

test("two directories compare independently even with a shared output root", () => {
  const leftRoot = fixture();
  const rightRoot = fixture();
  const png = encodePng({ width: 2, height: 2, rgba: solid(2, 2, [5, 5, 5, 255]) });
  writePng(leftRoot, "page-1.png", png);
  writePng(rightRoot, "page-1.png", png);
  const output = join(fixture(), "comparison.json");
  const report = runCli([leftRoot, rightRoot, "--root", leftRoot, "--output", output]);
  assert.ok("status" in report);
  assert.equal(report.status, "passed");
});

test("CLI accepts JSON manifests and nested directories with portable paths", () => {
  const leftRoot = fixture();
  const rightRoot = fixture();
  const png = encodePng({ width: 3, height: 3, rgba: solid(3, 3, [11, 22, 33, 255]) });
  writePng(leftRoot, "report-page-1.png", png);
  writePng(rightRoot, "report-page-1.png", png);
  mkdirSync(join(leftRoot, "nested"));
  mkdirSync(join(rightRoot, "nested"));
  writeFileSync(join(leftRoot, "nested", "deck.pdf"), "deck");
  writeFileSync(join(rightRoot, "nested", "deck.pdf"), "deck");
  const leftManifest = join(leftRoot, "windows.json");
  const output = join(leftRoot, "result", "comparison.json");
  runCli(["--write", leftRoot, "--output", leftManifest, "--platform", "windows-latest"]);
  const manifest = loadManifest(leftManifest);
  assert.equal(manifest.platform, "windows-latest");
  assert.ok(manifest.artifacts.some((item) => item.path === "nested/deck.pdf"));
  const report = runCli([leftManifest, rightRoot, "--output", output]);
  assert.ok("status" in report);
  assert.equal(report.status, "passed");
  assert.ok(readFileSync(output, "utf8").includes('"pixelMatchRate": 1'));
});

test("CLI rejects stale manifest files instead of comparing untrusted hashes", () => {
  const root = fixture();
  writePng(root, "page-1.png", encodePng({ width: 2, height: 2, rgba: solid(2, 2, [1, 1, 1, 255]) }));
  const manifest = createManifest(root);
  writePng(root, "page-1.png", encodePng({ width: 2, height: 2, rgba: solid(2, 2, [2, 2, 2, 255]) }));
  const path = join(root, "manifest.json");
  writeFileSync(path, JSON.stringify(manifest));
  assert.throws(() => loadManifest(path), /changed since it was recorded/);
});
