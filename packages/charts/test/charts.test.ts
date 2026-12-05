import assert from "node:assert/strict";
import { test } from "node:test";
import {
  renderArchitectureSvg,
  renderBarsSvg,
  renderCetzFlow,
  renderDeckFlowSvg,
  renderDiagramSvg,
  renderFlowSvg,
  renderKpiSvg,
  renderStepsSvg,
  renderTimelineSvg,
} from "../src/index.ts";
import type { Diagram } from "../src/index.ts";

const fixedViewBox = 'viewBox="0 0 960 540"';

test("renders all five kinds deterministically through the unified API", () => {
  const diagrams: Diagram[] = [
    { kind: "architecture", layers: [{ label: "输入", items: ["Markdown", "JSON"] }] },
    { kind: "timeline", events: [{ date: "2024", label: "原型" }, { date: "2025", label: "发布" }] },
    { kind: "steps", items: ["解析", "编译", "验证"] },
    { kind: "bars", labels: ["A", "B"], values: [1, 2] },
    { kind: "kpi", items: [{ label: "通过率", value: 98, unit: "%" }] },
  ];
  for (const diagram of diagrams) {
    const first = renderDiagramSvg(diagram);
    assert.equal(first, renderDiagramSvg(diagram));
    assert.ok(first.includes(fixedViewBox));
    assert.ok(first.startsWith("<svg"));
    assert.ok(first.endsWith("</svg>"));
  }
});

test("architecture supports multiple layers and escapes every text field", () => {
  const svg = renderArchitectureSvg({
    kind: "architecture",
    title: "A < B & C",
    layers: [
      { label: "输入 & 解析", items: ["<Markdown>", "\"Schema\""] },
      { label: "输出", items: ["A4", "16:9"] },
    ],
  });
  assert.ok(svg.includes("A &lt; B &amp; C"));
  assert.ok(svg.includes("输入 &amp; 解析"));
  assert.ok(svg.includes("&lt;Markdown&gt;"));
  assert.ok(svg.includes("&quot;Schema&quot;"));
  assert.ok(!svg.includes("A < B"));
});

test("timeline alternates events and keeps explicit newlines bounded", () => {
  const svg = renderTimelineSvg({
    kind: "timeline",
    events: [
      { date: "2023", label: "起点", description: "第一行\n第二行\n第三行应截断" },
      { date: "2024", label: "扩展" },
      { date: "2025", label: "发布" },
    ],
  });
  assert.equal((svg.match(/<circle /g) ?? []).length, 3);
  assert.ok(svg.includes("第一行"));
  assert.ok(svg.includes("…"));
});

test("steps accepts labels and descriptions and truncates long Unicode text", () => {
  const svg = renderStepsSvg({
    kind: "steps",
    items: [
      { label: "这是一个特别长的步骤名称需要被换行和最终截断", description: "描述也必须安全截断".repeat(40) },
      "短步骤",
    ],
  });
  assert.ok(svg.includes("…"));
  assert.ok(svg.includes("短步骤"));
  assert.equal((svg.match(/<circle /g) ?? []).length, 2);
});

test("bars handles negative, zero, extreme and negative-zero values without grids", () => {
  const svg = renderBarsSvg({
    kind: "bars",
    labels: ["负值", "零", "正无穷大之外的极大有限值", "负零"],
    values: [-10, 0, Number.MAX_VALUE, -0],
  });
  assert.ok(svg.includes(">-10</tspan>"));
  assert.ok(svg.includes(">0</tspan>"));
  // The printed value is complete even for the largest finite number: it shrinks, it is never cut.
  assert.ok(svg.includes("1.7976931348623157e+308"));
  assert.ok(!svg.includes("…"));
  assert.ok(!svg.includes("NaN"));
  assert.ok(!svg.includes("Infinity"));
  assert.ok(!svg.includes("grid"));
  assert.equal((svg.match(/<line /g) ?? []).length, 1);
  const extremeRange = renderBarsSvg({ kind: "bars", labels: ["最小有限值", "最大有限值"], values: [-Number.MAX_VALUE, Number.MAX_VALUE] });
  assert.ok(!extremeRange.includes("NaN"));
  assert.ok(!extremeRange.includes("Infinity"));
  const allZero = renderBarsSvg({ kind: "bars", labels: ["A", "B"], values: [0, 0] });
  assert.ok(allZero.includes(fixedViewBox));
});

test("KPI uses large values and accepts bounded string values", () => {
  const svg = renderKpiSvg({
    kind: "kpi",
    items: [
      { label: "转化率", value: 42.5, unit: "%", note: "同比上升" },
      { label: "状态", value: "稳定", note: "无异常" },
      { label: "收入", value: 1_000_000, unit: "元" },
      { label: "误差", value: -0 },
    ],
  });
  assert.ok(svg.includes('font-size="46"'));
  assert.ok(svg.includes("42.5 %"));
  assert.ok(svg.includes("稳定"));
  assert.ok(svg.includes(">0</tspan>"));
});

test("legacy flow API and kind-less unified API retain DAG branching", () => {
  const flow = {
    nodes: ["输入", "解析", "幻灯片", "长文", "汇总"],
    edges: [["输入", "解析"], ["解析", "幻灯片"], ["解析", "长文"], ["幻灯片", "汇总"], ["长文", "汇总"]] as Array<[string, string]>,
  };
  assert.equal(renderDiagramSvg(flow), renderFlowSvg(flow));
  assert.equal(renderFlowSvg({ ...flow, kind: "flow" }), renderFlowSvg(flow));
  assert.ok(renderFlowSvg(flow).includes("marker-end"));
});

test("compact deck flow has a fixed landscape viewBox and preserves the default", () => {
  const flow = {
    nodes: ["入口", "编辑引擎", "16:9 演示", "A4 长文"],
    edges: [["入口", "编辑引擎"], ["编辑引擎", "16:9 演示"], ["编辑引擎", "A4 长文"]] as Array<[string, string]>,
  };
  const original = renderFlowSvg(flow);
  assert.equal(renderFlowSvg(flow), original);
  assert.notEqual(original, renderFlowSvg({ ...flow, layout: "compact" }));
  const compact = renderDeckFlowSvg(flow);
  assert.equal(compact, renderFlowSvg({ ...flow, layout: "compact" }));
  assert.equal(compact, renderDiagramSvg({ ...flow, layout: "compact" }));
  assert.equal(compact, renderDeckFlowSvg({ ...flow, layout: "layered" }));
  assert.ok(compact.includes('viewBox="0 0 960 220"'));
  assert.equal((compact.match(/<rect /g) ?? []).length, 5);
  assert.equal((compact.match(/<line /g) ?? []).length, 3);
  assert.throws(() => renderDeckFlowSvg({ nodes: [], edges: [] }), /nodes must not be empty/);
});

test("legacy positional bars signature remains supported", () => {
  const svg = renderBarsSvg(["A", "B"], [2, 3], "swiss");
  assert.ok(svg.includes(fixedViewBox));
  assert.ok(svg.includes(">A</tspan>"));
});

test("empty collections, invalid values and unsupported kinds fail clearly", () => {
  assert.throws(() => renderArchitectureSvg({ kind: "architecture", layers: [] }), /layers must not be empty/);
  assert.throws(() => renderArchitectureSvg({ kind: "architecture", layers: [{ label: "空", items: [] }] }), /items must not be empty/);
  assert.throws(() => renderTimelineSvg({ kind: "timeline", events: [] }), /events must not be empty/);
  assert.throws(() => renderStepsSvg({ kind: "steps", items: [] }), /items must not be empty/);
  assert.throws(() => renderKpiSvg({ kind: "kpi", items: [] }), /items must not be empty/);
  assert.throws(() => renderBarsSvg({ kind: "bars", labels: [], values: [] }), /labels must not be empty/);
  assert.throws(() => renderBarsSvg({ kind: "bars", labels: ["A"], values: [] }), /equal length/);
  assert.throws(() => renderBarsSvg({ kind: "bars", labels: ["A"], values: [Number.NaN] }), /must be finite/);
  assert.throws(() => renderBarsSvg({ kind: "bars", labels: ["A"], values: [Number.POSITIVE_INFINITY] }), /must be finite/);
  assert.throws(() => renderKpiSvg({ kind: "kpi", items: [{ label: "无效", value: Number.NaN }] }), /must be finite/);
  assert.throws(() => renderStepsSvg({ kind: "steps", items: ["  "] }), /non-empty string/);
  assert.throws(() => renderDiagramSvg({ kind: "unknown" } as never), /Unsupported diagram kind/);
});

test("item-count limits reject layouts that cannot remain legible", () => {
  assert.throws(() => renderArchitectureSvg({ kind: "architecture", layers: Array.from({ length: 7 }, () => ({ label: "L", items: ["I"] })) }), /at most 6/);
  assert.throws(() => renderTimelineSvg({ kind: "timeline", events: Array.from({ length: 9 }, () => ({ date: "D", label: "E" })) }), /at most 8/);
  assert.throws(() => renderStepsSvg({ kind: "steps", items: Array.from({ length: 7 }, () => "S") }), /at most 6/);
  assert.throws(() => renderBarsSvg({ kind: "bars", labels: Array.from({ length: 25 }, () => "L"), values: Array.from({ length: 25 }, () => 1) }), /at most 24/);
  assert.throws(() => renderKpiSvg({ kind: "kpi", items: Array.from({ length: 7 }, () => ({ label: "K", value: 1 })) }), /at most 6/);
});

/** Baselines of every wrapped text, read the way SVG applies `dy`: relative to the previous line. */
function baselines(svg: string): number[][] {
  return [...svg.matchAll(/<text [^>]*y="([-\d.]+)"[^>]*>(.*?)<\/text>/g)].map((match) => {
    let baseline = Number(match[1]);
    return [...match[2].matchAll(/<tspan [^>]*dy="([-\d.]+)"/g)].map((tspan) => (baseline += Number(tspan[1])));
  });
}

test("the lines of a wrapped label each sit on their own baseline", () => {
  const svg = renderStepsSvg({
    kind: "steps",
    items: [
      { label: "第".repeat(45), description: "描".repeat(70) },
      "短步骤",
    ],
  });
  const wrapped = baselines(svg).filter((lines) => lines.length === 3);
  // The label and the description of the first item are the only three-line texts.
  assert.equal(wrapped.length, 2);
  for (const lines of wrapped) {
    assert.equal(new Set(lines).size, 3, `lines share a baseline: ${lines.join(", ")}`);
    assert.equal(lines[1]! - lines[0]!, lines[2]! - lines[1]!);
  }
});

test("values are data: KPI and bar values shrink to fit and are never cut short", () => {
  const kpi = renderKpiSvg({
    kind: "kpi",
    items: Array.from({ length: 6 }, (_, index) => ({
      label: `指标${index + 1}`,
      value: index === 0 ? "1,234.56" : 98,
      unit: index === 0 ? "万元" : "%",
    })),
  });
  assert.ok(kpi.includes("1,234.56 万元"));
  assert.ok(!kpi.includes("…"));
  const value = /<text [^>]*font-size="(\d+)"[^>]*><tspan[^>]*>1,234\.56 万元<\/tspan>/.exec(kpi);
  assert.ok(value, "the long value should still be printed in full");
  assert.ok(Number(value[1]) < 46, `the long value should be set smaller than the default, got ${value[1]}`);
  // A Latin label is not cut while most of its line is still empty.
  const latin = renderArchitectureSvg({ kind: "architecture", layers: [{ label: "编译", items: ["Typst Compiler Pipeline"] }] });
  assert.ok(latin.includes("Typst Compiler"));
  assert.ok(latin.includes("Pipeline"));
  assert.ok(!latin.includes("…"));
});

test("the end events of a timeline lean outward so their text stays on the canvas", () => {
  const svg = renderTimelineSvg({
    kind: "timeline",
    events: [
      { date: "2026-01", label: "语义层立项并完成首个可用的解析器原型", description: "从 Markdown 到语义 AST 的完整链路首次打通" },
      { date: "2026-06", label: "测高协议", description: "引入物理测高" },
    ],
  });
  // The title (left-aligned, first in the document) is followed by three texts per event.
  const anchors = [...svg.matchAll(/<text [^>]*text-anchor="(\w+)"/g)].map((match) => match[1]).slice(1);
  assert.deepEqual(anchors, ["start", "start", "start", "end", "end", "end"]);
  // With the run-up to the other event available, nothing needs truncating.
  assert.ok(!svg.includes("…"));
  assert.ok(svg.includes("语义层立项并完成首个可用的解析器原型"));
});

test("the layered flow validates its graph and fits each name to its box", () => {
  assert.throws(() => renderFlowSvg({ nodes: ["A"], edges: [["A", "ghost"]] }), /does not exist: "ghost"/);
  assert.throws(() => renderDeckFlowSvg({ nodes: ["A"], edges: [["ghost", "A"]] }), /does not exist: "ghost"/);
  assert.throws(() => renderFlowSvg({ nodes: ["A", "A"], edges: [] }), /unique/);
  assert.throws(() => renderFlowSvg({ nodes: ["A"], edges: ["A"] as never }), /must be pairs/);
  assert.throws(() => renderFlowSvg({ nodes: Array.from({ length: 201 }, (_, index) => `N${index}`), edges: [] }), /at most 200 nodes/);
  const svg = renderFlowSvg({ nodes: ["一个特别特别长的节点名称需要被限制在方框内部并且截断处理掉", "B"], edges: [] });
  const first = baselines(svg)[0];
  // The 170 x 72 px box holds two lines of at most 9.6 em at 16 px.
  assert.equal(first?.length, 2);
  assert.ok(svg.includes("…"));
});

test("a CeTZ flow sizes each box to its name and refuses what one line cannot show", () => {
  const code = renderCetzFlow({ nodes: ["Markdown 源文件输入", "语义 AST 解析器"], edges: [["Markdown 源文件输入", "语义 AST 解析器"]] });
  assert.equal((code.match(/content\(/g) ?? []).length, 2);
  assert.equal((code.match(/rect\(/g) ?? []).length, 2);
  assert.equal((code.match(/line\(/g) ?? []).length, 1);
  // The boxes are as wide as their names: the long first name gets a wider box than a short one would.
  const widths = [...code.matchAll(/rect\(\(([-\d.]+), -0\.36\), \(([-\d.]+), 0\.36\)/g)].map((match) => Number(match[2]) - Number(match[1]));
  assert.ok(widths[0]! > widths[1]! && widths[1]! > 1.8, `box widths ${widths.join(", ")}`);
  // The edge runs from the right edge of its source to the left edge of its target.
  assert.match(code, /line\(\(0\.05, 0\), \(0\.75, 0\), stroke: rgb\("#5C5852"\), mark: \(end: "stealth"\)\)/);
  // An edge pointing left would be hidden under the boxes between its ends.
  assert.throws(() => renderCetzFlow({ nodes: ["A", "B"], edges: [["B", "A"]] }), /must point from an earlier node to a later one/);
  assert.throws(() => renderCetzFlow({ nodes: ["A", "B"], edges: [["A", "A"]] }), /earlier node to a later one/);
  assert.throws(() => renderCetzFlow({ nodes: Array.from({ length: 13 }, (_, index) => `N${index}`), edges: [] }), /at most 12 nodes/);
  const long = ["一个特别特别长的节点名称", "另一个特别特别长的节点名称", "再来一个特别特别长的节点名称", "最后一个特别特别长的节点名称"];
  assert.throws(() => renderCetzFlow({ nodes: long, edges: [] }), /cm wide/);
  assert.throws(() => renderCetzFlow({ nodes: ["A"], edges: [["A", "ghost"]] }), /does not exist: "ghost"/);
});
