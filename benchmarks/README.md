# Editorial Engine 固定语料性能 / 热替换基准

本目录与 `packages/layout-engine/src/benchmark.ts` 提供独立基准，不修改渲染器、Typst 模板、语义 Schema 或 MCP。

## 固定输入

- `corpus/deck-20.md`：中文 16:9 Deck，20 个二级标题对应 20 页，含列表、表格和引文。
- `corpus/a4-20.md`：中文 A4 长文，固定自然分页内容，包含封面、正文、列表、表格、引文和代码。

报告记录两个文件的 SHA-256。每次完整渲染都断言 PDF **恰为 20 页**，因此语料或排版变化导致页数改变时会失败，而不会静默输出不符合要求的基准。所有渲染均传 `preview: false`，并断言没有 PNG 预览及预览耗时。

## 运行

在项目根目录执行（Node.js 需支持项目现有的 TypeScript strip-types 运行方式）：

```sh
node --experimental-strip-types packages/layout-engine/src/benchmark.ts \
  --warmup 1 \
  --iterations 3 \
  --hot-slide 10 \
  --json .editorial/benchmark/report.json
```

`npm run bench` 是同一脚本的固定参数包装（`--warmup 1 --iterations 3 --json benchmarks/performance-report.json`），会覆盖仓库内的性能报告；这条命令与下面的手工命令产出的 JSON 结构相同。

也可以减少正式轮次做一次快速复核：

```sh
node --experimental-strip-types packages/layout-engine/src/benchmark.ts --warmup 0 --iterations 1
```

参数：

| 参数 | 默认值 | 含义 |
| --- | ---: | --- |
| `--warmup` | 1 | 预热轮数，可为 0；不纳入摘要统计 |
| `--iterations` | 3 | 正式测量轮数，至少为 1 |
| `--hot-slide` | 10 | Deck 热替换目标页，范围 1–20 |
| `--output-dir` | `.editorial/benchmark` | PDF 与临时基准产物目录 |
| `--json` | 无 | 额外写入的 JSON 路径；完整 JSON 始终写到 stdout |

每轮顺序为：20 页 Deck 完整渲染、20 页 A4 完整渲染、目标页热替换。完整渲染走异步入口 `renderDocumentAsync`：Deck 的物理测高（`typst eval`）与 PDF 编译（`typst compile`）并发启动，A4 只有一条编译命令。热替换会修改目标页标题后调用现有 `replaceDeckSlide`，包括目标页测量和编译、PDF 页面重组与写回。默认一轮预热加三轮正式测量共进行 8 次完整渲染和 4 次热替换。

也可编程调用：

```ts
import { runBenchmark } from "./packages/layout-engine/src/benchmark.ts";

const report = await runBenchmark({ warmup: 1, iterations: 3, hotSlide: 10 });
```

## JSON 口径

- `fullRender.deck` / `fullRender.a4`：分别保存 `warmup` 与 `iterations` 原始样本。
- 每个原始样本保存 `compileDurationMs`、`measurementDurationMs`、`durationMs`、`pageCount`、`bytes`，并保留 PDF 路径与轮次。
- `compileDurationMs` 与 `measurementDurationMs` 各是单条 Typst 命令的墙钟耗时。并发执行时两者之和大于 `durationMs` 是预期现象（重叠部分被算了两次），不是统计错误；`durationMs` 是这次渲染的真实墙钟时间。
- `summary` 分别汇总编译、Deck 测量和总耗时的 `minMs`、`maxMs`、`meanMs`、`medianMs`、`p95Ms`。p95 使用 nearest-rank；`bytes` 与 `pageCount` 只保留逐轮原值。
- `hotReplacement`：保存相同计时字段及 `targetSlide`。这里的 `compileDurationMs` 是目标单页编译，`durationMs` 是完整热替换操作总耗时，`pageCount` 是重组后的 20 页。
- `environment`：记录 Node、Typst、OS 平台和架构；结果只描述本次实际运行，**不宣称跨平台性能**。
- `totalDurationMs`：整个基准调用的墙钟总耗时，不是各渲染耗时的替代值。

## PDF 重组计时与资源复用

`RenderResult.reassembleDurationMs` 已实现：完整渲染固定为 `0`，热替换记录实际 PDF 重组耗时，不用总耗时减其他阶段进行估算。

`replaceDeckSlide` 加载原 PDF，只从单页 PDF 复制目标页，再通过 `removePage` + `insertPage` 原位替换。这样保留原页树和共享字体资源，避免“新建空文档并复制所有原页”造成逐页重复嵌入字体。计时从目标页复制开始，覆盖原位替换、保存和写回；两次 `PDFDocument.load`（原 PDF 与单页 PDF）发生在计时起点之前，不计入 `reassembleDurationMs`，AST 写入、测量合并及预览复制也只计入总耗时。

`hotReplacement.reassemblyInstrumentation.available` 为 `true`，每个热替换样本均包含 `reassembleDurationMs`。当前报告是 `benchmarks/performance-report.json`；不同日期或源码版本的结果不能直接混为同一组基准。

## 本机实测（2026-12-05 12:34，全面审查轮）

`npm run bench`（1 次预热 / 3 次测量，20 页语料，热替换第 10 页，`preview: false`）；环境 Windows x64 / Node v24.16.0 / Typst 0.15.1。对应 `benchmarks/performance-report.json` 的 `createdAt: 2026-12-05T04:34:30.313Z`。

| 项目 | 均值 | 区间 | P95 |
| --- | ---: | --- | ---: |
| Deck 完整渲染 | 140.33 ms | 140–141 ms | 141 ms |
| A4 完整渲染 | 162.33 ms | 161–165 ms | 165 ms |
| 单页热替换（第 10 页） | 145.00 ms | 143–146 ms | 146 ms |

- Deck 分项：编译均值 104.00 ms、测高均值 106.33 ms，两者之和大于 140.33 ms 的总时长，两条命令确实重叠执行。A4 只有编译一条命令，均值 153.33 ms。
- 单页热替换分项：目标页编译 87.00 ms、测量 86.67 ms，PDF 重组 8/7/6 ms。
- 与同日早些时候的同一套命令（Deck 141.00 / A4 160.67 / 热替换 143.67 ms）相差不超过 1%，属机器负载波动，不构成「代码变快或变慢」的结论；本机「< 200 ms」目标保持成立。
- 本轮代码含相邻行内片段不再插空格、列表项的嵌套块渲染、文档语言透传与任务目录清扫。清扫只在一次进程的第一次渲染（此处是预热轮）扫描，测量轮不含它的开销；实测总时长 1,986 ms，与上一份 1,884 ms 的差别同属机器波动。
- 语料 PDF 字节数与上一份报告相同（Deck 119,303 B、A4 199,809 B），即排版输出未被本轮修正改变。

## 本机实测（2026-12-03 19:1x）

`npm run bench`（1 次预热 / 3 次测量，20 页语料，热替换第 10 页，`preview: false`）；环境 Windows x64 / Node v24.16.0 / Typst 0.15.1。

| 项目 | 均值 | 区间 | P95 |
| --- | ---: | --- | ---: |
| Deck 完整渲染 | 127.33 ms | 126–129 ms | 129 ms |
| A4 完整渲染 | 154.33 ms | 152–159 ms | 159 ms |
| 单页热替换（第 10 页） | 133.00 ms | 132–134 ms | 134 ms |

- Deck 分项：编译均值 98.67 ms、测高均值 98.00 ms，两者之和大于 127.33 ms 的总时长，即两条命令确实重叠执行。A4 只有编译一条命令，均值 147.67 ms。
- 单页热替换分项：目标页编译 85.67 ms、测量 80.33 ms，PDF 重组 6–8 ms。
- 与上一轮（同为并发渲染，但未含本轮版面/页码/标题改动）相比：Deck 127.00 ms、A4 155.33 ms、热替换 130.33 ms；更早的串行基线为 Deck 246 ms、A4 226.33 ms、热替换 239.33 ms（P95 250 ms）。热替换始终保持在本机「< 200 ms」目标内。
- 结论边界：只描述当前机器与当前进程，不构成跨平台承诺。并行收益受 CPU/IO 争用影响——并发时两条命令各自耗时从约 80 ms 涨到约 98 ms，实际省下的是原本串行的那段进程启动开销。
- 产物字节与源码版本绑定：编译带 `--creation-timestamp 0`，同一份代码重复渲染可复现；跨版本不承诺字节相同（本轮改了版面垂直分布、A4 页码与展示标题断行，`dist/report.pdf` 与 `dist/deck.pdf` 的字节数都变了）。

## 测试

```sh
node --experimental-strip-types --test packages/layout-engine/test/benchmark.test.ts
```

单测通过依赖注入验证预热/正式轮次、参数、`preview:false`、热替换目标页、字段透传与统计，不重复执行大型基准，也不渲染任何页面；唯一的子进程是报告环境信息时的一次 `typst --version`。语料文件的 SHA-256 在测试里钉住了前 16 位：改动语料必须是有意的决定，因为此前记录的所有耗时都是在这份字节上测得的。不满足基准契约的渲染结果（页数不是 20、热替换没落到目标页、非法的重组计时、带预览）会被拒绝而不是被计时。真实 PDF 页数由独立手工基准运行验证。


## 双轨质量验收

- `npm run quality` 运行原有 Deck 语料，核对物理测高、渲染页数和拆页结果。120 字和 45% 留白仍作为编辑提示。
- `npm run quality:a4` 对 A4 报告、高级跨页、连续长边注和跨页三线表运行静态检查，并验证低 DPI 反例在第 2 页得到指定诊断。结果写入 `.editorial/quality-a4/quality-report.json`。两条命令都会在结果偏离语料预期时退出失败。
- A4 的 `<pdf>.layout.json` 由 Typst 查询实际页码和定位标记生成。边注、表头、图文跨页文本栏和已定位图片的诊断带节点 ID 和页码。A4 的 PNG 和 JPEG 质检优先读取 Typst 记录的落版图片框宽、高和适配方式。完整显示按等比缩小后的有效尺寸计算，裁切和拉伸采用分辨率较低的一轴。缺少几何数据的旧产物和 Deck 仍沿用宽度估算。
- 正常渲染和 Deck 热替换先在任务目录生成产物，再更新最终输出。普通编译、预览导出和可恢复的写入失败保留上一版文件。同一进程的异步调用按输出排队，遇到忙碌输出的同步调用会报错。多个进程共享输出目录时应使用单一写入方。
