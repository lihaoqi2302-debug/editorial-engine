import assert from "node:assert/strict";
import { test } from "node:test";
import { crc32, deflateSync } from "node:zlib";
import { decodePng, PNG_MAX_PIXELS } from "../src/png.ts";

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function chunk(type: string, data: Buffer): Buffer {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, "ascii");
  data.copy(out, 8);
  out.writeUInt32BE(crc32(Buffer.concat([Buffer.from(type, "ascii"), data])) >>> 0, 8 + data.length);
  return out;
}

/** An 8-bit RGBA (color type 6) PNG with the given header and IDAT payload. */
function png(width: number, height: number, idat: Buffer): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([SIGNATURE, chunk("IHDR", ihdr), chunk("IDAT", idat), chunk("IEND", Buffer.alloc(0))]);
}

/** One unfiltered scanline: the filter byte, then `pixels` RGBA pixels. */
function scanline(pixels: number): Buffer {
  const row = Buffer.alloc(1 + pixels * 4, 0xaa);
  row[0] = 0;
  return row;
}

test("data that inflates past the size the header declares is refused before it is materialised", () => {
  // 64 MB of raster behind a 2x2 header: about 65 KB once deflate has squeezed the zeros.
  const oversized = png(2, 2, deflateSync(Buffer.alloc(64 * 1024 * 1024)));
  assert.ok(oversized.byteLength < 200_000);
  assert.throws(() => decodePng(oversized), /does not decode to the 18 bytes the header allows/);
  // Too little data is refused as well: the raster must match the header exactly.
  assert.throws(() => decodePng(png(2, 1, deflateSync(scanline(1)))), /IDAT inflates to 5 bytes, expected 9/);
  // A raster that matches decodes as before.
  const decoded = decodePng(png(3, 2, deflateSync(Buffer.concat([scanline(3), scanline(3)]))));
  assert.equal(decoded.width, 3);
  assert.equal(decoded.height, 2);
  assert.equal(decoded.data.length, 24);
});

test("dimensions beyond the pixel limit are refused before any data is read", () => {
  const huge = png(50_000, 50_000, deflateSync(scanline(1)));
  assert.ok(huge.byteLength < 200);
  assert.throws(() => decodePng(huge), new RegExp(`exceeds the ${PNG_MAX_PIXELS}-pixel limit`));
});
