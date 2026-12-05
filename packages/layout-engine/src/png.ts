import { crc32, inflateSync } from "node:zlib";

/**
 * Minimal PNG decoder built on node:zlib only.
 *
 * Supported subset: 8-bit, non-interlaced, color type 2 (RGB) and 6 (RGBA),
 * all five scanline filters (None/Sub/Up/Average/Paeth), any number of IDAT
 * chunks, and one optional tRNS chunk. For color type 2 the tRNS transparent
 * key color is honoured: matching pixels decode with alpha 0 and every other
 * pixel with alpha 255, so transparency takes part in pixel comparison. Other
 * ancillary chunks (gAMA, pHYs, iCCP, tEXt, ...) are still skipped, and tRNS is
 * rejected for color type 6 or when it follows the first IDAT. Everything else
 * (16-bit, palette, grayscale, interlace, critical unknown chunks) is rejected
 * with an explicit error instead of guessing.
 */

/** Decoded raster: 8 bits per channel, RGBA, row-major top-down. */
export interface DecodedPng {
  width: number;
  height: number;
  /** width * height * 4 bytes; every pixel is R, G, B, A in that order. */
  data: Uint8Array;
}

const SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;

/**
 * Pixel count above which a PNG is refused before anything is allocated or inflated. An A4
 * page at 300 dpi is 8.7 megapixels; 64 megapixels would already take 256 MB as RGBA.
 */
export const PNG_MAX_PIXELS = 64_000_000;

interface Header {
  width: number;
  height: number;
  colorType: 2 | 6;
  channels: 3 | 4;
}

function invalid(message: string): never {
  throw new Error(`Invalid PNG: ${message}`);
}

function unsupported(message: string): never {
  throw new Error(`Unsupported PNG: ${message}`);
}

function readU32(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset]! << 24) | (bytes[offset + 1]! << 16) | (bytes[offset + 2]! << 8) | bytes[offset + 3]!) >>> 0
  );
}

function readType(bytes: Uint8Array, offset: number): string {
  return String.fromCharCode(bytes[offset]!, bytes[offset + 1]!, bytes[offset + 2]!, bytes[offset + 3]!);
}

function isCriticalChunk(type: string): boolean {
  const first = type.charCodeAt(0);
  return first >= 65 && first <= 90;
}

function parseHeader(data: Uint8Array): Header {
  if (data.length !== 13) invalid(`IHDR chunk must contain 13 bytes, found ${data.length}`);
  const width = readU32(data, 0);
  const height = readU32(data, 4);
  const bitDepth = data[8]!;
  const colorType = data[9]!;
  const compression = data[10]!;
  const filterMethod = data[11]!;
  const interlace = data[12]!;
  if (width === 0 || height === 0) invalid(`IHDR declares an empty image (${width}x${height})`);
  if (bitDepth !== 8) unsupported(`bit depth ${bitDepth}; only 8 bits per channel are supported`);
  if (colorType !== 2 && colorType !== 6) {
    unsupported(`color type ${colorType}; only 2 (RGB) and 6 (RGBA) are supported`);
  }
  if (compression !== 0) unsupported(`compression method ${compression}; only deflate (0) is defined`);
  if (filterMethod !== 0) unsupported(`filter method ${filterMethod}; only method 0 is defined`);
  if (interlace === 1) unsupported("interlaced (Adam7) PNGs");
  if (interlace !== 0) unsupported(`interlace method ${interlace}`);
  const pixels = width * height;
  if (pixels > PNG_MAX_PIXELS) unsupported(`${width}x${height} (${pixels} pixels) exceeds the ${PNG_MAX_PIXELS}-pixel limit`);
  return { width, height, colorType, channels: colorType === 6 ? 4 : 3 };
}

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

/** Reverses PNG scanline filters, writing channels into a contiguous buffer. */
function unfilter(raw: Uint8Array, header: Header): Uint8Array {
  const { width, height, channels } = header;
  const stride = width * channels;
  const expected = (stride + 1) * height;
  if (raw.length !== expected) {
    invalid(`IDAT inflates to ${raw.length} bytes, expected ${expected} for ${width}x${height} with ${channels} channels`);
  }
  const out = new Uint8Array(stride * height);
  for (let y = 0; y < height; y++) {
    const rowStart = y * (stride + 1);
    const filter = raw[rowStart]!;
    if (filter > 4) invalid(`unknown scanline filter ${filter} on row ${y}`);
    const src = rowStart + 1;
    const dst = y * stride;
    const prev = y === 0 ? -1 : dst - stride;
    for (let x = 0; x < stride; x++) {
      const left = x >= channels ? out[dst + x - channels]! : 0;
      const up = prev >= 0 ? out[prev + x]! : 0;
      let predictor = 0;
      switch (filter) {
        case 0:
          predictor = 0;
          break;
        case 1:
          predictor = left;
          break;
        case 2:
          predictor = up;
          break;
        case 3:
          predictor = (left + up) >> 1;
          break;
        default: {
          const upLeft = prev >= 0 && x >= channels ? out[prev + x - channels]! : 0;
          predictor = paeth(left, up, upLeft);
          break;
        }
      }
      out[dst + x] = (raw[src + x]! + predictor) & 0xff;
    }
  }
  return out;
}

/** 8-bit RGB color declared transparent by a color type 2 tRNS chunk. */
interface TransparentKey {
  r: number;
  g: number;
  b: number;
}

/**
 * Interpret a tRNS chunk. The spec only defines it for color types 0, 2 and 3;
 * we support color type 2, whose payload is three 16-bit big-endian samples.
 * Only the high byte of each sample is significant for 8-bit images.
 */
function parseTransparentKey(data: Uint8Array, header: Header): TransparentKey {
  if (header.colorType === 6) invalid("tRNS chunk is not allowed for color type 6 (RGBA)");
  if (data.length !== 6) invalid(`tRNS chunk for color type 2 must contain 6 bytes, found ${data.length}`);
  return { r: data[0]!, g: data[2]!, b: data[4]! };
}

function toRgba(header: Header, channels: Uint8Array, key?: TransparentKey): Uint8Array {
  if (header.channels === 4) return channels;
  const rgba = new Uint8Array(header.width * header.height * 4);
  for (let src = 0, dst = 0; src < channels.length; src += 3, dst += 4) {
    const r = channels[src]!;
    const g = channels[src + 1]!;
    const b = channels[src + 2]!;
    rgba[dst] = r;
    rgba[dst + 1] = g;
    rgba[dst + 2] = b;
    rgba[dst + 3] = key !== undefined && r === key.r && g === key.g && b === key.b ? 0 : 255;
  }
  return rgba;
}

/**
 * Decode a PNG buffer into 8-bit RGBA pixels.
 *
 * Throws for anything outside the supported subset; the error message always
 * starts with "Invalid PNG:" or "Unsupported PNG:" and names the cause.
 */
export function decodePng(bytes: Uint8Array): DecodedPng {
  if (bytes.length < SIGNATURE.length) invalid(`file is ${bytes.length} bytes, shorter than the PNG signature`);
  for (let i = 0; i < SIGNATURE.length; i++) {
    if (bytes[i] !== SIGNATURE[i]) invalid("missing the 8-byte PNG signature");
  }

  let header: Header | undefined;
  const idat: Uint8Array[] = [];
  let transparentKey: TransparentKey | undefined;
  let sawIdat = false;
  let sawEnd = false;
  let offset = SIGNATURE.length;
  let chunkIndex = 0;

  while (offset < bytes.length) {
    if (offset + 12 > bytes.length) invalid(`truncated chunk header at byte ${offset}`);
    const length = readU32(bytes, offset);
    const type = readType(bytes, offset + 4);
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > bytes.length) invalid(`truncated ${type} chunk (declares ${length} data bytes)`);
    const storedCrc = readU32(bytes, dataEnd);
    const computedCrc = crc32(bytes.subarray(offset + 4, dataEnd)) >>> 0;
    if (storedCrc !== computedCrc) invalid(`${type} chunk CRC mismatch`);
    const data = bytes.subarray(dataStart, dataEnd);

    if (chunkIndex === 0 && type !== "IHDR") invalid(`first chunk must be IHDR, found ${type}`);
    if (type === "IHDR") {
      if (header !== undefined) invalid("duplicate IHDR chunk");
      header = parseHeader(data);
    } else {
      if (header === undefined) invalid(`${type} chunk appears before IHDR`);
      if (type === "IDAT") {
        sawIdat = true;
        idat.push(data);
      } else if (type === "IEND") {
        sawEnd = true;
        break;
      } else if (type === "tRNS") {
        // Must precede the image data, and the payload depends on the color type.
        if (sawIdat) invalid("tRNS chunk must appear before the first IDAT chunk");
        transparentKey = parseTransparentKey(data, header);
      } else if (type === "PLTE") {
        // Optional suggested palette; ignored for truecolor images.
      } else if (isCriticalChunk(type)) {
        unsupported(`critical chunk ${type} cannot be interpreted`);
      }
      // Other ancillary chunks (gAMA, iCCP, pHYs, tEXt, ...) are ignored.
    }
    offset = dataEnd + 4;
    chunkIndex += 1;
  }

  if (header === undefined) invalid("missing IHDR chunk");
  if (!sawEnd) invalid("missing IEND chunk; file may be truncated");
  if (idat.length === 0) invalid("missing IDAT chunk");

  const compressed = Buffer.concat(idat);
  // The header fixes the size of the raster, so inflation is capped there. Without the cap a
  // few kilobytes of deflate data inflate to hundreds of megabytes before being rejected.
  const expected = (header.width * header.channels + 1) * header.height;
  let inflated: Uint8Array;
  try {
    inflated = inflateSync(compressed, { maxOutputLength: expected });
  } catch (error) {
    invalid(`IDAT zlib stream does not decode to the ${expected} bytes the header allows: ${error instanceof Error ? error.message : String(error)}`);
  }
  return {
    width: header.width,
    height: header.height,
    data: toRgba(header, unfilter(inflated, header), transparentKey),
  };
}
