import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Diagram } from "./index.ts";
import { renderDiagramSvg, renderFlowSvg } from "./index.ts";

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const projectRoot = resolve(packageRoot, "../..");
const examplesOutput = resolve(packageRoot, "examples");
const assetsOutput = resolve(projectRoot, "examples/assets");
mkdirSync(examplesOutput, { recursive: true });
mkdirSync(assetsOutput, { recursive: true });

const diagrams: Record<string, Diagram> = {
  architecture: {
    kind: "architecture",
    title: "Editorial Engine 分层架构",
    layers: [
      { label: "内容输入", items: ["Markdown", "语义 Schema", "MCP Patch"] },
      { label: "编辑引擎", items: ["版面规划", "主题 Tokens", "确定性图解"] },
      { label: "质量保障", items: ["物理测量", "结构 Critic", "溢出修复"] },
      { label: "发布输出", items: ["16:9 演示", "A4 长文", "SVG 资产"] },
    ],
  },
  timeline: {
    kind: "timeline",
    title: "从文本到可验证出版物",
    events: [
      { date: "01 · 输入", label: "语义解析", description: "结构化内容与意图" },
      { date: "02 · 组织", label: "版面生成", description: "主题与节奏规划" },
      { date: "03 · 验证", label: "编译测量", description: "以证据定位溢出" },
      { date: "04 · 交付", label: "迭代发布", description: "局部修补与导出" },
    ],
  },
  steps: {
    kind: "steps",
    title: "确定性内容生产步骤",
    items: [
      { label: "解析", description: "Markdown → 语义 AST" },
      { label: "排版", description: "模板与主题绑定" },
      { label: "编译", description: "Typst 离线生成" },
      { label: "质检", description: "逐页测量与修复" },
    ],
  },
  bars: {
    kind: "bars",
    title: "各环节处理耗时",
    labels: ["解析", "编译", "预览", "质检"],
    values: [42, 168, 96, 28],
    unit: "毫秒",
  },
  kpi: {
    kind: "kpi",
    title: "本期编辑质量指标",
    items: [
      { label: "结构完整度", value: 98, unit: "%", note: "必需章节全部覆盖" },
      { label: "版面通过率", value: 96, unit: "%", note: "物理测量无溢出" },
      { label: "平均修复耗时", value: 1.8, unit: "秒", note: "单页局部修补" },
    ],
  },
};

const assets = Object.fromEntries(
  Object.entries(diagrams).map(([name, diagram]) => [name, renderDiagramSvg(diagram, name === "steps" ? "swiss" : "paper")]),
);
for (const [name, content] of Object.entries(assets)) {
  writeFileSync(resolve(examplesOutput, `${name}.svg`), content, "utf8");
  writeFileSync(resolve(assetsOutput, `${name}.svg`), content, "utf8");
}

// Preserve the original DAG example and CLI compatibility.
writeFileSync(resolve(examplesOutput, "pipeline.svg"), renderFlowSvg({
  nodes: ["Schema", "Typst 编译", "PDF", "逐页预览", "MCP Patch"],
  edges: [["Schema", "Typst 编译"], ["Typst 编译", "PDF"], ["PDF", "逐页预览"], ["逐页预览", "MCP Patch"]],
}, "swiss"), "utf8");
console.log(`Generated ${Object.keys(assets).length} chart assets in ${assetsOutput}`);
