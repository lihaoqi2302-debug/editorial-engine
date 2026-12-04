import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { PDFDocument } from "pdf-lib";

// test -> layout-engine -> packages -> project root
const testDirectory = dirname(fileURLToPath(import.meta.url));
const root = resolve(testDirectory, "../../..");
const outputRoot = resolve(root, ".editorial/test-output/layout-primitives");
const primitivePreamble = `#import "/packages/primitives/primitives.typ": *\n#apply-editorial-base(theme: "paper", mode: "a4")[\n`;
const localImage = "/examples/assets/architecture.svg";

interface CompiledSample {
  pdf: Buffer;
  pageCount: number;
  byteLength: number;
}

function compileSample(name: string, body: string): CompiledSample {
  const directory = resolve(outputRoot, name);
  mkdirSync(directory, { recursive: true });
  const sourcePath = resolve(directory, "sample.typ");
  const pdfPath = resolve(directory, "sample.pdf");
  writeFileSync(sourcePath, `${primitivePreamble}${body}\n]\n`, "utf8");
  const result = spawnSync("typst", [
    "compile",
    "--root", root,
    "--font-path", resolve(root, "fonts"),
    "--package-path", resolve(root, "vendor/typst"),
    "--package-cache-path", resolve(root, "vendor/typst"),
    "--ignore-system-fonts",
    "--creation-timestamp", "0",
    sourcePath,
    pdfPath,
  ], { encoding: "utf8", cwd: root, maxBuffer: 8 * 1024 * 1024 });
  assert.equal(result.error, undefined);
  assert.equal(result.status, 0, [result.stdout, result.stderr].filter(Boolean).join("\n"));
  const pdf = readFileSync(pdfPath);
  return { pdf, pageCount: pdf.toString("latin1").match(/\/Type\s*\/Page\b/g)?.length ?? 0, byteLength: pdf.byteLength };
}

async function assertA4(sample: CompiledSample, expectedPages: number): Promise<void> {
  assert.equal(sample.pageCount, expectedPages);
  assert.ok(sample.byteLength > 1000);
  const document = await PDFDocument.load(sample.pdf);
  assert.equal(document.getPageCount(), expectedPages);
  for (const page of document.getPages()) {
    const { width, height } = page.getSize();
    assert.ok(Math.abs(width - 595.276) < 0.1, `A4 width was ${width} pt`);
    assert.ok(Math.abs(height - 841.89) < 0.1, `A4 height was ${height} pt`);
  }
}

test("compiles an asymmetric image/text feature spread as two A4 pages", async () => {
  const sample = compileSample("feature-spread", `#editorial-adv-feature-spread(
  "VISUAL ESSAY / 01",
  "让图像与论证拥有不同的阅读速度",
  [窄栏保留连续论证，宽栏用固定容器承载图像。首屏由文字引导，下一屏交换图文位置。],
  "${localImage}",
  continuation: [跨页不是重复模板：第二页把视觉证据移到阅读入口，正文保留独立续写内容。],
  continuation-title: "同一组证据，另一种阅读入口",
  caption: [本地 SVG；cover 模式；0.75 pt 暖灰边框],
)`);
  await assertA4(sample, 2);
});

test("compiles a full-page thesis declaration", async () => {
  const sample = compileSample("thesis-page", `#editorial-adv-thesis-page(
  [真正的高级感，不来自装饰，而来自可执行的约束。],
  kicker: "CORE THESIS / 03",
  title: "设计的价值，在于减少每一次决策的不确定性",
  support: [统一字体、比例、留白与图片几何，让内容可以变化，版面秩序保持稳定。],
  attribution: "Editorial Engine · Layout Contract",
  number: "03",
)`);
  await assertA4(sample, 1);
});

test("compiles a four-cell newspaper cross grid with local images", async () => {
  const sample = compileSample("cross-grid", `#editorial-adv-cross-grid(
  editorial-adv-grid-cell("01 / GRID", "语义先于样式", [标题、正文与图解先成为结构，再映射为视觉原语。]),
  editorial-adv-image("${localImage}", height: 72mm, fit: "contain", caption: [contain 保留完整图像]),
  editorial-adv-image("${localImage}", height: 72mm, fit: "cover", align-x: "right", caption: [cover 裁切并靠右]),
  editorial-adv-grid-cell("04 / OUTPUT", "确定性落版", [四象限共享同一条十字轴，图文混排不改变列宽与页高。]),
)`);
  await assertA4(sample, 1);
});

test("compiles cover, contain and stretch with one image container contract", async () => {
  const imageCalls = (["cover", "contain", "stretch"] as const).map((fit) => `editorial-adv-image(
    "${localImage}", width: 100%, height: 52mm, fit: "${fit}",
    border: 0.75pt + rgb("#5C5852"), background: rgb("#F3EFE6"),
    caption: [${fit} · 52 mm 固定容器],
  )`).join(",\n");
  const sample = compileSample("image-fits", `#grid(columns: (1fr, 1fr, 1fr), column-gutter: 6mm,\n${imageCalls}\n)`);
  await assertA4(sample, 1);
});

test("compiles the documented sample as exactly five A4 pages", async () => {
  const markdown = readFileSync(resolve(root, "examples/layouts.md"), "utf8");
  const match = markdown.match(/<!-- ADVANCED_LAYOUT_SAMPLE_START -->([\s\S]*?)<!-- ADVANCED_LAYOUT_SAMPLE_END -->/);
  assert.ok(match, "documented Typst sample markers must be present");
  const directory = resolve(outputRoot, "documented-sample");
  mkdirSync(directory, { recursive: true });
  const sourcePath = resolve(directory, "sample.typ");
  const pdfPath = resolve(directory, "sample.pdf");
  writeFileSync(sourcePath, match[1], "utf8");
  const result = spawnSync("typst", [
    "compile", "--root", root, "--font-path", resolve(root, "fonts"),
    "--package-path", resolve(root, "vendor/typst"), "--package-cache-path", resolve(root, "vendor/typst"),
    "--ignore-system-fonts", "--creation-timestamp", "0", sourcePath, pdfPath,
  ], { encoding: "utf8", cwd: root });
  assert.equal(result.error, undefined);
  assert.equal(result.status, 0, [result.stdout, result.stderr].filter(Boolean).join("\n"));
  const pdf = readFileSync(pdfPath);
  await assertA4({ pdf, pageCount: pdf.toString("latin1").match(/\/Type\s*\/Page\b/g)?.length ?? 0, byteLength: pdf.byteLength }, 5);
});

test("rejects an unknown image fit instead of silently changing the crop contract", () => {
  const sourcePath = resolve(outputRoot, "invalid-fit.typ");
  mkdirSync(dirname(sourcePath), { recursive: true });
  writeFileSync(sourcePath, `${primitivePreamble}#editorial-adv-image("${localImage}", fit: "fill")\n]\n`, "utf8");
  const result = spawnSync("typst", [
    "compile", "--root", root, "--font-path", resolve(root, "fonts"),
    "--package-path", resolve(root, "vendor/typst"), "--package-cache-path", resolve(root, "vendor/typst"),
    "--ignore-system-fonts", "--creation-timestamp", "0", sourcePath, resolve(outputRoot, "invalid-fit.pdf"),
  ], { encoding: "utf8", cwd: root });
  assert.notEqual(result.status, 0);
  assert.match(`${result.stdout}\n${result.stderr}`, /fit must be cover, contain, or stretch/);
});
