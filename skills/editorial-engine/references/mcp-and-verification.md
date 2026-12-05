# MCP 契约与验证清单

本文件依据 `packages/mcp-server/src/server.ts`、`packages/hot-patch/src/*`、`packages/critic/src/critic.ts`、`packages/critic/src/acceptance.ts`、`packages/layout-engine/src/render.ts`、`typst.ts`、`measure.ts`、`paths.ts`、`png.ts`、`pixel-check.ts`、`packages/primitives/primitives.typ` 与 `packages/tokens/tokens.typ` 编写。

## 启动与工作区

```bash
npm run mcp
```

- 传输方式为 stdio；服务名 `editorial-engine`，版本 `0.1.0`。
- 工作区根取 `findProjectRoot(process.env.EDITORIAL_WORKSPACE ?? process.cwd())`，必须能找到 `packages/tokens/tokens.typ` 与 `fonts/`。
- `asset_root` 与 `output` 由 `assertWithinWorkspace` 按**真实路径**（realpath）限制在工作区内：工作区内的 Junction/符号链接指向外部、或输出路径的已存在父目录经链接落到工作区外都会报错，形如 `<label> must stay inside the workspace: <原路径> (resolved real path: <真实路径>)`。尚不存在的输出路径用「最近已存在祖先的 realpath」校验。

## 工具一：render_editorial_pdf

### 输入

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `markdown` | string | 是 | Markdown 正文，可含 front matter、`diagram` 围栏、`layout` 围栏 |
| `mode` | `"a4"` \| `"deck"` | 否 | 覆盖 front matter 的 `mode` |
| `theme` | `"paper"` \| `"swiss"` \| `"dark"` | 否 | 覆盖 front matter 的 `theme` |
| `enable_vlm` | boolean | 否 | 请求 VLM 视觉复核，需要 `EDITORIAL_VLM_*` 环境变量 |
| `doc_id` | string | 否 | 文档 ID；必须匹配 `^[A-Za-z0-9][A-Za-z0-9._-]*$` |
| `asset_root` | string | 否 | 资源根目录；缺省为工作区根，必须是工作区内的路径 |
| `output` | string | 否 | PDF 路径；缺省 `dist/<document.id>.pdf`，必须在工作区内 |

### 行为

1. `parseMarkdown(markdown, { id: doc_id, mode, theme })`。
2. `await renderDocumentAsync(document, { root, assetRoot, output })`（异步入口：物理测高与编译并发），Deck 自动测高与溢出拆页。
3. 用 `renderedDocument`（拆页后的最终文档）生成 `criticDocument`，并读取 `<pdf>.measurements.json` 作为 Deck 测量。
4. `store.save(renderedDocument)`；有拆页变化时写 reflow map，否则清除。
5. 可选 VLM；失败只记 `vlm.error`，不改变确定性 critic。
6. 返回一个 JSON 文本块。

### 响应

响应是 `RenderResult` + `critic` + `vlm` 的 JSON 文本：

| 字段 | 说明 |
| --- | --- |
| `documentId` | 文档 ID |
| `mode` / `theme` | 实际生效值 |
| `renderedDocument` | 拆页后的最终 AST（已写入 `.ast.json` 与文档库） |
| `pdfPath` / `astPath` / `typstPath` | 产物路径 |
| `previewPaths` | 逐页 PNG 路径，覆盖 `1..pageCount`；Deck 自动拆页收敛后会补跑一次 PNG 导出 |
| `pageCount` / `bytes` | PDF 页数与字节数 |
| `durationMs` / `compileDurationMs` / `previewDurationMs` / `measurementDurationMs` / `reassembleDurationMs` | 分段计时；并行路径下编译与测高各记自身命令耗时，两者之和会大于墙钟 `durationMs` |
| `measurementPath` | Deck 测量 sidecar 路径（A4 无） |
| `measurementTypstPath` | 测量用 Typst 路径（Deck 有） |
| `deckMeasurements` | 逐页测量数组（Deck 有） |
| `reflow` | `{ enabled, passes, changed, changes, unresolved, sourceNodeMap }`（仅 Deck） |
| `hotPatch` | 仅 Patch 响应出现：`{ applied, reason? }` |
| `pageScope` | `"document"` 或 `"slide"` |
| `slideIndex` | 热替换的目标页（仅 slide） |
| `execution` | `"sync"` 或 `"parallel"`，只用于诊断本次渲染的命令调度方式，不影响任何计时或产物字段 |
| `critic` | 质检报告，见下文 |
| `vlm` | `{ requested, configured, status, report?, error? }`；`status` 为 `disabled`/`not-configured`/`partial`/`complete`/`error` |

`reflow.changes` 每项为 `{ sourceSlide, nodeId, strategy, resultingSlides }`，`strategy` 为 `node-boundary`、`list-items`、`table-rows`、`text-runs`。`unresolved` 是仍无法拆分的幻灯片编号。`sourceNodeMap` 是原节点 ID → 片段/克隆节点 ID 数组。

自动拆页生成的续页标题是 `原标题（续 1）`、`原标题（续 2）`…，part 从 1 起连续、多轮拆页也不会重复，续页标题 id 为 `<原标题id>-continued-<n>`（不会出现 `-continued-1-continued-2` 这类链式 id）。

## 工具二：patch_document_node

### 输入

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `doc_id` | string | 是 | 必须已在当前工作区的文档库中 |
| `node_id` | string | 是 | 顶层 `children` 节点 ID |
| `patch_json` | array | 是 | JSON Patch 操作数组 |
| `asset_root` | string | 否 | 同渲染 |
| `output` | string | 否 | 必须与渲染时使用同一个 PDF 路径 |

`patch_json` 的 `op` 联合类型：

| op | 必需字段 |
| --- | --- |
| `add` | `path`, `value` |
| `remove` | `path` |
| `replace` | `path`, `value` |
| `test` | `path`, `value` |
| `move` | `from`, `path` |
| `copy` | `from`, `path` |

- `path` 是相对目标节点对象的 JSON Pointer，必须 `/` 开头；`~0` 表示 `~`，`~1` 表示 `/`。
- 只能选择顶层节点；节点内部字段可用 `/runs/0/text`、`/items/-`、`/body/0/runs/0/text` 等路径修改。
- 不能在文档级新增/删除顶层节点；增删幻灯片请重新渲染。
- 示例：`[{"op":"replace","path":"/runs/0/text","value":"新的正文"}]`
- 路径规则：段不得为 `__proto__`、`constructor`、`prototype`（报 `JSON Patch path must not address ...`），只访问对象自身的成员（继承成员报 `Path does not exist`），数组下标必须是 `0`、`1`…这样的规范写法或追加用的 `-`（`0x1`、`1.0`、` 1` 一律按越界处理）。这些规则堵住了通过 `add /__proto__/x` 改写进程全局原型的路径。

### 行为与响应

1. `store.load(doc_id)`；不存在报 `Document not found: <id>`。
2. `patchDocumentNode` 校验 Patch 结果仍满足 `editorialDocumentSchema`。
3. 目标节点已因自动拆页消失时，会从拆页映射读取片段；若有片段，报错并列出所有可 Patch 的片段 ID。
4. Deck：查找目标页，调用 `replaceDeckSlide` 做单页热替换；A4：`await renderDocumentAsync(..., { preview: false })` 全量重渲染。
5. 重新生成 critic，保存最终文档，返回 `RenderResult` + `patch` + `critic`。
6. `patch` 为 `{ nodeId, operationCount, durationMs }`。

## 文档存储

- 目录：`<workspace>/.editorial/documents/`。
- AST：`<doc_id>.json`，每次 render/patch 后保存最终文档，并做 schema 校验。
- 拆页映射：`reflow/<doc_id>.json`（文档库下的独立子目录），内容为 `Record<string, string[]>`。渲染有拆页变化时写入，无变化时清除；Patch 热替换成功时保留旧映射，回落全量渲染时按是否拆页重写或清除。映射文件放在子目录里，是为了不与名为 `<doc_id>.reflow` 的文档撞名——以前清除 `a` 的映射会删掉文档 `a.reflow` 的 AST。
- ID 校验：`^[A-Za-z0-9][A-Za-z0-9._-]*$`。MCP 入口的 `doc_id` 参数先按同一规则校验，Markdown 解析出的文档 ID 在保存前也会被 schema 拒绝，所以非法 ID 不会产生任何渲染产物。
- 未传 `doc_id` 时，ID 由 Markdown 原文哈希得到；同一份 Markdown 重复渲染会覆盖同一文档。
- 工作区不同（不同 MCP 根）时文档库不共享。

## Deck 热替换语义

Patch 进入热替换前会检查：

1. 输出 PDF 存在，否则报 `Render the deck before patching it: <path>`；`output` 同样要满足真实路径（realpath）工作区边界，链接把它指到工作区外会被拒绝。
2. PDF 页数等于当前 `splitDeckSlides` 的幻灯片数，否则回落 `slide-count-changed`。
3. `<pdf>.ast.json` 可读取、文档元数据一致且非目标页与候选 AST 完全一致，否则回落 `source-mismatch`，避免把不同来源的页面混装。
4. `<pdf>.measurements.json` 存在，否则报 `Deck measurements are missing; run a full deck render before patching`。
5. 除目标页外，其余页的 layout 规划不变，否则回落 `layout-drift`。
6. 目标页单独编译后的测量无 `overflowPt` / `titleOverflowPt`，否则回落 `target-overflow`。

回落时执行完整 `renderDocumentAsync`，响应 `hotPatch: { applied: false, reason }`，`pageScope` 变为 `"document"`。热替换成功时只替换目标页、页数与页序不变、只复制目标页预览、写回合并后的测量 sidecar，`pageScope: "slide"`。

## 排版规则（展示标题 / 垂直分布 / 页码）

- 展示级标题词级不断行：A4 封面标题（`document.title`）与 Deck 幻灯片标题（`slide.title`）在生成 Typst 源时经过 `joinWordsForDisplay(text)`——用 `Intl.Segmenter("zh", { granularity: "word" })` 分词，在词内相邻汉字之间插入 U+2060 WORD JOINER，并把「化 / 性 / 库 / 者…」这类单字构词后缀粘到前一个词尾，单个不可断单元最多 3 字（`DISPLAY_UNIT_MAX_CHARS = 3`）。Deck 测量文档用同一变换，保证 `titleHeight` 不漂移。
- 正文逐字断行：A4 正文段落与 h2/h3 小节标题仍然逐字断行（中文正文惯例，有意不改），`renderRuns` 未改动。英文按空格断词不受影响；纯英文/数字标题是无害的 no-op。
- 变换只存在于生成的 Typst 源：AST、节点 ID、critic 文本、`textFromRuns`、幻灯片切分看到的都是原文，`<pdf>.ast.json` 里没有 WORD JOINER。这是展示标题保护，不是通用中文自动断词。
- Deck 垂直分布：`editorial-slide`（standard）与 `editorial-slide-evidence` 改为「上下各一条 `1fr` 空白行 + 内容 `auto` 行」，把**标题+正文组成的内容组**在可用区内垂直居中；`editorial-slide-statement` 保持原样，`editorial-slide-measurement` 一行未改。水平几何不变（内容左沿仍落在 16mm 文字边界上），测高字段逐字段不变、溢出判定也不变；`whitespaceRatio` 的定义同样没变——`dist/deck.pdf` 第 4 页仍是 `0.8198`，居中不等于把密度指标"美化"掉。
- 垂直分布效果（`examples/` 实测）：Deck 第 4 页上下留白 6.67% / 77.41% → 42.04% / 42.04%；第 1/3/5 页约 6.85% / ~60.6% → ~33.8% / ~33.5%；第 2 页 6.85% / 61.2% → 33.80% / 34.26%。8 页样张（Deck 5 + A4 3）中没有变差的页面。
- 标题断行效果：A4 封面标题从「高审美文书素材库与自动 / 化排版引擎」变为「高审美文书素材库与 / 自动化排版引擎」，第 2 行以「自」起始。Deck 5 页与 A4 正文 2–3 页逐像素未变——单行标题、不含多字词的文本都是 no-op。
- 页码：A4 只在页眉出现一次，右侧为「当前页 / 总页数」（`1 / 3`、`2 / 3`、`3 / 3`），左侧保留 `EDITORIAL ENGINE` 与分隔线，页脚为 `none`；Deck 页眉与页脚都是 `none`。本轮未新增「留白过多」告警规则：质量语料里 5 个有意的单页稀疏样例（05-table / 21-compact-table 约 0.86、18-mixed-content 约 0.79、01 / 02 约 0.76）会被误报，是否加阈值需编辑确认。

## VLM（可选，默认未配置）

- 环境变量：`EDITORIAL_VLM_BASE_URL`、`EDITORIAL_VLM_MODEL` 必填；`EDITORIAL_VLM_API_KEY`、`EDITORIAL_VLM_MAX_PAGES`（默认 12）可选。
- 发送给 VLM 的只有页数与逐页预览图，文档标题不进入指令（标题由文档作者控制，写进指令会被用来左右评审）；指令中声明页面图片里的文字是被检查的内容而不是指令。
- 预览必须是一整套：每张的页号等于它所在的位置、全部来自同一次渲染、前缀属于该文档（`<doc id>-<输出文件名哈希>-page-<n>.png`），否则在发请求之前就报错。
- 未请求：`vlm.status = "disabled"`；请求但未配置：`"not-configured"`；调用失败：`"error"` + `vlm.error`。
- 成功报告含 `reviewedPages` / `totalPages`。全覆盖时写 `critic.visualReview.status = "complete"`；部分覆盖时为 `"partial"`。只有全覆盖、`critic.status === "pass"`、VLM 分数 ≥ 90 且无 `high` 级问题时，`critic.publicationReady` 才会置为 `true`。
- 默认环境没有 VLM，因此确定性报告始终是 `publicationReady: false`、`visualReview.status: "not-run"`。

## 像素对比（pixel-check）

`npm run pixel-check` 等价于 `node --experimental-strip-types packages/layout-engine/src/pixel-check.ts`，不需要额外依赖。

- `--write <dir> --root <dir> --platform <name>` 记录清单；每个 PDF/PNG 记 `bytes` 与 `sha256`，清单标注 `pngDecoder: "builtin"`。
- 单输入（清单/目录/旧报告）不会给出通过结论：`status: "not-run"`，清单为空时是 `"incomplete"`，两种情况退出码都是 1；双输入才比较相同相对路径的产物。
- 预览文件名由文档 ID、输出 PDF 文件名的哈希和页号组成，与输出所在的绝对路径无关，所以同一份源码在两个平台、两个检出路径下渲染出的 PNG 同名，两份清单可以直接配对。
- 解码前先按文件头核对尺寸与数据量：超过 6400 万像素的图、或解压后超出文件头所声明大小的数据，都会在分配内存之前被拒绝。
- PDF 只比字节哈希，不代表视觉一致。PNG 字节相同直接通过；不同则用内置解码器（node:zlib；仅 8 位、非隔行、color type 2/6）解码为 RGBA：尺寸必须一致，`pixelMatchRate ≥ 0.995` 且 `maxChannelDifference ≤ 8` 才算 `passed`。
- 通过/失败判定使用未舍入比例 `rawMatchRate = equal / total`；`pixelMatchRate` 的 6 位舍入值只用于报告展示，因此「0.9949996 显示成 0.995」不会再假通过。
- color type 2 的 tRNS 键色被解释为透明（键色像素 `alpha=0`）并参与像素比较，所以 RGB 数据相同但透明度不同不算一致。color type 6 带 tRNS、tRNS 长度不是 6 字节、tRNS 出现在首个 IDAT 之后，一律报 `Invalid PNG: ...`。
- `--min-match`、`--max-channel` 可调阈值；`--left-root`、`--right-root` 指定两侧产物目录，否则不同 PNG 无法读取、不能通过。
- 16 位、调色板、灰度、隔行 PNG 会被明确拒绝（`Unsupported PNG: ...`）；没有 gamma/ICC 校正。
- 单平台报告（含仓库内 `benchmarks/platforms/windows-latest/`）不得说成通过；跨 OS 汇总与 CI 作业改动需要单独授权。

## 验证清单

```bash
npm run typecheck
npm test
npm run quality
npm run bench
npm run render -- --input examples/report.md --output dist/report.pdf --no-preview
npm run render -- --input examples/deck.md --output dist/deck.pdf --no-preview
npm run critic -- --ast dist/report.pdf.ast.json --pdf dist/report.pdf --asset-root examples --output dist/report.critic.json
npm run critic -- --ast dist/deck.pdf.ast.json --pdf dist/deck.pdf --asset-root examples --output dist/deck.critic.json
```

逐项检查：

1. `typecheck` 无输出、退出码 0。
2. `npm test` 全部通过；以最终 `ℹ tests` / `ℹ pass` / `ℹ skipped` 为准，本文件不再抄录用例总数与分布（见 `HANDOFF.md` 的当轮记录）。测试的临时目录与文档库写入会在测试结束后清理，不留残余。
3. `quality`：`total = 25`、`pass = 25`、`errors = 0`、`expectationMismatches = 0`、`warnings = 15`（全部为留白/密度提示，其中 8 条来自 `25-auto-split`），报告在 `benchmarks/quality-corpus/output/quality-report.json`。
4. `bench`：`benchmarks/performance-report.json` 含 `schemaVersion`、`parameters`、`environment`、`corpus`、`fullRender.deck`、`fullRender.a4`、`hotReplacement`、`totalDurationMs`；每个 `summary` 含 `compileDurationMs`、`measurementDurationMs`、`durationMs` 的 `count`/`min`/`max`/`mean`/`median`/`p95`。`preview` 必须为 `false`，页数必须为 20，热替换目标页为 10。具体数值以该文件为准，结果只描述本机本进程，不构成跨平台承诺。
5. 渲染产物：`dist/report.pdf`（A4，通常 3 页）、`dist/deck.pdf`（Deck，通常 5 页）、两份 `<pdf>.ast.json`、`dist/deck.pdf.measurements.json`、以及逐页 PNG 预览（A4 3 张、Deck 5 张，共 8 张）。字节数随版面/页码/标题规则变化，跨版本不要互相比较。
6. Deck 测量：5 页，`overflowPt` 与 `titleOverflowPt` 全为 0（样本正常情况下）；`whitespaceRatio` 仍按 `1 - contentHeight / availableHeight` 计算，垂直居中不改变它的取值（`dist/deck.pdf` 第 4 页仍为 `0.8198`）。
7. critic：两份报告 `scoreScope = "deterministic-structure"`、`publicationReady = false`、`visualReview.status = "not-run"`；Deck 的 `metrics.physicalMeasurement.status = "complete"` 且 `metrics.slideMeasurements.length = 5`；A4 的 `physicalMeasurement.status = "not-run"` 且 `slideMeasurements` 为空。
8. MCP 端到端：先 render 再 patch 同一 `output`；Deck patch 返回 `pageScope: "slide"`、`hotPatch.applied: true`；对已拆页的原节点 ID 执行 patch 应返回含"片段"的 MCP 错误。
9. 排版事实：A4 页眉右侧是「当前页 / 总页数」（`1 / 3`、`2 / 3`、`3 / 3`），页脚 `none`，页码只出现一次；Deck 页眉页脚都是 `none`。Deck 短内容页（`standard` / `evidence`）的内容组垂直居中，`statement` 保持原样。

新增测试与测试卫生：`slide-balance.test.ts`（7 例）守护短内容页的垂直分布、`editorial-slide-measurement` 字段不变与 A4 页码契约；`title-wordwrap.test.ts`（10 例）守护 `joinWordsForDisplay` 的纯函数行为、生成级注入范围与真实断行结果；`pixel-check.test.ts` 中「解码真实 Typst PNG」的用例改为现场渲染一张 PNG 再解码，不再依赖 `.editorial/test-output` 里的历史文件，因此全量测试为 0 skipped。

## Critic 报告字段

| 字段 | 含义 |
| --- | --- |
| `documentId` | 文档 ID |
| `status` | `pass`（无 error/warning）/ `warn`（有 warning）/ `fail`（有 error） |
| `score` | `max(0, 100 - 20×errors - 5×warnings)` |
| `scoreScope` | 固定 `"deterministic-structure"` |
| `publicationReady` | 确定性质检恒为 `false` |
| `visualReview` | `{ status: "not-run" }`；VLM 部分覆盖后为 `partial`，全覆盖后为 `complete` |
| `errors` / `warnings` / `checks` | `{ id, status, message }` 数组 |
| `metrics.characters` / `nodes` / `images` | 文本字符数、顶层节点数、图片数 |
| `metrics.slides` / `maxSlideCharacters` / `slideLayouts` | Deck 页数、单页最大字数、逐页骨架 |
| `metrics.physicalMeasurement` | `{ status: "not-run" \| "complete" \| "unavailable", unit?, source?, protocol?, minWhitespaceRatio?, measurementDurationMs? }` |
| `metrics.slideMeasurements` | 逐页测量数组；A4 为空数组 |
| `metrics.pageCount` / `pdfBytes` | 传入 `--pdf` 或 MCP 渲染时存在 |
| `limitations` | 质检边界说明 |

Deck 规则：`slide-overflow-*` 为 error；`slide-whitespace-*` 为 warning（阈值 `0.45`）；单页超过 120 字为 warning；逻辑页连续三次相同骨架为 error；缺少/页数不匹配的测量数据为 `deck-measurement` error。

## Deck 测量 sidecar 字段

路径：`<pdf>.measurements.json`。

| 字段 | 说明 |
| --- | --- |
| `version` / `source` / `protocol` / `unit` | 固定 `1` / `"typst-context-measure"` / `"eval"` / `"pt"` |
| `minWhitespaceRatio` | `0.45` |
| `measurementDurationMs` | 本次测量耗时 |
| `slides[]` | `slide`, `layout`, `titleHeight`, `bodyHeight`, `bodyWidth`, `availableHeight`, `bodyAvailableHeight`, `titleOverflowPt`, `contentHeight`, `fillRatio`, `whitespaceRatio`, `overflowPt` |

派生关系：`fillRatio = contentHeight / availableHeight`，`whitespaceRatio = max(0, 1 - fillRatio)`，`overflowPt = max(0, bodyHeight - bodyAvailableHeight)`，`titleOverflowPt = max(0, titleHeight - availableHeight)`。

## Quality 报告字段

`benchmarks/quality-corpus/output/quality-report.json`：

- `total`、`pass`、`rate`、`errors`、`warnings`、`expectationMismatches`、`outputDir`、`cases`。
- 每个 case：`id`、`mode`、`path`、`expectedDirectPass`、`directPass`、`expectationMet`、`failureReasons`、`errors`、`warnings`、`metrics`。
- `directPass` 要求无 error、`pageCount > 0`、Deck 物理测量为 `complete`。
- `runQualityCorpus(...)` 是 **async**，返回 `Promise<QualityCorpusReport>`；调用方要 `await`。
- 质检对象是拆页后的最终文档（`criticDocument(rendered.renderedDocument, ...)`），并有一道页数一致性护栏：critic 页数、测量页数、渲染页数不一致时追加 `acceptance-page-mismatch` error 并把 `status` 置为 `fail`。
- `metrics` 除 `score`/`status`/`pageCount`/`pdfBytes`/`durationMs`/`measurementDurationMs`/`characters`/`nodes`/`slides`/`maxSlideCharacters`/`slideLayouts`/`images`/`physicalMeasurementStatus` 外，还含拆页可观测字段 `reflowPasses`、`reflowChanged`、`reflowUnresolved`。
- 第 25 例 `25-auto-split.md` 必然触发自动拆页（4 页、2 轮拆页），用来守护拆页、页数护栏与续页编号；它的 8 条 warning 全部是单页字数与留白提示，不构成 error。

## Benchmark 报告字段

- `parameters`：`warmup`、`iterations`、`hotSlide`、`preview`、`expectedPageCount`、`outputDir`。
- `environment`：`platform`、`arch`、`node`、`typst`、`note`。
- `corpus`：A4 与 Deck 语料的路径、`sha256`、字节数。
- `fullRender.deck` / `fullRender.a4`：`warmup`、`iterations`、`summary`。
- `hotReplacement`：`warmup`、`iterations`、`summary`、`reassemblyInstrumentation`。
- 样本字段：`compileDurationMs`、`measurementDurationMs`、`durationMs`、`pageCount`、`bytes`、`previewDurationMs`、`pdfPath`；热替换样本另有 `targetSlide`、`reassembleDurationMs`。
- 基准走 `renderDocumentAsync`，样本里的 `compileDurationMs` / `measurementDurationMs` 各是单条命令耗时；并发时两者之和大于 `durationMs` 属正常，`durationMs` 才是墙钟总耗时。

## 产物路径速查

| 路径 | 内容 |
| --- | --- |
| `dist/<name>.pdf` | 最终 PDF |
| `<pdf>.ast.json` | 最终语义 AST（拆页后） |
| `<pdf>.measurements.json` | Deck 测量 sidecar |
| `<pdf>.critic.json` | critic CLI 报告（Deck 自动读取同目录的 `<pdf>.measurements.json`） |
| `.editorial/tmp/<taskId>/<doc>.typ` | 生成的 Typst 源码（`taskId` 每次调用唯一，即结果里的 `typstPath`；任务目录保留 24 小时，之后由后续渲染清扫） |
| `.editorial/documents/<id>.json` | MCP 文档库 AST |
| `.editorial/documents/reflow/<id>.json` | MCP 拆页映射 |
| `.editorial/assets/` | 生成的图解 SVG（与任务目录同生命周期：保留 24 小时，之后由后续渲染清扫） |
| `.editorial/benchmark/` | bench 生成的 PDF |
| `<pdf 目录>/<doc id>-<输出文件名哈希>-page-N.png` | 逐页预览（哈希只取输出 PDF 的文件名，与绝对路径无关；同一输出下带该哈希的其他预览，以及哈希不属于目录里任何 PDF 的孤儿预览，会被清理） |
