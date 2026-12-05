---
name: editorial-engine
description: Operate this repository's deterministic Markdown-to-PDF pipeline for A4 reports and 16:9 decks, including MCP render/patch tools plus critic, quality-corpus and benchmark verification.
---

# Editorial Engine Agent Skill

## 何时使用

- 在本仓库把 Markdown 渲染为 A4 出版长文或 16:9 演示 PDF。
- 通过 MCP 的 `render_editorial_pdf` / `patch_document_node` 生成或局部热修补文档。
- 需要运行 critic、quality corpus、benchmark、typecheck、测试来验证产物与性能。
- 需要确认 Markdown/AST 能力边界，避免写出解析器不支持的语法。

不适用：修改渲染器或排版原语本身、接入网络字体或远程图片、发布/打标签、替代人工视觉评审。

## 项目根与离线约束

- 项目根必须包含 `packages/tokens/tokens.typ` 与 `fonts/`；所有命令都在项目根执行。
- 离线：字体在 `fonts/`、Typst 包在 `vendor/typst`，编译带 `--ignore-system-fonts`；禁止远程 URL 资源，不执行 `npm install` 或网络请求。
- 不修改 `examples/`、`packages/`、`HANDOFF.md`、`package.json` 来"让检查通过"；产物写入 `dist/` 与 `.editorial/`。

## 核心工作流：parse → render → critic → verify

1. parse：`npm run render` 或 MCP 内部调用 `parseMarkdown`，生成语义 AST 与稳定节点 ID。
2. render：产品路径统一走异步入口 `renderDocumentAsync` / `renderMarkdownAsync`（CLI、MCP、quality、bench、热替换均已切换）。Deck 的物理测高（`typst eval`）与 PDF 编译（`typst compile`）两条命令并发执行，A4 没有测高、只有一条编译；Deck 另有逐页物理测高与溢出自动拆页。同步 `renderDocument` 保留且行为不变，与异步路径的 AST、measurements 与 `renderedDocument` 由 `render-async.test.ts` 断言一致；产物在**同一份代码**下可复现（编译带 `--creation-timestamp 0`），但跨版本不承诺字节相同——版面、页码或标题规则一改，PDF 字节就会变。
3. critic：确定性质检，读取 AST、PDF 与测量 sidecar；Deck 自动拆页后按**拆页后的最终文档**质检。
4. verify：typecheck、test、quality、bench，并核对报告字段，而不是凭截图判断。

### 渲染命令

```bash
npm run render -- --input examples/report.md --output dist/report.pdf
npm run render -- --input examples/deck.md   --output dist/deck.pdf
npm run render -- --input examples/deck.md --mode deck --theme swiss --asset-root examples --no-preview
npm run render:all
```

- 只支持 `--input`、`--output`、`--mode a4|deck`、`--theme paper|swiss|dark`、`--asset-root`、`--no-preview`、`--all`；没有其他 flag。
- `--asset-root` 默认是输入文件所在目录；图片路径相对它解析。
- 每次渲染写出：PDF、`<pdf>.ast.json`、`.editorial/tmp/<taskId>/<id>.typ`（`taskId` 每次调用唯一，结果里的 `typstPath` 指向它）；Deck 另有 `<pdf>.measurements.json`；默认在 PDF 旁生成 `<id>-<输出文件名哈希>-page-N.png` 预览。同一输出目录下带该输出哈希的其他预览（包括改文案后换了文档 ID 的旧图），以及哈希不属于目录里任何 PDF 的孤儿预览，会被清理。任务目录保留 24 小时，之后由后续渲染清扫（失败现场足够排查一天），`.editorial/tmp` 与 `.editorial/assets` 不会随调用次数无限增长。
- 预览覆盖 `1..pageCount`：Deck 自动拆页收敛后会额外补跑一次 PNG 导出，`previewPaths` 与 `previewDurationMs` 都是真实结果；开启预览约多 110–230 ms（5 页 / 20 页），`--no-preview` 零开销。
- `render:all` 固定渲染 `examples/report.md` 与 `examples/deck.md` 到 `dist/`。

### 质检与验证

```bash
npm run critic -- --ast dist/deck.pdf.ast.json --pdf dist/deck.pdf --asset-root examples --output dist/deck.critic.json
npm run critic -- --ast dist/report.pdf.ast.json --pdf dist/report.pdf --asset-root examples --output dist/report.critic.json
npm run quality
npm run quality:a4
npm test
npm run typecheck
npm run bench
npm run pixel-check -- --write dist --root dist --platform windows-latest --output benchmarks/platforms/windows-latest/manifest.json
npm run pixel-check -- benchmarks/platforms/windows-latest/manifest.json --root dist --output benchmarks/platforms/windows-latest/comparison.json
```

- `critic`：`--ast` 必填；`--pdf` 用于页数、字节与 Deck 测量 sidecar；`--output` 默认 `<ast>.critic.json`；`status=fail` 时进程退出码为 1。
- `quality`：25 例固定语料（2026-12-05 实测 25/25 直出、0 error、15 warning、0 预期不符；warning 全部是留白/密度提示，其中 8 条属于第 25 例 `25-auto-split`），报告写入 `benchmarks/quality-corpus/output/quality-report.json`。
- `quality:a4`：验证高级图文跨页、长边注、跨页三线表和低 DPI 反例。带可测项目的 A4 出图旁生成 `<pdf>.layout.json`，供 critic 报告页码与节点。
- `bench`：20 页 A4/Deck 加第 10 页热替换，写 `benchmarks/performance-report.json`（会覆盖该文件）。异步路径下 `compileDurationMs` 与 `measurementDurationMs` 分别记录各自命令耗时，两者之和大于墙钟 `durationMs` 是并发执行的证据，不是统计错误。预览默认关闭，页面 PNG 另走一次导出。
- `pixel-check`：记录产物清单或对比两份清单/目录；单输入输出 `not-run`（空清单是 `incomplete`），双输入才可能 `passed`。PNG 用内置解码器算像素指标（默认 `pixelMatchRate ≥ 0.995` 且 `maxChannelDifference ≤ 8`，判定使用未舍入比例），PDF 只比字节哈希。详见 `benchmarks/platforms/README.md`。
- 测试数量与性能数字不在本文件里维护：以 `npm test` 的实际输出、`HANDOFF.md` 和 `benchmarks/performance-report.json` 为准。测试与基准都是本机、本进程数据，不构成跨平台性能承诺。

## MCP 使用

启动：`npm run mcp`（stdio；项目根取 `EDITORIAL_WORKSPACE`，否则从 cwd 向上查找）。

- `render_editorial_pdf`：`markdown` 必填；可选 `mode`、`theme`、`doc_id`、`asset_root`、`output`、`enable_vlm`。
- `patch_document_node`：`doc_id`、`node_id`、`patch_json` 必填；可选 `asset_root`、`output`。
- `doc_id` 必须匹配 `^[A-Za-z0-9][A-Za-z0-9._-]*$`；缺省时由 Markdown 内容哈希生成 `doc-<12位>`。
- `asset_root` 与 `output` 按工作区真实路径（realpath）校验：工作区内的 Junction/符号链接指向外部时直接报错，未创建的输出路径按最近已存在祖先的真实路径判定。
- 文档持久化在 `.editorial/documents/<doc_id>.json`；自动拆页映射写入 `.editorial/documents/reflow/<doc_id>.json`（独立子目录，不会与名为 `<doc_id>.reflow` 的文档撞名）。
- Patch 的 JSON Pointer 相对"节点对象"，例如 `{"op":"replace","path":"/runs/0/text","value":"新文本"}`；只能定位顶层 `children` 节点，嵌套块通过父节点的路径访问（如 `/items/0/blocks/0/runs/0/text`）。数组下标必须是规范写法（`0`、`1`…或追加用的 `-`）；路径段不得为 `__proto__`、`constructor`、`prototype`，继承来的成员不可访问。
- Deck Patch 复用同一 `output` PDF 做单页替换，A4 是整篇重渲染；Deck 渲染与 Patch 必须使用同一个 `output`，A4 也建议保持一致。
- 目标节点已被自动拆页时：查看渲染结果 `reflow.sourceNodeMap`（原 ID → 片段 ID），对片段 ID 执行 Patch；直接 Patch 原 ID 会报错并列出片段 ID。
- Deck 热替换前置条件：现有 `<pdf>.ast.json` 与候选文档同源且非目标页完全一致、PDF 页数等于当前幻灯片数、未修改页的 layout 规划不变、目标页无溢出。不满足时自动回落全量渲染，返回 `hotPatch.applied=false` 与 `reason`：`source-mismatch` / `slide-count-changed` / `layout-drift` / `target-overflow`。测量 sidecar 缺失不属于回落条件，会直接报错。
- MCP 返回成功不等于质检通过：必须查看 `critic.status` 与 `critic.errors`。
- `enable_vlm` 只有在设置 `EDITORIAL_VLM_BASE_URL`、`EDITORIAL_VLM_MODEL`（可选 `EDITORIAL_VLM_API_KEY`、`EDITORIAL_VLM_MAX_PAGES`，默认 12 页）后才可能执行；默认 `vlm.status` 是 `disabled` 或 `not-configured`。文档标题不进入发给 VLM 的指令。

工具字段与返回值见 `references/mcp-and-verification.md`，Markdown 能力见 `references/markdown-syntax.md`。

## Markdown 契约摘要

- Front matter 支持 `title`、`subtitle`、`author`、`mode`、`theme`、`language`（ISO 639 码，传给排版器）。文档开头的 H1 在没有更高优先级标题时成为文档标题：A4 下它显示在封面并从正文移除；与 front matter `title` 不同则留作章节；Deck 没有封面，开头的 H1 保留为第一张幻灯片。
- 支持标题、段落、嵌套列表（列表项内可再放子列表、段落、代码块、引用）、GFM 表格、引用、图片、代码围栏、`---` 分隔线与 `<!-- pagebreak -->`（仅 A4）。
- 图片必须是本地资源，禁止 `http(s)://` 等远程 URL；Markdown 无法设置图片宽度（宽度是 AST 字段），独占图片默认 88%，行内图片默认 80%；图片的 Markdown title 成为图注 `caption`。
- 相邻的行内格式之间不插入空格；两个汉字之间的源码软换行不产生空格。HTML 注释被丢弃，`<br>` 是硬换行，其余原始 HTML 报错。
- ```` ```diagram ```` JSON：`kind` 为 `flow | svg | cetz | architecture | timeline | steps | bars | kpi`；flow/cetz 需要 `nodes`，svg 需要 `src`。图中的数值只缩小不截断；`cetz` 单行排布，只接受从前往后指的边，过宽会报错。
- `:::marginalia note="..." label="..."`：`note` 必填，`label` 可选；正文按顺序支持段落、列表、表格、图片；不支持标题、代码块、引用、分隔线或嵌套边注。
- ```` ```layout ```` JSON：仅 A4 支持，类型为 `advanced-image`、`feature-spread`、`thesis-page`、`cross-grid`；每个高级节点前后自动加弱分页，Deck 渲染会直接报错。
- `callout` 只存在于 AST，没有 Markdown 语法。

## Deck 专属

- 页面 338.667 × 190.5 mm；H1/H2 开始新幻灯片。Deck 不渲染 front matter 的 `title` / `subtitle` / `author`，需要封面请自己写成第一张幻灯片。
- 三种骨架 `standard | statement | evidence` 由 `planDeckLayouts` 规划，逻辑页连续三次同骨架会被 critic 记为 error；结构化图解页固定 `standard`。
- 物理测高字段：`titleHeight`、`bodyHeight`、`bodyWidth`、`availableHeight`、`bodyAvailableHeight`，派生 `contentHeight`、`fillRatio`、`whitespaceRatio`、`overflowPt`、`titleOverflowPt`；单位为 pt。
- 正文溢出（> 0.01pt）为 error；留白低于 45% 为 warning；单页超过 120 字为 warning。自动拆页只处理物理溢出，默认最多 6 轮，不因留白拆页。
- 续页标题为 `原标题 / 原标题（续 1）/ 原标题（续 2）…`，part 连续无重复，续页标题 id 形如 `<原标题id>-continued-<n>`；通过 `continuation` 分组继承源逻辑页的 layout。多轮拆页也不会出现两个「（续 1）」或 `-continued-1-continued-2` 这类链式 id。
- 拆页可观测性：`RenderResult.reflow`（`passes` / `changed` / `changes` / `unresolved` / `sourceNodeMap`），quality 报告的 `metrics.reflowPasses` / `reflowChanged` / `reflowUnresolved` 来自同一来源。
- 超长标题会自动缩小字号（standard 两行预算、statement 三行、最小 16pt/20pt）；仍放不下才报 `titleOverflowPt`。
- 垂直分布：`standard` 与 `evidence` 用「上下各一条 `1fr` 空白行 + 内容 `auto` 行」的 spacer 行网格，把**标题+正文组成的内容组**在可用区内垂直居中；`statement` 保持原样。水平几何与 `editorial-slide-measurement` 都没动，所以测高数值逐字段不变，`overflowPt`/`titleOverflowPt` 的判定行为也不变。

## 排版规则（展示标题 / 垂直分布 / 页码）

- 断行分两层：**展示级标题**（A4 封面标题 `document.title`、Deck 幻灯片标题 `slide.title`）走词级保护——`joinWordsForDisplay(text)` 用 `Intl.Segmenter("zh", { granularity: "word" })` 分词，在词内汉字之间插入 U+2060 WORD JOINER，并把「化 / 性 / 库 / 者…」这类单字构词后缀粘到前一个词尾（单个不可断单元最多 3 字）；**正文段落与 h2/h3 小节标题仍然逐字断行**（中文正文惯例，有意不改）。
- 这是展示标题的词级保护，不是通用中文自动断词：英文按空格断词不受影响，纯英文标题是无害的 no-op；变换只发生在生成 Typst 源时，AST、节点 ID、critic 文本与幻灯片切分都看不到它。
- A4 页码只在页眉出现一次，格式为「当前页 / 总页数」（如 `1 / 3`、`2 / 3`、`3 / 3`），页眉左侧保留 `EDITORIAL ENGINE` 与分隔线，页脚为 `none`；Deck 的页眉与页脚都是 `none`。
- 垂直居中不等于"美化指标"：`whitespaceRatio` 的定义没变，`dist/deck.pdf` 第 4 页仍是 `0.8198`；本轮没有新增"留白过多"告警规则，因为质量语料里有意的单页稀疏样例（05-table、21-compact-table 约 0.86，18-mixed-content 约 0.79，01/02 约 0.76）会被误报，是否加此类阈值需编辑另行确认。

## Critic 语义

- 分数只覆盖确定性结构：`score = 100 - 20×errors - 5×warnings`，`scoreScope` 固定为 `deterministic-structure`。
- 确定性质检的 `publicationReady` 恒为 `false`，`visualReview.status` 恒为 `not-run`。
- 只有 MCP 在 VLM 已配置、`enable_vlm=true` 且复核成功时才可能改写 `visualReview` / `publicationReady`；覆盖全部页面时为 `complete`，只覆盖部分页面时为 `partial` 且不能出版就绪。默认环境没有 VLM，因此不要宣称"可出版"。
- Deck 缺少测量 sidecar 会记 `deck-measurement` error。A4 读 `metrics.a4Layout`，Deck 的 `physicalMeasurement` 字段在 A4 中仍是 `not-run`。

## 排错

- Typst 编译失败：读 stderr 与结果里的 `typstPath`（位于 `.editorial/tmp/<taskId>/<id>.typ`）；常见原因是远程、越界或缺失资源，Deck 中用了高级 layout 节点，`flow` 缺 `nodes`，或 `layout` JSON 不符合 schema。
- Markdown 解析报错：`Raw HTML is not supported`（把标签放进代码跨度或改用 Markdown 语法）、`control character`（删掉该字符）、`Blockquotes hold text, lists and other quotes, not ...`（把代码块或表格移出引用）。
- 缺 Deck 测量：先做一次完整 Deck 渲染生成 `<pdf>.measurements.json`，再 Patch；不要删除或改名该 sidecar。
- 片段 ID 报错：用渲染结果或 `.editorial/documents/reflow/<id>.json` 的映射，改 Patch 片段。
- `Document not found`：当前 workspace 未渲染过该 `doc_id`；先用同一 MCP 根渲染。
- 非法的 `doc_id`：在 MCP 入口就被参数规则拦下（报错来自参数校验），不会走到渲染或文档库那一步。
- 路径越界（`assetRoot` / `asset_root` / `output` / 资源 / 热替换输出）：边界按真实路径（realpath）判定，工作区内的 Junction/符号链接指向外部、或已存在的父目录经链接落到工作区外都会被拒绝；尚不存在的输出路径用「最近已存在祖先的 realpath」校验。
- 资产找不到：CLI 用 `--asset-root`，MCP 用 `asset_root`（MCP 默认是工作区根目录，不是 `examples`）。

## 护栏

- 不要把确定性结构分当作出版就绪，也不要把 `quality` 的 25/25 说成视觉质量 100%。
- 不宣称「出版就绪」：真实 VLM 未配置、未运行；不宣称「跨平台一致」：只有 Windows 单平台产物，跨平台比较需要第二平台真实产物。
- 15 条留白/密度 warning 仍需要编辑或版面设计决策，不能靠改语料或放宽阈值消除。
- Deck 第 1/3/5 页仍偏稀疏、第 3/5 页结构同构，A4 第 2 页页尾约 19% 空白（不可拆分的 SVG 被推到下一页），都是待编辑决策，不要用改阈值或换语料掩盖。
- 不引入网络字体、远程图片或在线校验；不执行安装、git、tag、release、push，除非用户明确授权。
- 不发明命令与 flag；所有命令以 `package.json` 为准。
- 不修改既有样张、包或工作流来掩盖失败；失败应如实报告并保留复现命令。

## 参考

- [Markdown 与 AST 能力](references/markdown-syntax.md)
- [MCP 契约与验证清单](references/mcp-and-verification.md)
