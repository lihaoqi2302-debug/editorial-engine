import assert from "node:assert/strict";
import { mkdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import { findProjectRoot, renderMarkdown, type RenderResult } from "../src/index.ts";
import { parseMarkdown } from "../src/markdown.ts";
import { decodePng } from "../src/png.ts";
import { generateTypst, joinWordsForDisplay, type TypstRenderOptions } from "../src/typst.ts";

/**
 * 展示级标题的词级断行（封面标题 / Deck 幻灯片标题）。
 *
 * 修复前实测（.editorial/tmp/exp/b0-baseline.png，42pt、170mm 版心）：
 *   第 1 行「高审美文书素材库与自动」ink 宽 478px，第 2 行「化排版引擎」ink 宽 207px
 *   → 比值 0.433，且第 2 行以「化」起始（词被拆开）。
 * 修复后（同一测试标题、同一版心）：
 *   第 1 行「高审美文书素材库与」、第 2 行「自动化排版引擎」，ink 宽 287px
 *   → 比值 0.602，第 2 行以「自」起始。
 */

const root = findProjectRoot();
const outputRoot = resolve(root, ".editorial/test-output");
const output = (name: string) => resolve(outputRoot, `${name}.pdf`);

/** 与 markdown 里同一句，用来对照「正文不动、标题动」。 */
const TITLE = "高审美文书素材库与自动化排版引擎";
/** U+2060 WORD JOINER：Typst 的断行规则不允许在它前后断行。 */
const WJ = "\u2060";

const typstOptions: TypstRenderOptions = {
  tokensPath: "../tokens/tokens.typ",
  primitivesPath: "../primitives/primitives.typ",
  resolveImage: (src: string) => src,
  resolveDiagram: () => "diagram.svg",
};

// ---------------------------------------------------------------- 纯函数级

test("纯函数：词内汉字之间插入 WORD JOINER，「与」和「自」之间保留断行机会", () => {
  const joined = joinWordsForDisplay(TITLE);
  // 「自动化」必须整词不可断（ICU 把它切成「自动 | 化」，必须靠单字挂靠补回来）。
  assert.ok(joined.includes(`自${WJ}动`), `「自/动」之间丢失了不可断标记: ${JSON.stringify(joined)}`);
  assert.ok(joined.includes(`动${WJ}化`), `「动/化」之间丢失了不可断标记: ${JSON.stringify(joined)}`);
  // 「与」是词边界：不允许粘到后面的「自」上，否则标题仍然只能在更早的位置断行。
  assert.ok(!joined.includes(`与${WJ}自`), `「与」和「自」之间不应粘连: ${JSON.stringify(joined)}`);
  // 另外两个整词同样不可断。
  assert.ok(joined.includes(`审${WJ}美`), "「审美」被拆开");
  assert.ok(joined.includes(`排${WJ}版`), "「排版」被拆开");
  // 可见字符不能被改动，只允许多出零宽的 WORD JOINER。
  assert.equal(joined.replaceAll(WJ, ""), TITLE);
});

test("纯函数：纯英文标题是无害的 no-op", () => {
  assert.equal(joinWordsForDisplay("Quarterly Review Board"), "Quarterly Review Board");
  assert.equal(joinWordsForDisplay("Editorial Engine v2.2"), "Editorial Engine v2.2");
  assert.equal(joinWordsForDisplay("Deterministic output"), "Deterministic output");
});

test("纯函数：标点两侧仍可断行，不会被粘死", () => {
  const joined = joinWordsForDisplay("测量、方法与边界");
  assert.equal(joined.replaceAll(WJ, ""), "测量、方法与边界");
  // 顿号本身不是词，两侧都不插标记。
  assert.ok(!joined.includes(`量${WJ}、`), "顿号前不应粘连");
  assert.ok(!joined.includes(`、${WJ}方`), "顿号后不应粘连");
  // 词内仍然保护。
  assert.ok(joined.includes(`测${WJ}量`));
  assert.ok(joined.includes(`边${WJ}界`));
  // 英文里的空格/标点不会被粘。
  assert.equal(joinWordsForDisplay("Q1、Q2 review"), `Q1、Q2 review`);
});

test("纯函数：空串、单字、纯符号不崩且原样返回", () => {
  assert.equal(joinWordsForDisplay(""), "");
  assert.equal(joinWordsForDisplay("中"), "中");
  assert.equal(joinWordsForDisplay("—"), "—");
  assert.equal(joinWordsForDisplay("2026"), "2026");
  assert.equal(joinWordsForDisplay("   "), "   ");
});

test("纯函数：中英混排标题只保护汉字词，拉丁词与空格原样保留", () => {
  const joined = joinWordsForDisplay("Editorial Engine 与自动化排版");
  assert.equal(joined.replaceAll(WJ, ""), "Editorial Engine 与自动化排版");
  assert.ok(joined.startsWith("Editorial Engine "), `拉丁词被改动: ${JSON.stringify(joined)}`);
  assert.ok(joined.includes(`自${WJ}动${WJ}化`), "中英混排时「自动化」没有被保护");
  // 空格前后不插标记（空格本身就是断行机会）。
  assert.ok(!joined.includes(` ${WJ}`) && !joined.includes(`${WJ} `), "空格附近不应插标记");
});

function longestDisplayUnit(joined: string): number {
  let unit = 0;
  let longest = 0;
  const chars = Array.from(joined);
  for (let index = 0; index < chars.length; index++) {
    if (chars[index] === WJ) continue;
    unit = index > 0 && chars[index - 1] === WJ ? unit + 1 : 1;
    longest = Math.max(longest, unit);
  }
  return longest;
}

test("纯函数：长标题仍然保留断行机会，单个不可断单元不超过 3 字", () => {
  const title = "一个用于验证较长中文标题在固定宽屏版面中是否能够稳定换行且保持正文独立的测试标题";
  const joined = joinWordsForDisplay(title);
  assert.equal(joined.replaceAll(WJ, ""), title);
  const longest = longestDisplayUnit(joined);
  assert.ok(longest <= 3, `存在 ${longest} 字的不可断单元，长标题会失去折行能力`);
  assert.ok(longest >= 2, "标题里没有出现任何词内保护，变换可能没生效");
});

test("纯函数：ICU 原始长 segment 也细分，优先保留双字词组", () => {
  const title = "中国科学院长春光学精密机械与阿里巴巴研究院";
  const rawSegments = Array.from(new Intl.Segmenter("zh", { granularity: "word" }).segment(title));
  assert.ok(rawSegments.some((segment) => segment.segment === "精密机械" && segment.isWordLike === true), "测试应覆盖 4 字 ICU 原始 segment");
  assert.ok(rawSegments.some((segment) => segment.segment === "研究院" && segment.isWordLike === true), "测试应覆盖 3 字 ICU 原始 segment");

  const joined = joinWordsForDisplay(title);
  assert.equal(joined.replaceAll(WJ, ""), title);
  assert.ok(longestDisplayUnit(joined) <= 3, `ICU 原始长 segment 绕过了 3 字上限: ${JSON.stringify(joined)}`);
  // 4 字按「精密｜机械」细分，不切成语义较差的「精密机｜械」；3 字「研究院」保持完整。
  assert.ok(joined.includes(`精${WJ}密机${WJ}械`), `双字词组边界丢失: ${JSON.stringify(joined)}`);
  assert.ok(!joined.includes(`密${WJ}机`), "长 segment 切分后仍不应整体粘连");
  assert.ok(joined.includes(`研${WJ}究${WJ}院`), "3 字原始 segment 应保持完整");
});

// ---------------------------------------------------------------- 生成级

function a4Source(): string {
  const markdown = readFileSync(resolve(root, "examples/report.md"), "utf8");
  return generateTypst(parseMarkdown(markdown, { mode: "a4" }), typstOptions);
}

function deckSource(): string {
  const markdown = `---\ntitle: 词级断行\nsubtitle: 幻灯片\nmode: deck\ntheme: swiss\n---\n\n## ${TITLE}\n\n${TITLE}\n`;
  return generateTypst(parseMarkdown(markdown, { mode: "deck" }), typstOptions);
}

test("生成级：Deck 幻灯片标题带词内不可断标记，正文段落不带", () => {
  const source = deckSource();
  const titleCall = source.match(/#editorial-slide\(([^,]+),/);
  assert.ok(titleCall, "没有找到 editorial-slide 标题参数");
  assert.ok(titleCall[1]!.includes(WJ), `幻灯片标题缺少不可断标记: ${titleCall[1]}`);
  assert.ok(titleCall[1]!.includes(`自${WJ}动${WJ}化`), "幻灯片标题没有把「自动化」整词保护起来");

  // 同一句作为正文段落时保持逐字断行（不做任何变换）。
  const paragraph = source.split("\n").find((line) => line.includes(TITLE));
  assert.ok(paragraph, "没有找到正文段落");
  assert.ok(!paragraph.includes(WJ), `正文段落不应被变换: ${paragraph}`);
});

test("生成级：A4 封面标题带词内不可断标记，正文小节标题与段落不带", () => {
  const source = a4Source();
  const cover = source.match(/#editorial-cover\(([^,]+),/);
  assert.ok(cover, "没有找到 editorial-cover 标题参数");
  assert.ok(cover[1]!.includes(`自${WJ}动${WJ}化`), `封面标题没有保护「自动化」: ${cover[1]}`);

  // examples/report.md 的正文小节标题是「执行摘要」等，全部保持逐字断行。
  const headings = source.split("\n").filter((line) => line.startsWith("#heading("));
  assert.ok(headings.length > 0, "没有找到正文标题");
  for (const heading of headings) {
    assert.ok(!heading.includes(WJ), `正文小节标题不应被变换: ${heading}`);
  }
});

// ---------------------------------------------------------------- 渲染级

interface InkLine {
  top: number;
  bottom: number;
  left: number;
  right: number;
  inkWidth: number;
}

/** 行墨迹剖面：把 PNG 按空白行切成文本行，返回每行的横向墨迹范围。 */
function inkLines(pngPath: string): InkLine[] {
  const png = decodePng(new Uint8Array(readFileSync(pngPath)));
  const lines: InkLine[] = [];
  let current: InkLine | null = null;
  for (let y = 0; y < png.height; y++) {
    let count = 0;
    let left = -1;
    let right = -1;
    for (let x = 0; x < png.width; x++) {
      const index = (y * png.width + x) * 4;
      const lum = (png.data[index]! * 299 + png.data[index + 1]! * 587 + png.data[index + 2]! * 114) / 1000;
      if (lum < 200) {
        count += 1;
        if (left < 0) left = x;
        right = x;
      }
    }
    if (count > 0) {
      if (current) {
        current.bottom = y;
        current.left = Math.min(current.left, left);
        current.right = Math.max(current.right, right);
      } else {
        current = { top: y, bottom: y, left, right, inkWidth: 0 };
      }
    } else if (current) {
      current.inkWidth = current.right - current.left + 1;
      lines.push(current);
      current = null;
    }
  }
  if (current) {
    current.inkWidth = current.right - current.left + 1;
    lines.push(current);
  }
  return lines;
}

let coverResult: RenderResult | undefined;
function coverRender(): RenderResult {
  if (coverResult === undefined) {
    mkdirSync(outputRoot, { recursive: true });
    const markdown = readFileSync(resolve(root, "examples/report.md"), "utf8");
    coverResult = renderMarkdown(markdown, {}, {
      root,
      assetRoot: resolve(root, "examples"),
      output: output("title-wordwrap-cover"),
      preview: true,
      ppi: 72,
    });
  }
  return coverResult;
}

test("生成级：Deck 标题对原始长 segment 使用相同细分", () => {
  const title = "中国科学院长春光学精密机械与阿里巴巴研究院";
  const document = parseMarkdown(`---\ntitle: 词级断行\nmode: deck\ntheme: swiss\n---\n\n## ${title}\n\n正文\n`, { mode: "deck" });
  const source = generateTypst(document, typstOptions);
  const titleCall = source.match(/#editorial-slide\(([^,]+),/);
  assert.ok(titleCall, "没有找到 Deck 标题参数");
  assert.ok(!titleCall[1]!.includes(`密${WJ}机`), "真实 Deck 渲染仍把 4 字原始 segment 粘死");
  assert.ok(titleCall[1]!.includes(`精${WJ}密机${WJ}械`), "Deck 标题没有按双字词组细分");
});

test("渲染级：A4 封面标题断在词边界，第 2 行以「自」起始且明显更长", () => {
  const result = coverRender();
  const preview = result.previewPaths?.[0];
  assert.ok(preview, "封面没有生成 PNG 预览");
  const lines = inkLines(preview);
  // 封面只有标题 + 强调线 + 副标题 + 作者；前两行是标题的两行。
  assert.ok(lines.length >= 3, `封面墨迹行太少: ${lines.length}`);

  // 标题第一行与第二行：需要先跳过副标题/作者线，用“行高”筛出同字号的两行。
  const titleLines = lines.filter((line) => line.bottom - line.top >= 30).slice(0, 2);
  assert.equal(titleLines.length, 2, "封面标题应该占两行");

  const [first, second] = titleLines as [InkLine, InkLine];
  // 实测（ppi 72 → 1px = 1pt，42pt 汉字 = 42px 宽）：
  //   修复前：第 1 行「高审美文书素材库与自动」459px，第 2 行「化排版引擎」207px → 0.451
  //   修复后：第 1 行「高审美文书素材库与」373px，第 2 行「自动化排版引擎」287px → 0.769
  // 断言取 0.55：远离修复前的 0.451；即使首行将来被两端对齐拉满（287 / 478 = 0.60）也仍然成立。
  const ratio = second.inkWidth / first.inkWidth;
  assert.ok(ratio > 0.55, `第 2 行太窄，标题仍在词中间断行（ratio=${ratio.toFixed(3)}，修复前为 0.451）`);
  // 第二行以「自」起始：它的左边缘必须落在首行第一个字的同一列附近（同一个版心左界）。
  assert.ok(
    Math.abs(second.left - first.left) <= 8,
    `第 2 行没有回到版心左界（left=${second.left} vs ${first.left}）`,
  );
  assert.ok(result.pageCount === 3, `封面标题修复不应改变页数，实际 ${result.pageCount}`);
});

test("渲染级：长专名封面保持两行且主样例页数不退化", () => {
  mkdirSync(outputRoot, { recursive: true });
  const title = "阿里巴巴阿里巴巴阿里巴巴阿里巴巴实验室";
  const markdown = `---\ntitle: ${title}\nsubtitle: 长专名断行回归\nmode: a4\ntheme: swiss\n---\n\n# 正文\n\n正文保持独立。\n`;
  const result = renderMarkdown(markdown, {}, {
    root,
    output: output("title-wordwrap-long-segment"),
    preview: true,
    ppi: 72,
  });
  const preview = result.previewPaths[0];
  assert.ok(preview, "长专名封面没有生成 PNG 预览");
  const titleLines = inkLines(preview).filter((line) => line.bottom - line.top >= 30);
  // 20 字在 42pt / 170mm 版心中应为两行；修复前 5 个 4 字不可断单元会退化成三行。
  assert.equal(titleLines.length, 2, `长专名标题退化为 ${titleLines.length} 行（修复前为 3 行）`);
  assert.equal(coverRender().pageCount, 3, "长专名修复不应改变主样例页数");
});

// ---------------------------------------------------------------- 回归护栏

test("回归护栏：examples/report.md 仍是 3 页，examples/deck.md 仍是 5 页且 0 溢出", () => {
  mkdirSync(outputRoot, { recursive: true });
  const report = renderMarkdown(readFileSync(resolve(root, "examples/report.md"), "utf8"), {}, {
    root,
    assetRoot: resolve(root, "examples"),
    output: output("title-wordwrap-report"),
    preview: false,
  });
  assert.equal(report.mode, "a4");
  assert.equal(report.pageCount, 3, `A4 样张页数变了: ${report.pageCount}`);

  const deck = renderMarkdown(readFileSync(resolve(root, "examples/deck.md"), "utf8"), { mode: "deck" }, {
    root,
    assetRoot: resolve(root, "examples"),
    output: output("title-wordwrap-deck"),
    preview: false,
  });
  assert.equal(deck.pageCount, 5, `Deck 样张页数变了: ${deck.pageCount}`);
  assert.equal(deck.deckMeasurements?.length, 5);
  for (const measurement of deck.deckMeasurements ?? []) {
    assert.equal(measurement.overflowPt, 0, `第 ${measurement.slide} 页正文溢出 ${measurement.overflowPt}pt`);
    assert.equal(measurement.titleOverflowPt, 0, `第 ${measurement.slide} 页标题溢出 ${measurement.titleOverflowPt}pt`);
  }
});
