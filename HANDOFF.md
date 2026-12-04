# Editorial Engine 工作交接报告（第三次接手：独立审查、缺陷修复与证据重建轮）

**报告日期：** 2026-12-05（Asia/Shanghai）  
**项目根目录：** `C:\Users\39282\Documents\Qoder\2026-12-02\e8303f9a\editorial-engine`  
**报告性质：** 接手 → 独立复现与审查 → 修复缺陷 → 在当前代码上重建全部证据 → 本地 Git 基线 → 本报告  
**状态口径：** 本文件描述提交历史中的当前工作树，不代表已发布、已跨平台验收或已出版放行。  
**版本控制：** 本地 Git 已初始化（默认分支 `master`，无远端，未推送）。上一轮报告完整保留在基线提交中。

---

## 0. 一页速览

| 维度 | 上一轮交接时 | 现在 | 口径 / 限制 |
|---|---|---|---|
| 类型检查 | 通过 | **通过**（`npx tsc --noEmit`，exit 0） | 最终代码树 |
| 测试 | 159/159 | **166/166，0 失败，0 跳过，0 todo** | 新增 7 项，全部针对本轮发现的缺陷 |
| 正式样张 | 旧代码的旧产物 | **已在当前代码与内容上重建**：2 份 PDF + 8 张 PNG，逐页目检 | `dist/` 不入库 |
| critic 报告 | 旧产物 | **两份均 pass / 100 / 0 error / 0 warning** | CLI 现在读取物理测量；`visualReview=not-run`、`publicationReady=false` |
| 质量语料 | 改动前快照 | **25/25、0 错误、15 警告、0 预期不符** | 25 份 PDF 与 AST 与上次逐字节相同 |
| 性能 | 改动前快照 | **Deck 139.33 / A4 159.00 / 热替换 144.67 ms**（均值） | 本机样本，不构成跨平台或 SLA 承诺 |
| manifest / comparison | 旧预览命名，两文件互相矛盾 | **10 个产物；comparison 为 `not-run`，`left` 与 manifest 一致** | 单平台，不得称为跨平台通过 |
| Git | 无 | **本地 6 个提交，基线为「原样接收」** | 提交身份为仓库级代理身份，见 2.2 |
| 真实 VLM | 未配置；且门禁会拒绝一切真实预览 | **门禁与 MCP 链路已用回环假端点验证可用** | 真实端点仍未配置、未实测 |
| 第二平台 / 人工审签 | 未做 | 未做 | 需要外部环境与人工 |
| 临时目录 | 累积 | **更严重**：`.editorial/tmp` 2217 个任务目录，`.editorial/` 共 36 MB | 仍无任何清理策略 |

**当前结论：上一轮报告遗漏的 6 处缺陷已修复并有回归证据；全部证据已在当前代码上重建并与提交绑定；本地 Git 基线建立。仍不能宣称「工程问题清零」「出版就绪」或「跨平台一致」。**

---

## 1. 本轮授权与边界

- 用户指示接手任务并持续推进，选择与问题自行解决。
- 离线工作：未安装依赖、未引入远程字体或图片、未调用真实 VLM、未执行第二平台构建、未推送或创建 Release。
- 未修改质量阈值、语料正文或断言来制造通过。
- 三个并行只读审查子代理因「Start Plan 余额不足」未能启动，本轮审查由主线逐文件完成，广度不及原计划的三路并行，见第 12 节。
- 提交身份为仓库级 `ZCode Agent <zcode-agent@localhost>`：本机没有配置 Git 身份，不代用户伪造姓名邮箱，也不改全局配置。

## 2. 提交清单与证据绑定

### 2.1 提交（分支 `takeover-2026-12-04`，已快进合并到 `master`）

| 提交 | 内容 |
|---|---|
| `999c809` | `chore:` 原样接收基线。接手审查前的完整工作树（261 个文件），含上一轮报告。 |
| `7ef7767` | `fix:` VLM 门禁接受引擎真实预览名；热替换清理旧预览；单页异步渲染排队。另加 `.gitattributes`。 |
| `5837c4c` | `fix:` 渲染拥有同一输出的全部预览；独立图片支持图注；critic CLI 读取物理测量。 |
| `228c129` | `docs/content:` 修订样张文案并重建全部证据；更新 benchmarks README 与技能文档。 |
| `cf5fc6b` 及其更正提交 | `docs:` 本交接报告（更正提交修正了第 3 节关于失败测试的表述）。 |

**证据口径：** 第 4 节的全部证据由 `5837c4c` 的代码加 `228c129` 的样张内容生成；`228c129` 的树即生成证据时的树（它相对 `5837c4c` 只增加样张文案、证据文件与文档）。基线提交中的证据文件是更早的旧快照，仅为可追溯而保留。

### 2.2 仓库设置

- `.gitattributes`：`* text=auto eol=lf`，字体/PDF/PNG 标记为 `binary`。全局 `core.autocrlf=true` 会在检出时把文本改写为 CRLF，破坏语料哈希与跨平台字节一致性。入库现状：215 个文本文件 LF/LF，29 个二进制，无文件被改写。
- `.gitignore` 沿用：`node_modules/`、`dist/`、`.editorial/`、`*.log`、`.DS_Store`。提交前扫描未发现密钥或 `.env` 文件。

## 3. 本轮发现并修复的缺陷

上一轮的 159 项测试在这些缺陷上全部通过。其中 3.1、3.2、3.4 在修复前实际观察到失败（端到端复现、失败测试、重建时的证据污染）；3.3、3.5、3.6 由代码审阅发现，并以修复后的回归测试固定，没有修复前的失败记录。

### 3.1 VLM 门禁拒绝一切真实渲染的预览（P1）

- **现象：** 把 `renderDocumentAsync` 的真实 `previewPaths` 交给 `runVlmCritic`，Deck 与 A4 均在请求远端之前抛出 `expected page-1.png at position 1`，`fetch` 调用次数为 0。
- **根因：** 上一轮两项各自正确的改动没有做集成验证——预览改名为 `<id>-<输出哈希>-page-<n>.png`，而 VLM 门禁按 `basename === "page-<n>.png"` 完全相等校验。原测试只用合成路径 `page-1.png`，因此全绿。
- **修复：** 按引擎契约校验：页号等于所在位置（拒绝缺页、重复、乱序、补零）、全部位置同一前缀（拒绝跨两次渲染的预览）、前缀属于当前文档（拒绝别的文档的预览）。比原来更严。
- **证据：** critic 测试用真实渲染的预览路径原样通过门禁；MCP 测试用 127.0.0.1 上的回环假端点走完整工具链：成功路径逐页提交（图片数等于页数、全部为真实 PNG）并回填 `complete`，失败路径报 `error` 且不计为复核。此前 VLM 环境变量配置链路从未被任何测试执行。

### 3.2 热替换在 `preview: false` 时残留被替换页的旧预览（P2）

- **现象：** `replaceDeckSlide(…, { preview: false })` 成功后，主输出目录里被替换那一页的旧 PNG 仍在，继续显示上一版内容；整篇渲染的 `preview:false` 则会清理。
- **修复：** 无新预览时删除该页旧图；未改动页的预览保留。有预览时只刷新被替换页，其余两页字节不变。

### 3.3 带输出队列的公开入口被单页直调绕过（P2）

- **现象：** `renderDocumentAsync` 在 `options.deckSlide !== undefined` 时直接进入渲染管线，不进输出队列；直接调用者对同一输出的并发单页渲染不受串行化保护。
- **修复：** 公开入口一律排队；`replaceDeckSlide` 的私有探针直接走 `renderPassAsync`（它已持有该输出的队列，不会重入）。仓库内 `deckSlide` 的唯一调用方就是 `replaceDeckSlide`，所以此前没有实际触发路径。
- **证据：** 整篇渲染与单页渲染并发写同一输出时，后请求者为已提交状态，磁盘上恰为单页 PDF。

### 3.4 换文档 ID 后旧预览永久残留，并污染证据（P2）

- **现象：** 文档 ID 默认是内容哈希，改一次文案就换一套预览名；旧的清理只认「当前文档 ID + 输出哈希」前缀。本轮修订样张后重建，manifest 收到 18 个产物而不是 10 个。
- **修复：** 同一输出目录下所有 `<id>-<输出哈希>-page-<n>.png` 都归这次渲染所有：成功渲染保留当前文档的 1..N 页，其余清除；`preview:false` 与失败时全部清除；其他输出的预览不受影响。
- **证据：** `render:all` 把 `dist/` 的 PNG 从 16 张收敛到 8 张；单测覆盖换 ID、同 ID 多页收缩、`preview:false`、邻接输出不受影响。
- **修正记录：** 第一版实现把正则捕获组（不含哈希的文档 ID）与「ID-哈希」整体比较，导致把刚生成的预览也删掉，17 个测试失败；已改为按文档 ID 比较。该中间失败不属于最终证据。

### 3.5 独立图片无法带图注（P2，解析缺口）

- **现象：** schema 与 Typst 渲染早已支持 `image.caption`，但 Markdown 解析器不读 `![替代文本](src "图注")` 的 title，普通 A4 图片因此无法带图题——上一轮列为「编辑待办」的架构图缺图注，实际是引擎缺口。
- **修复：** 独立图片段落读取 title 作为 `caption`，与边注图片的解析一致；Typst 自动编号为「图 N」。

### 3.6 critic CLI 不读取物理测量（P2，证据口径）

- **现象：** `packages/critic/src/cli.ts` 不传 `deckMeasurements`，Deck 报告只按结构评分、永远 0 警告；MCP 路径则带物理测量。同一份文档两条入口判定不同。
- **修复：** CLI 在 `<pdf>.measurements.json` 存在时读取它。
- **口径澄清：** `slide-whitespace-N` 警告指留白**低于下限**（页面太满）。引擎有意没有「留白过多」规则，所以 Deck 第 4 页留白 0.8198 不出警告是设计如此，不是漏报；critic 100 分不意味着没有稀疏页。

## 4. 验收证据（在 `228c129` 的树上生成）

| 项目 | 结果 |
|---|---|
| `npx tsc --noEmit` | exit 0 |
| `npm test` | **166 tests / 166 pass / 0 fail / 0 skipped / 0 todo** |
| `npm run render:all` | `dist/deck.pdf` 5 页 62,312 B；`dist/report.pdf` 3 页 110,179 B；8 张 PNG |
| critic（CLI） | Deck：pass / 100 / 0 error / 0 warning / 物理测量 complete；A4：pass / 100 / 0 / 0；两者 `visualReview=not-run`、`publicationReady=false` |
| `npm run quality` | **25/25 直出通过，0 错误，15 警告，0 预期不符**；PDF 与 AST 逐字节不变 |
| `npm run bench` | 见第 5 节 |
| pixel-check `--write` | manifest 10 个产物；comparison `not-run`（退出码 1，符合门禁设计） |
| CI 工作流 | 两个工作流的脚本名、参数与 Typst 0.15.1 锁定与仓库一致；**未在远端实际运行** |

**哈希连续性（客观的「无排版回归」证据）：** 修订样张文案之前，当前代码渲染出的 2 份 PDF 与 8 张 PNG 与 2026-12-03 旧 manifest 的 SHA-256 逐个完全相同（`deck.pdf` = `5c4e78d8…`，`report.pdf` = `820da856…`）。即上一轮的目录/队列/断词改动与本轮修复都没有改变排版输出。修订文案后，只有改动过的 3 页变了（Deck 第 2、5 页，A4 第 3 页），其余 5 页哈希不变。

## 5. 性能（本机样本）

`npm run bench`，1 次预热 / 3 次测量，20 页语料，热替换第 10 页，`preview: false`；Windows x64 / Node v24.16.0 / Typst 0.15.1；`performance-report.json.createdAt = 2026-12-04T16:16:41.641Z`。

| 项目 | 均值 | 区间 / P95 | 上一份快照 |
|---|---:|---|---:|
| Deck 20 页完整渲染 | 139.33 ms | 136–144 / 144 ms | 149.00 ms |
| A4 20 页完整渲染 | 159.00 ms | 156–164 / 164 ms | 169.67 ms |
| 单页热替换（第 10 页） | 144.67 ms | 143–146 / 146 ms | 153.00 ms |

- 与上一份快照相差 −5% 到 −7%，属于机器负载波动，不构成「代码变快」的结论。
- 本轮代码含每调用独立任务目录、额外 realpath、输出队列与预览归属清理，未见可测的性能代价——同样只是本机样本。
- Deck 编译均值 103.67 ms、测高 104.67 ms，两者之和大于总时长，两条命令确实重叠执行。
- 基准语料 PDF 字节数与上一份报告相同（Deck 119,303 B、A4 199,809 B）。

## 6. 视觉与内容状态

- 重建后的 8 张 PNG 已逐页目检：无重叠、裁切、空白页、可见字形缺失或页码异常；A4 页码为 `1/3…3/3`。
- 已修订 `examples/deck.md`：架构图节点由占位标签「Layer 1」改为「语义 AST」；「极端边注与跨平台重叠 0%」标注为「目标值，跨平台尚未实测」。
- 已修订 `examples/report.md`：分层架构图的替代文本由不符的「双轨架构示意」改为实际标题，并补上图注「图 2　Editorial Engine 分层架构：…」。
- 回归护栏保持：`report.md` 仍为 3 页，`deck.md` 仍为 5 页且 0 溢出。
- **仍待编辑决定：** Deck 第 4 页留白 0.8198（critic 不会为此告警）；Deck 第 3、5 页结构同构，可考虑图解/双栏/时间轴；A4 第 2 页末的「视觉资产契约」说明与第 3 页顶部的架构图仍隔页（现在图有图注，可独立成立）。

## 7. 风险登记表

| # | 风险 / 未完成项 | 影响 | 当前状态与建议 |
|---|---|---|---|
| R1 | 真实 VLM 未配置、未实测 | 不能出版放行 | 门禁与 MCP 链路已用回环假端点验证；提供 OpenAI 兼容端点与模型后经 MCP 全页复核，仍需人工审签 |
| R2 | 仅 Windows 单平台 | 无跨平台一致性结论 | 在 macOS/Linux 用相同字体、锁文件、Typst 生成 manifest 再比较；`.gitattributes` 已保证换行符不干扰 |
| R3 | 多文件提交仍非完整事务 | 编译/预览失败可能留下部分新 PDF/AST | 后续改为任务目录暂存 + 成功后原子替换 |
| R4 | TOCTOU 只能降低不能根除 | 校验后到读写前路径可能被替换 | 对不可信本地攻击者不视为强安全沙箱 |
| R5 | 队列仅进程内 | 多进程/多服务实例仍可互写 | 部署上单写者，或增加跨进程锁 |
| R6 | 同步与异步 API 混合并发不保证 | 同输出可能互写 | 产品路径统一异步 |
| R7 | **临时目录累积（本轮恶化）** | 每次渲染、每轮拆页各建一个任务目录且从不清理；现 `.editorial/tmp` 2217 个目录，`.editorial/` 共 36 MB | 建议列为首要工程项：按保留期清理，且不破坏已返回结果中的 `typstPath` 可审计性 |
| R8 | `REAL_ROOT_CACHE` 不感知 root 搬家 | 进程内热迁移使用旧 realpath | 不宣称支持热迁移 |
| R9 | 续页标题仍压平行内样式 | 原标题富文本样式在续页丢失 | 后续保留 runs |
| R10 | PNG 解码器仍有已知放宽 | 畸形输入不严格 | 仅在需要完整 PNG 合规验证时加强 |
| R11 | `publicationReady` 来源证明有限 | 可信配置/内部 API 仍是信任边界 | 记录模型响应、产物哈希、配置身份与审签人 |
| R12 | 旧证据未与代码绑定 | — | **本轮已解决**：证据重建并绑定 `228c129` |
| R13 | 改名前的旧预览 `<id>-page-N.png` 不带输出哈希，无法归属到任何输出 | 永不被清理 | 一次性手工清理（本轮已从 `dist/` 清掉 8 张）；引擎不做猜测性删除 |
| R14 | VLM `maxPages` 默认 12 | 超过 12 页的文档永远是 `partial`、永不可 ready | 长文档需设置 `EDITORIAL_VLM_MAX_PAGES`，或改为分段评审 |
| R15 | critic 没有「留白过多」规则 | critic 100 分不代表没有稀疏页 | 有意的设计（避免误伤稀疏语料）；需要时按版式分别加阈值 |
| R16 | `countPdfPages` 用正则匹配 PDF 对象 | 依赖 Typst 0.15.1 的 PDF 对象布局 | 升级 Typst 前先验证页数统计 |
| R17 | 文档 ID 的边角情形未验证 | `CON`/`NUL` 等设备名、`a` 与 `a.reflow` 在文档库中文件名冲突 | 低优先；表现为失败或冲突而非越界，需要时在 Schema 加保留名拒绝并隔离 reflow 映射命名 |

## 8. 运维与排错

### 8.1 常用命令（项目根执行）

```bash
npm run typecheck
npm test
npm run render:all
npm run critic -- --ast dist/deck.pdf.ast.json --pdf dist/deck.pdf --asset-root examples --output dist/deck.critic.json
npm run quality
npm run bench
npm run pixel-check -- --write dist --root dist --platform windows-latest --output benchmarks/platforms/windows-latest/manifest.json
npm run pixel-check -- benchmarks/platforms/windows-latest/manifest.json --root dist --output benchmarks/platforms/windows-latest/comparison.json
```

- 写仓库文本一律用编辑/写文件工具或 `git commit -F <UTF-8 文件>`，不要用 PowerShell 重定向。
- Shell 输出里不要用 `cut -c` 截断含中文的行：会把多字节字符截断，使整段输出被按错误编码显示（提交内容本身不受影响）。
- `bench` 对 CPU 敏感，单独运行。

### 8.2 预览命名与归属（本轮变更）

- 预览名：`<文档 ID>-<输出哈希>-page-<n>.png`，输出哈希为输出 PDF 真实路径 SHA-256 的前 12 位。
- 同一输出下所有带该哈希的预览都归这次渲染所有：成功渲染保留当前文档的 1..N 页；`preview:false` 与失败时全部清除。
- 热替换：有预览时只刷新被替换页；`preview:false` 时删除该页旧图。
- VLM 只接受「页号等于位置、同一前缀、前缀属于当前文档」的完整预览集。

### 8.3 常见症状

| 症状 | 原因 / 处理 |
|---|---|
| `VLM previews must be complete, unique, ordered PNGs; expected ...-page-N.png` | 预览集不完整或混入了别的渲染的预览；不要交给 VLM，重新完整渲染 |
| `VLM previews must be the pages of document <id> from one render` | 传入的是别的文档的预览 |
| 改了 Markdown 后预览文件名变了 | 文档 ID 是内容哈希，属预期；旧图会被自动清理 |
| critic CLI 报告里 Deck `physicalMeasurement` 不是 `complete` | 输出目录缺少 `<pdf>.measurements.json`；先做一次完整渲染 |
| `Preview is missing for PDF page N` | 预览数量不完整；检查 Typst PNG 输出 |
| 像素比较 JSON 为 failed/not-run 且退出码 1 | 正确的门禁行为，不要改成 0 |

## 9. 变更文件清单（相对基线 `999c809`）

| 文件 | 变化 |
|---|---|
| `packages/critic/src/vlm.ts` | 预览命名门禁按引擎契约校验 |
| `packages/critic/src/cli.ts` | 读取测量 sidecar |
| `packages/layout-engine/src/render.ts` | 热替换旧预览清理；公开入口一律排队；预览归属统一规则 |
| `packages/layout-engine/src/markdown.ts` | 独立图片 title → caption |
| `packages/critic/test/critic.test.ts` | 真实渲染过 VLM 门禁；CLI 读取 sidecar；命名拒绝用例 |
| `packages/mcp-server/test/server.test.ts` | 回环假 VLM 端点的端到端用例 |
| `packages/layout-engine/test/hot-patch.test.ts` | 热替换预览真实性 |
| `packages/layout-engine/test/render-async.test.ts` | 单页异步渲染共用队列 |
| `packages/layout-engine/test/render.test.ts` | 预览归属 |
| `packages/layout-engine/test/markdown.test.ts` | 独立图片图注 |
| `examples/deck.md`、`examples/report.md` | 文案修订与图注 |
| `benchmarks/`（JSON、`quality-corpus/output/`、三个 README） | 重建的证据与口径更新 |
| `skills/editorial-engine/`（SKILL.md、references/mcp-and-verification.md） | 更正临时目录路径与预览命名 |
| `.gitattributes` | 新增，固定 LF |
| `HANDOFF.md` | 本报告 |

## 10. 建议移交顺序

**立即可做（不需外部服务）**

1. 临时目录保留/清理策略（R7）——唯一在持续恶化的问题。
2. 多文件事务化提交与失败恢复（R3）。
3. 编辑决定：Deck 第 4 页信息密度、第 3/5 页同构、A4 图文是否同页。
4. 视需要处理 R14（长文档 VLM 评审分段）与 R17（ID 保留名）。

**外部条件**

- 提供真实 VLM 端点/模型/必要凭据后，经 MCP `enable_vlm` 跑全页复核并记录模型响应。
- 提供第二平台环境后生成真实产物并执行像素比较。
- 如需远端 CI 与跨平台聚合，单独授权后再推送并改工作流。
- 最终出版/发布仍需人工编辑和印前审签。

## 11. 最终结论

本轮把上一轮遗漏的 6 处缺陷落实为代码与回归测试（166/166，0 跳过），全部证据在当前代码上重建并绑定提交，本地 Git 基线建立，默认分支即最终状态。仍未完成且不可省略的边界：

1. **真实 VLM、第二平台和人工出版审签均未完成**；真实 VLM 此前在当前代码上必然失败，现已可用但尚未对真实端点验证。
2. **多文件事务、跨进程互斥、临时目录清理没有解决**，其中临时目录在持续增长。
3. **审查广度有限**：原计划的三路并行只读审查因额度不足未能启动，`benchmark.ts`、`acceptance.ts`、`pixel-check.ts`、`png.ts`、`typst.ts`、`charts` 只经使用与测试间接验证，未逐行审查。

建议的状态标签：**工程加固完成一轮、证据已绑定本地基线；非出版就绪，非发布版本。**

## 12. 审查覆盖说明

- **已逐行阅读：** `render.ts`、`paths.ts`、`cli.ts`（layout-engine）、`deck-reflow.ts`、`vlm.ts`、`store.ts`、`server.ts`（MCP）、`critic` 的 `cli.ts`、相关测试。
- **经使用与测试间接验证：** `benchmark.ts`、`acceptance.ts`、`pixel-check.ts`、`png.ts`、`measure.ts`、`typst.ts`、`markdown.ts`（除图片段落外的部分）、`charts`、`patch.ts`、CI 工作流（仅核对脚本名与版本锁定）。
- **未清理的历史遗留：** `.editorial/` 下 `backup/`、`backup2/`、`agent-output/`、`quality-boundary/`、`quality-corpus/`、`tmp.boundary-backup-32564-…`（364 个文件，旧版边界测试搬动共享目录所留，现测试已不搬动）均为此前会话的临时产物，本轮未删除，可人工确认后清理。
