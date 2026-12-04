---
title: 高级 A4 版面样张
subtitle: 非对称图文跨页 / 核心论点宣言 / 十字报纸网格
author: Editorial Engine
mode: a4
theme: paper
language: zh
---

<!-- ADVANCED_LAYOUT_SAMPLE_START -->
// 该标记之间是可直接复制的 Typst 独立样张。Markdown 层的同版式样张见 examples/advanced.md（layout 围栏）。
// 测试直接执行这里定义的 primitive，而不经过 markdown.ts。导入与图片路径相对于 Typst --root 项目根。

#import "/packages/primitives/primitives.typ": *
#apply-editorial-base(theme: "paper", mode: "a4")[

#editorial-adv-feature-spread(
  "VISUAL ESSAY / 01",
  "让图像与论证拥有不同的阅读速度",
  [
    窄栏保留连续论证，宽栏用固定容器承载图像。非对称不是随意分割，而是让信息权重直接决定版面比例。
    第一屏由文字建立问题，第二屏交换图文位置，用同一组视觉证据继续叙事。
  ],
  "/examples/assets/architecture.svg",
  continuation: [
    跨页不是重复模板。第二页把视觉证据移到阅读入口，同时保留独立的续写标题与正文。
    图像始终服从 211 mm 高的固定容器；裁剪不会改变文本栏宽或推动分页。
  ],
  continuation-title: "同一组证据，另一种阅读入口",
  caption: [本地 SVG · cover 模式 · 0.75 pt 暖灰边框],
)

#pagebreak()

#editorial-adv-thesis-page(
  [真正的高级感，不来自装饰，而来自可执行的约束。],
  kicker: "CORE THESIS / 03",
  title: "设计的价值，在于减少每一次决策的不确定性",
  support: [统一字体、比例、留白与图片几何，让内容可以变化，版面秩序保持稳定。],
  attribution: "Editorial Engine · Layout Contract",
  number: "03",
)

#pagebreak()

#editorial-adv-cross-grid(
  editorial-adv-grid-cell(
    "01 / GRID",
    "语义先于样式",
    [标题、正文与图解先成为结构，再映射为视觉原语。四象限共享同一套栅格与阅读节奏。],
  ),
  editorial-adv-image(
    "/examples/assets/architecture.svg",
    height: 72mm,
    fit: "contain",
    caption: [contain：完整保留图像，空余区域允许留白],
  ),
  editorial-adv-image(
    "/examples/assets/architecture.svg",
    height: 72mm,
    fit: "cover",
    align-x: "right",
    caption: [cover：填满并裁切，align-x 控制裁切重心],
  ),
  editorial-adv-grid-cell(
    "04 / OUTPUT",
    "确定性落版",
    [四象限由一条连续十字轴组织，图文混排不会改变列宽、行高或页高。],
  ),
)

#pagebreak()

#grid(
  columns: (1fr, 1fr, 1fr),
  column-gutter: 6mm,
  editorial-adv-image("/examples/assets/architecture.svg", height: 72mm, fit: "cover", caption: [cover · 裁切]),
  editorial-adv-image("/examples/assets/architecture.svg", height: 72mm, fit: "contain", caption: [contain · 完整]),
  editorial-adv-image("/examples/assets/architecture.svg", height: 72mm, fit: "stretch", caption: [stretch · 拉伸]),
)

]
<!-- ADVANCED_LAYOUT_SAMPLE_END -->

## 图片容器契约

- `width` 与 `height` 描述外容器几何，不由图片原始宽高比反推；`caption` 位于容器之外。
- 默认边框为主题暖灰色 `0.75 pt`，可用 `border: none` 或显式 stroke 覆盖。
- `cover` 填满并裁切，`contain` 完整显示并留白，`stretch` 同时撑满两个轴；仅 `stretch` 会改变宽高比。
- `align-x: left | center | right` 与 `align-y: top | center | bottom` 控制 `cover` 的裁切重心及 `contain` 的贴齐方式。
- 图片路径由主渲染管线先完成 asset-root 校验与解析；primitive 不联网、不下载远程资源。

## 编译样张

从项目根执行，下面的代码块直接取自上方标记区间，不依赖远程资产或系统字体：

```powershell
$source = Get-Content -Raw -Encoding utf8 examples/layouts.md
$typst = [regex]::Match($source, '(?s)<!-- ADVANCED_LAYOUT_SAMPLE_START -->(.*?)<!-- ADVANCED_LAYOUT_SAMPLE_END -->').Groups[1].Value
New-Item -ItemType Directory -Force .editorial/tmp | Out-Null
Set-Content -Encoding utf8 .editorial/tmp/layouts.typ $typst
typst compile --root . --font-path fonts --package-path vendor/typst --package-cache-path vendor/typst --ignore-system-fonts --creation-timestamp 0 .editorial/tmp/layouts.typ .editorial/test-output/layouts.pdf
```

预期输出为 5 页 A4 PDF：2 页图文跨页、1 页核心论点、1 页十字网格、1 页三种图片 `fit` 对照。

## 主代理接入 AST 的函数签名建议

建议新增独立节点，不复用现有 `image` 节点的可选字段，以免改变普通 Markdown 图片语义。`resolveImage(src)` 必须先返回 Typst 可访问的本地路径，再调用这些函数。

```ts
type EditorialAdvancedFit = "cover" | "contain" | "stretch";
type EditorialAdvancedAlignX = "left" | "center" | "right";
type EditorialAdvancedAlignY = "top" | "center" | "bottom";

interface EditorialAdvancedImageNode {
  id: string;
  type: "advanced-image";
  src: string;
  alt?: string;
  width?: string;             // 建议限制为 mm/cm/pt/%；默认 "100%"
  height: string;             // 建议限制为 mm/cm/pt，禁止缺省，固定容器高
  fit?: EditorialAdvancedFit; // 默认 "cover"
  alignX?: EditorialAdvancedAlignX;
  alignY?: EditorialAdvancedAlignY;
  caption?: string;
  border?: boolean | string;  // true/缺省 = 0.75pt + theme.rule；false = none
}

interface EditorialFeatureSpreadNode {
  id: string;
  type: "feature-spread";
  kicker: string;
  title: string;
  body: InlineRun[];
  continuation?: InlineRun[];
  continuationTitle?: string;
  image: Pick<EditorialAdvancedImageNode, "src" | "alt" | "fit" | "caption">;
  imageRatio?: number;        // 开区间 (0, 1)，默认 0.58
  gap?: string;               // 默认 "10mm"
  height?: string;            // 默认 "211mm"，需适配实际版心
}

interface EditorialThesisPageNode {
  id: string;
  type: "thesis-page";
  statement: InlineRun[];
  kicker?: string;
  title?: string;
  support?: InlineRun[];
  attribution?: string;
  number?: string;
  height?: string;            // 默认 "211mm"
}

type EditorialCrossGridCell =
  | { kind: "article"; label: string; title: string; body: InlineRun[] }
  | { kind: "image"; image: EditorialAdvancedImageNode };

interface EditorialCrossGridNode {
  id: string;
  type: "cross-grid";
  cells: [EditorialCrossGridCell, EditorialCrossGridCell, EditorialCrossGridCell, EditorialCrossGridCell];
  height?: string;            // 默认 "211mm"
  gutter?: string;            // 默认 "8mm"
  rowRatio?: number;          // > 0，默认 1
}
```

Typst 映射建议（正文统一经 `renderRuns`；字符串统一 JSON 转义）：

```ts
// feature-spread
`#editorial-adv-feature-spread(${s(kicker)}, ${s(title)}, [${runs(body)}], ${s(resolveImage(src))}, continuation: ${runsOrNone}, continuation-title: ${sOrNone}, caption: ${contentOrNone}, theme: ${s(theme)}, fit: ${s(fit)}, image-ratio: ${ratio})`

// thesis-page
`#editorial-adv-thesis-page([${runs(statement)}], kicker: ${s(kicker)}, title: ${sOrNone}, support: ${contentOrNone}, attribution: ${sOrNone}, number: ${sOrNone}, theme: ${s(theme)})`

// cross-grid：cells 严格按 NW、NE、SW、SE 展开
`#editorial-adv-cross-grid(${cells.map(renderCell).join(", ")}, theme: ${s(theme)}, gutter: ${length(gutter)})`

// advanced-image
`#editorial-adv-image(${s(resolveImage(src))}, width: ${length(width)}, height: ${length(height)}, fit: ${s(fit)}, align-x: ${s(alignX)}, align-y: ${s(alignY)}, caption: ${textOrNone}, alt: ${s(alt)}, border: ${strokeOrNoneOrAuto}, theme: ${s(theme)})`
```

接入时应在 `renderNode` 遇到高级节点前后插入 `#pagebreak()`，或在 Markdown 层把这些节点规范化为页级 section。`feature-spread` 自身只负责中间那一次分页，不吞掉节点前后分页。
