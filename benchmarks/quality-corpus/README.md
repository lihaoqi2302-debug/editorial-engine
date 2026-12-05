# 固定质量测试语料：无 VLM 直出验收

24 个小型、单页 Deck 覆盖正常文本、行内样式、无序/有序列表、表格、quote、提示性引用、代码、flow diagram、长标题、120 字边界、合法 SVG 图片，以及不同主题和混合内容；第 25 例 `25-auto-split` 刻意做成超长单段落，用于覆盖自动拆页（多页）路径。共 25 例。

## 口径

`directPass` 必须同时满足：

1. `parseMarkdown` 成功；
2. `renderDocumentAsync` 以 `preview: false` 编译 PDF 成功；
3. Deck 的真实 Typst 物理测高成功；
4. `criticDocument` 的 `errors` 为空，且 PDF 页数有效。质检对象是**自动拆页后的最终文档**（`rendered.renderedDocument`）；`report.metrics.pageCount`、`<pdf>.measurements.json` 的测量页数与 `rendered.pageCount` 不一致时，acceptance 会追加 `acceptance-page-mismatch` error。

密度、留白等 `warnings` 会完整保留，但不等于直出错误；`score` 只描述确定性质检，**不是 VLM 分数，也不代表出版就绪**。通过率为 `pass / total`。没有调整任何质量阈值。

语料不引用远程资产。所有图片的相对路径均以 `examples` 为根，运行时 `assetRoot=examples`，例如 `assets/architecture.svg`。每例均使用 manifest 指定的 `mode` 与文件名作为稳定 id。

`12-exactly-120` 的正文为 116 个无空白字符，加 4 字页面标题，共 120；计数包含标题，与 `criticDocument` 的实际规则一致。

`07-callout-note` 是提示性引用输入的验收覆盖。当前 Markdown 解析器没有 callout 语法，也不生成 `callout` AST 节点；本语料不声称已验证独立 callout 节点的渲染。

`expectedDirectPass` 由实际运行结果诚实记录，不能用来替代质检。`expectationMet` 独立检查结果与预期是否一致，失败原因在 `failureReasons` 和 `errors` 中给出。若规则或实现变化，应保留运行证据后更新预期，而不是修改阈值。

`25-auto-split` 是自动拆页（reflow）的固定覆盖：单页放一个约 1800 字的中文长段落，物理测高必然溢出，渲染器需要多轮拆分才能收敛。它用来证明验收评价的是**拆页后的最终文档**——`criticDocument` 的页数、`<pdf>.measurements.json` 的测量页数与 `<pdf>.ast.json` 的逻辑页数三者必须一致。该例当前拆成 4 页、2 轮拆页，`metrics.reflowPasses = 2`、`reflowChanged = true`、`reflowUnresolved = []`；每页约 460 字，因此产生 4 条单页密度警告和 4 条留白警告，均为警告，不影响 `directPass`。acceptance 另有一条 `acceptance-page-mismatch` 护栏：三方页数不一致时直接升级为 error。

最近一次实测（2026-12-05，全面审查轮，25 例全量）：**25/25，100%**，无 VLM，0 个错误，15 条警告，0 个预期不符。25 份 AST 与 2026-12-03 的产物逐字节相同；PDF 有 22 份逐字节相同，`02-inline-emphasis`、`07-callout-note`、`20-english-code` 三份的字节变了。原因是本轮的渲染修正，语料与阈值没有改动：旧渲染在相邻的行内片段之间插入一个空格，这三例的正文因此出现多余空格（例如 `用 稳定的规则 约束版面`、`The  assetRoot  is  examples .`），修正后消失；`20-english-code` 另受「文档语言传给 Typst」这一修正影响（它声明了 `language: en`）。用上一版源码的副本逐例渲染核对过：只应用相邻片段修正时，02 与 07 变成新哈希，20 变成另一个哈希——它还差语言一项；其余 22 例在两种修正下都不变。测量 sidecar 只有计时字段不同。

首次实测（2026-12-03，25 例全量）为 **25/25，100%**，无 VLM，0 个错误，15 条警告，0 个预期不符。15 条警告全部是留白/密度提示：其中 7 条属原 24 例，8 条属新增的 `25-auto-split`（4 条单页密度、4 条留白），均不影响 `directPass`。警告不掩盖错误，也没有为凑通过而修改语料或放宽阈值。

历史基线：加入 `25-auto-split` 之前为 24/24、7 条警告；开发首轮曾因斜体 `#em(...)` 编译失败得到 23/24，渲染器修正后复跑全部通过。

## 运行

在项目根执行：

```sh
node --experimental-strip-types packages/critic/src/acceptance.ts \
  --manifest benchmarks/quality-corpus/manifest.json \
  --output .editorial/quality-corpus
```

可直接省略 `--manifest` 使用默认语料。`--input` 支持按 id 或语料相对路径过滤的 `*`、`**`、`?` glob，例如：

```sh
node --experimental-strip-types packages/critic/src/acceptance.ts --input '*-code' --output .editorial/quality-code
```

程序输出汇总 JSON 并写入 `<output>/quality-report.json`。汇总包含 `total/pass/rate/errors/warnings` 与每例指标、错误、警告、失败原因。API：

```ts
import { runQualityCorpus } from "./packages/critic/src/acceptance.ts";
// 异步：每个用例的渲染走并行 Typst 执行器（测高与编译并发）
const report = await runQualityCorpus("benchmarks/quality-corpus/manifest.json", ".editorial/quality-corpus");
```

完整验收不使用 VLM，也不生成 PNG。单测只渲染一个临时小 Deck 和真实语料里的 `25-auto-split` 一例，验证统计结构、测量接入，并核对拆页后的页数三者一致，不重复执行整份固定语料。
