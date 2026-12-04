# Editorial Engine 工作交接报告（接手审查与加固轮）

**报告日期：** 2026-12-04（Asia/Shanghai）  
**项目根目录：** `C:\Users\39282\Documents\Qoder\2026-12-02\e8303f9a\editorial-engine`  
**报告性质：** 接手 → 独立审查 → 缺陷修复 → 回归验证 → 本报告  
**状态口径：** 本文件描述当前工作树，不代表已发布、已跨平台验收或已出版放行。  
**版本控制：** 截至本报告写入时仍无 `.git`；尚未初始化、提交、推送或创建 Release。  

---

## 0. 一页速览

| 维度 | 审查接手时 | 当前已验证状态 | 口径/限制 |
|---|---|---|---|
| 类型检查 | 通过 | **通过** | 最终执行 `npx tsc --noEmit`，exit 0 |
| 测试 | 146/146 | **159/159，0 失败，0 跳过** | 最终全量 `npm test`；新增 13 项 |
| 质量语料 | 25/25、15 warning | **25/25、0 error、15 warning、0 预期不符** | 有效报告在 `benchmarks/quality-corpus/output/quality-report.json` |
| 路径边界 | 仅覆盖 output/asset_root 等部分路径 | **文档 ID、派生源文件、固定内部目录和文档库均加入校验** | 不代表消除所有 TOCTOU/跨进程攻击 |
| VLM 页数门禁 | 预览数组长度可冒充全页覆盖 | **绑定独立 PDF 实际页数并检查连续命名** | 真实 VLM 端点仍未配置/实测 |
| 同 ID 并发 | 共用 Typst/SVG/预览，易串产物 | **每调用私有源/资源目录、同输出队列、按输出隔离预览、MCP 按文档串行事务** | 仅当前进程；跨进程和同步/异步混合并发不保证 |
| 混合页拆页 | 不可拆页会阻断其他页继续收敛 | **不可拆页单独 unresolved，其他页可继续多轮拆分** | 已有多轮强单元及全量回归 |
| 预览生命周期 | 旧 PNG 可残留、缺页可能被静默忽略 | **清理旧图、严格收集完整页序、失败清理本次预览** | 尚非完整事务化产物提交，见风险 R3 |
| 像素 CLI | 比较失败可能退出 0 | **failed/incomplete/not-run 均退出 1** | 正常 `--write` 和 passed 为 0 |
| 长标题 | 长 ICU segment 可整体粘连 | **不可断单元限制到最多 3 字，支持超长专名降级** | 不是通用中文断词器 |
| 正式产物/像素清单 | 3 页 A4 + 5 页 Deck，10 产物匹配旧 manifest | **仍为旧证据，未在本轮新代码上重建** | 预览命名已变，旧 manifest/样张不得称为当前产物 |
| 性能证据 | 多组历史值，覆盖式写入 | 最近复跑：Deck 149 ms、A4 169.67 ms、热替换 153 ms（P95 162） | **该 JSON 是本轮改动前快照，不是当前实现的新基准** |
| 出版就绪 | 否 | **否** | 真实 VLM 未运行，当前新产物也未重建/审签 |
| Git 基线 | 无 | **无** | 用户已授权本地初始化/提交，但本轮报告写入时尚未执行 |

**当前结论：主路径和已列安全/并发问题有回归证据，工程状态比上一轮交接更可靠；但不能宣称“全部工程问题清零”“出版就绪”或“跨平台一致”。**

---

## 1. 本轮授权、目标与边界

### 1.1 接手任务

先审查上一轮 `HANDOFF.md` 的 11 项修复和验收证据，再按优先级修复新发现问题，最后形成完整交接。

用户明确同意按建议顺序推进，包括：

1. 安全与发布门禁；
2. reflow、预览、并发和 CI；
3. 本地 Git 基线；
4. 明确的内容口径修订；
5. 真实 VLM 与第二平台外部验收。

### 1.2 遵守的边界

- 离线工作；未安装新依赖、未引入远程字体/图片。
- 未配置或调用真实 VLM；未执行第二平台构建。
- 未执行远端 Git、Release、部署或远端 CI。
- 不修改质量阈值、语料正文或断言来制造通过。
- 像素失败和单平台 `not-run` 不得被解释成跨平台通过。
- 真实出版放行仍需编辑/印前审签；内部 `publicationReady` 不是外部发布授权。

### 1.3 实际项目定位

会话工作目录是包含多个项目的 `Desktop\deepseekharness`，目标文件不在其中。最终通过用户文档目录定位到上述 `editorial-engine`，不是根目录下的 `mountain-window-study-room-round2-handoff.md`。

---

## 2. 环境与复现前提

| 项目 | 当前证据环境 |
|---|---|
| OS | Windows x64（原报告：Windows 10.0.26300） |
| Node.js / npm | v24.16.0 / 11.13.0 |
| Typst | 0.15.1 (9dfd3a08) |
| TypeScript | 5.9.3，`strict`、`target ES2023`、`noEmit` |
| 依赖 | zod 4.6.7、markdown-it 15.0.3、MCP SDK 1.32.2、pdf-lib |
| 字体 | 项目内 `fonts/`，Typst `--ignore-system-fonts` |
| 包 | `vendor/typst`，package path/cache path 同指本地目录 |
| 确定性 | `--creation-timestamp 0`；不承诺跨 Typst 版本字节一致 |

所有命令从项目根执行。写仓库文本应使用编辑/写文件工具，**不要用 PowerShell `Set-Content` 或 `>` 重定向**，此前已发生过中文编码损坏。

---

## 3. 架构与当前数据流

### 3.1 主链路

1. `parseMarkdown` + `zod` 解析语义 AST。
2. 文档 ID 通过统一白名单，避免 ID 被用作路径穿越。
3. 每次渲染调用生成独立 `taskId`，写入：
   - `.editorial/tmp/<taskId>/<id>.typ`
   - `.editorial/tmp/<taskId>/<id>.measure.typ`
   - `.editorial/assets/<taskId>/...svg`
4. 所有资源使用 Typst 工作区根相对路径 `/...`，避免任务目录深度或导入原语改变相对路径语义。
5. Deck 通过 `eval/query(<editorial-slide-measure>)` 获取物理测量；溢出才拆页。
6. `DeckReflowResult.canContinue` 区分“本轮产生新候选”和“存在不可拆页”。
7. 同步入口串行执行测高/编译；异步入口通过 `Promise.allSettled` 并发，等待兄弟进程结束后才抛错。
8. 最终 `renderedDocument`、写盘 AST、测量、PDF 和 critic 使用同一最终文档。
9. 同输出的异步完整渲染/热替换进入进程内输出队列；MCP 对同 `doc_id` 的完整加载→渲染→保存事务再按文档排队。
10. 预览按“文档 ID + 输出路径哈希”命名，避免同 ID 不同输出相互覆盖。
11. VLM 由 MCP `enable_vlm` 显式开启，需 `EDITORIAL_VLM_*`；预览数量/顺序与实际 PDF 页数校验后才请求远端。

### 3.2 三段式执行层

`render.ts` 保持 prepare → execute → assemble：

- **prepare**：Schema/边界、生成 Typst、写源与 AST、准备 measure/compile/preview 命令。
- **execute**：同步或并行 Typst 执行器；异步执行器支持 EPERM/EACCES 管道失败时写临时日志文件再读取。
- **assemble**：归一化测量、验证页序和布局、写测量 sidecar、收集完整预览、返回结果。

### 3.3 关键兼容性变化

- `VlmConfig` 新增必需字段 `expectedPageCount: number`，必须由 PDF 实际页数提供。
- `DeckReflowResult` 新增 `canContinue: boolean`；`changed` 保留旧语义。
- `RenderOptions` 新增测试专用 `typstSpawn?: typeof spawn`，生产不设置。
- 预览名称从 `<id>-page-N.png` 改为 `<id>-<outputHash>-page-N.png`。
- `typstPath`/`measurementTypstPath` 位于每调用任务目录；外层 reflow 返回真正收敛轮次的路径，不再返回外层未使用目录。
- `replaceDeckSlide` 成功后的 `measurementPath` 返回最终 PDF 的 `.measurements.json`，不是临时单页路径。
- `runQualityCorpus` 仍为 async；下游必须 `await`。

---

## 4. 工作过程与方法

### 4.1 审查阶段

采用五路并行独立审查：

1. 核心渲染/拆页；
2. 路径、安全和像素；
3. 测试/报告/产物证据；
4. 8 张正式 PNG 视觉；
5. VLM 与发布门禁。

主线复跑类型检查、146 项测试、25 例质量和 benchmark，并直接读取样张。审查确认了原报告的谨慎边界，也发现原报告遗漏的工程问题。

### 4.2 修复阶段

- 子智能体按文件所有权负责 VLM、reflow、像素 CLI、长标题。
- 主线负责路径、文档库、预览、并发、MCP 与集成。
- 修复后再次独立复核，发现同 ID 不同输出、MCP 文档库和热替换临时 PDF 的剩余共享状态，继续补齐。
- 中间出现过队列重入死锁、任务目录导致 Typst 路径错误、预览 ID 声明顺序错误、EPERM mock 无效等，均通过失败测试发现并修正；这些中间失败不属于最终通过证据。

### 4.3 审查纠错记录

- 初审曾怀疑“热替换整篇回落后的 `measurementPath` 错”，后续确认回落展开完整新结果，该指控已撤回。
- 后续独立复核发现的是**热替换成功路径**仍返回临时单页测量路径，当前已单独修复并断言最终文件存在。
- EPERM 测试最初尝试修改 Node 内置模块命名导出，实际未注入；最终改为执行器测试传输注入，真实执行 pipe→file 回落，不冒充真实沙箱端到端测试。

---

## 5. 本轮修复项

### 5.1 文档 ID 路径穿越

**原问题：** `doc_id` 仅要求字符串；语义 Schema 仅要求非空。`../`、绝对路径可进入 Typst/预览文件名，即使 `output` 合法也可能越界写源文件。

**修复：**

- `editorialDocumentIdSchema` 与 MCP 入参均使用 `[A-Za-z0-9][A-Za-z0-9._-]*`。
- Schema 层保证结构化 API 也拒绝，不只依赖 MCP。
- `preparePass` 的 Typst/measurement/AST 等派生写路径再次执行 realpath 边界检查。

**证据：** `path-boundary.test.ts` 和 MCP 测试覆盖 `../`、嵌套路径、Windows 绝对式 ID；外部目标没有生成。

### 5.2 固定内部目录与文档库 Junction 越界

**原问题：** `.editorial/tmp`、`.editorial/assets`、`.editorial/documents` 可在预置 Junction 后把写入导向工作区外。

**修复：**

- 固定目录创建前后检查 realpath。
- `DocumentStore` 记录真实工作区，路径和写入前均校验。
- MCP 启动时也检查文档库固定目录。

**证据：** 测试在隔离最小工作区中给 tmp/assets 安装外向 Junction，确认在 Typst 启动前拒绝且外部目录为空。测试不再搬动共享 tmp 目录，避免 EPERM 和清理风险。

### 5.3 VLM 全页覆盖可与 PDF 页数脱钩

**原问题：** `totalPages=previewPaths.length`，缺页时可能把 1 张预览当成 1/1 完整文档。

**修复：**

- `VlmConfig.expectedPageCount` 必需，由 MCP 的 `rendered.pageCount` 提供。
- 请求远端前检查预览数量等于 PDF 页数。
- 文件名按实际路径依次匹配 `page-1.png ... page-N.png`，拒绝缺页、重复、乱序、错误命名。
- `applyVlmReview` 再校验正整数完整覆盖，并在 critic 有 PDF 页数时要求一致。

**证据：** 无效预览集合在远端 `fetch` 前被拒绝，调用次数为 0；伪造 1/1 不得 ready。

### 5.4 不可拆页阻断其他页继续收敛

**原问题：** 任意 `unresolved` 导致全局停止，其他可拆长段落没有后续测高/拆分页。

**修复：** `canContinue` 表示本轮确有新候选；`advanceReflow` 只在本轮没有新候选时停止。不可拆页仍记录 `unresolved`，其他页面继续迭代。

**证据：** 图片不可拆页＋长段落的强单元：后者连续三轮拆分，最终 5 页，续页编号唯一连续、正文无损，最终只保留不可拆页 unresolved。

### 5.5 预览残留、缺页与失败一致性

**修复：**

- `preview:false` 清理当前文档/输出对应的旧 PNG。
- 页数缩减后清理超出最终页数的预览。
- `collectPreviewPaths` 不再静默跳过缺失页，缺页直接报错。
- 预览或组装失败时清理本次预览，避免旧 PNG 冒充新证据。
- 同 ID 不同输出通过输出哈希隔离，不互相删图/覆盖。

**限制：** 这不是完整多文件事务；见 R3。

### 5.6 像素 CLI 失败退出码

**修复：** 仅实际 CLI 入口检查报告状态；`failed`、`incomplete`、`not-run` 均设置 `process.exitCode=1`。`runCli()` 编程调用仍返回报告，不抛错改变 API。

**证据：** 子进程实测 passed=0、--write=0、failed=1、incomplete=1、not-run=1。

### 5.7 同 ID 并发与共享临时文件

**修复：**

- 每调用独立 tmp/assets 任务目录；嵌套 reflow 不共享其他调用目录。
- 同输出异步任务按 realpath 输出键排队。
- 热替换持有主输出队列，内部整篇回落直接走内部函数，避免重入死锁。
- 热替换单页 PDF 位于独立任务目录。
- MCP 对同 `doc_id` 完整事务排队，包含 store load/render/save/reflow map。
- 不同输出可并行，源、SVG、预览独立。

**证据：** 同输出双请求最终 AST 为后提交版本，两个结果的源文件各自保留；同 ID 不同输出的 SVG 和 PNG 均不串内容。

**边界：** 仅当前 Node 进程；跨进程没有锁。同步 API 与异步 API 混合并发不承诺安全。

### 5.8 长标题不可断单元无实际限制

**修复：** 在 ICU 原始 word-like segment 超过 3 字时先细分，优先双字词组，奇数长度末组可三字；再运行既有后缀合并。

**证据：** 13 项标题定向测试通过；新增 20 字长专名封面两行渲染回归，原主样例仍保持目标断行，A4 3 页/Deck 5 页不退化。

### 5.9 测量页序/布局与热替换测量路径

- 整篇 Deck 要求测量数量匹配、页号连续 `1..N`，并核对规划布局。
- 单页热替换允许且只接受原始 `deckSlide` 页号，不误套整篇 `1..N` 规则。
- 热替换成功后的 `measurementPath` 指向最终 PDF sidecar，测试断言文件存在且包含整篇页数。

### 5.10 EPERM/EACCES 异步回落测试

- 通过测试专用 `typstSpawn` 注入真实启动函数。
- 首次 pipe 启动抛 EPERM，随后走文件重定向。
- 测高返回 `[]`，编译返回非零并输出 `fallback-output`。
- 测试确认两种启动方式均发生，最终错误保留文件中的子进程输出。

**口径：** 分支级集成测试，不是真实受限沙箱端到端证明。

---

## 6. 验收证据

### 6.1 最终全量命令

| 命令 | 最终结果 |
|---|---|
| `npx tsc --noEmit` | exit 0，无输出 |
| `npm test` | **159 tests / 159 pass / 0 fail / 0 skipped / 0 todo**，约 11.7 s（机器负载相关） |
| `npm run quality` | 最近证据：25/25 direct pass、0 error、15 warning、0 mismatch；该报告文件时间为本轮主要修改前，需重建以绑定当前代码 |
| `npm run bench` | 最近证据是本轮主要修改前，不得称为当前性能验收 |
| `npm run render:all` | **本轮新代码尚未执行，正式样张和 manifest 待重建** |

159 个测试名与 `grep '^test\('` 的 159 个匹配一致。测试来自 Node 真实 Typst 渲染、纯函数、MCP 子进程和像素 CLI 子进程。

### 6.2 主要新增/加强回归

- 恶意文档 ID、固定内部目录 Junction。
- VLM 缺页/乱序/重复/伪完整报告。
- 混合不可拆＋可拆页面多轮 reflow。
- 同输出异步队列、同 ID 不同输出源/SVG/PNG 隔离。
- 预览 true→false 清理、页数缩减清理、缺页拒绝。
- 热替换最终测量路径和文件内容。
- 像素 CLI 真实退出码。
- EPERM pipe→file 真实回落。
- 长原始 segment 与长专名渲染。

### 6.3 尚未执行的最终产物动作

1. 用当前代码运行 `npm run render:all`。
2. 重新生成两份 critic 报告。
3. 重建 `benchmarks/platforms/windows-latest/manifest.json` 与 `comparison.json` 当前快照。
4. 重新运行 `npm run quality`、`npm run bench`，保留带提交号/时间的不可变证据。
5. 逐页查看新 8 张 PNG。
6. 初始化本地 Git 并提交。

因此，旧的 `dist`、manifest、comparison 和性能数字不能作为“当前代码已视觉验收”的证据。

---

## 7. 性能与证据版本

### 7.1 最近性能快照（本轮主要修改前）

| 项目 | 均值 | 范围 / P95 | 口径 |
|---|---:|---|---|
| Deck 20 页完整渲染 | 149.00 ms | 146–154 / 154 ms | 1 预热 / 3 测量，preview:false |
| A4 20 页完整渲染 | 169.67 ms | 163–176 / 176 ms | 同上 |
| 单页热替换 | 153.00 ms | 140–162 / 162 ms | 第 10 页，含重组 |

对应 `benchmarks/performance-report.json.createdAt = 2026-12-03T11:47:49.958Z`。

### 7.2 必须保留的解释

- 这组数据支持当时实现的本机 `<200 ms` 结果，**不能替代当前代码的新基准**。
- 本轮新增每任务目录、额外 realpath、预览隔离和队列，可能影响性能；尚未测量其当前代价。
- 并行时 compile+measurement 之和可大于墙钟，是并发而非错误。
- 任何 `<200 ms` 都是本机样本，不是跨平台或 SLA 承诺。

### 7.3 证据管理问题

- `bench` 覆盖唯一 `performance-report.json`，历史值容易丢失。
- 旧 `comparison.json.left` 仅含 5 个旧产物，与当前旧 dist 也不一致。
- 预览命名已改变，旧 manifest 的文件名/哈希不再适用。
- 建议今后按 `<commit>/<timestamp>/` 保存不可变基准与 manifest，根报告只保存最新指针。

---

## 8. 视觉与内容状态

### 8.1 审查时已验证的旧样张

独立逐页查看 3 张 A4 和 5 张 Deck，并对比保留的修复前样张：

- 标题断行、A4 页码唯一、Deck 垂直居中改善成立。
- 当时 PNG 未见明显重叠、边缘裁切、空白页、可见字形缺失或页码异常。
- 未证明印刷出血、字体嵌入、跨平台一致性或出版质量。

这些结论只适用于当时样张；本轮新代码尚未重建正式样张。

### 8.2 仍待编辑/内容处理

1. Deck 第 4 页留白约 82%，居中未解决信息密度；不建议机械拉伸。
2. Deck 第 3/5 页结构同构，可考虑一版图解/双栏/时间轴。
3. Deck 第 2 页 `Layer 1` 仍是占位式标签。
4. Deck 第 5 页“极端边注与跨平台重叠 0%”没有实测依据，应改为明确目标。
5. A4 第 2 页说明与第 3 页架构图分离，图缺少明确图题/图注。
6. 暂不增加全局“留白过多”阈值，以免 5 例有意稀疏语料产生误报。

**本轮尚未修订上述 examples 内容，也未因此改语料或阈值。**

---

## 9. 风险登记表

| # | 风险/未完成项 | 影响 | 当前状态与建议 |
|---|---|---|---|
| R1 | 真实 VLM 未配置/未实测 | 不能出版放行 | 提供 OpenAI 兼容端点、模型、必要 key，经 MCP 全页复核；仍需人工审签 |
| R2 | 仅 Windows 单平台 | 无跨平台一致性结论 | 在 macOS/Linux 用相同字体/锁文件/Typst 生成 manifest 再比较 |
| R3 | 多文件提交仍非完整事务 | 编译/预览失败可能留下部分新 PDF/AST，旧文件清理也可能造成空窗 | 后续改为任务目录暂存＋成功后原子替换/提交清单；失败恢复需专门测试 |
| R4 | TOCTOU 只能降低不能根除 | 校验后、OS 实际读写前路径可能被替换 | 对不可信本地攻击者不视为强安全沙箱；必要时使用安全目录句柄/独立低权限进程 |
| R5 | 队列仅进程内 | 多进程/多服务实例仍可互写 | 部署上单写者，或增加跨进程锁/队列；当前没有跨进程测试 |
| R6 | 同步与异步 API 混合并发不保证 | 同输出可能互写 | 产品路径统一异步；如同步 API 对外使用，应限制为独占任务 |
| R7 | 临时目录累积 | 每调用/轮次会留下 Typst/SVG，占用磁盘 | 增加保留策略/安全清理；清理不能破坏已返回的可审计源文件 |
| R8 | `REAL_ROOT_CACHE` 不感知 root 搬家 | 进程内工作区热迁移可能使用旧 realpath | 不宣称支持热迁移；如需支持，显式失效缓存 |
| R9 | 续页标题仍压平行内样式 | 原标题富文本样式在续页丢失 | 后续保留 runs，另做兼容性测试 |
| R10 | PNG 规范仍有已知放宽 | 重复 tRNS、低字节等畸形输入不严格 | 仅在需要完整 PNG 合规验证时加强，不影响合法主流程 |
| R11 | `publicationReady` 来源证明有限 | 可信配置/内部 API 仍是信任边界 | 记录模型响应、产物哈希、配置身份与审签人，不能仅靠布尔值 |
| R12 | 旧产物/性能证据未与当前代码绑定 | 容易把历史绿灯误报为当前验收 | 按第 6.3 节重建并绑定 Git commit |

---

## 10. 运维与排错

### 10.1 常用命令

```bash
npm run typecheck
npm test
npm run quality
npm run bench
npm run render:all
npm run mcp
```

单份渲染/critic/清单：

```bash
npm run render -- --input examples/deck.md --output dist/deck.pdf --mode deck --theme swiss --asset-root examples --no-preview
npm run critic -- --ast dist/deck.pdf.ast.json --pdf dist/deck.pdf --asset-root examples --output dist/deck.critic.json
npm run pixel-check -- --write dist --root dist --platform windows-latest --output benchmarks/platforms/windows-latest/manifest.json
```

注意：最后一条 `--write` 是当前目录快照，不是旧清单校验；不带 `--write` 的读取/比较会检查陈旧哈希。比较状态非 passed 时 CLI 现在返回非零。

### 10.2 常见症状

| 症状 | 原因/处理 |
|---|---|
| `Document id ...` / Zod ID 错误 | ID 含路径分隔符、绝对路径或非法字符；使用字母数字开头的稳定 ID |
| `temporary directory ... must stay inside` | 固定目录被 Junction/符号链接改向；先检查真实路径，不要绕过检查 |
| `Preview is missing for PDF page N` | 预览数量不完整；不要交给 VLM，检查 Typst PNG 输出与清理逻辑 |
| VLM `received X previews but PDF has Y pages` | 预览与 PDF 不匹配，远端请求已被阻止；重新渲染完整预览 |
| 热替换 `source-mismatch` | 输入 AST 与现有 PDF 来源不同；安全回落为整篇渲染 |
| `slide-count-changed/layout-drift/target-overflow` | 热替换守卫触发，整篇重渲染或编辑内容 |
| 像素比较 JSON failed 且 exit 1 | 这是正确门禁行为，不要改成 0；检查缺失/变化/像素差异 |
| 高级原语图片 `escape project root` | 资源应使用 `/工作区相对路径`，不要恢复依赖 tmp 层级的 `../` |
| MCP 同 ID 请求排队 | 当前为有意的事务串行，防止 store/最终文档互相覆盖 |

### 10.3 修改前必读

- 修改 `render.ts` 队列时必须识别重入：热替换内部回落不能再次等待同一输出锁。
- 修改 reflow 后必须保留 `canContinue` 语义，不要让不可拆页重新阻断其他页。
- 修改 tmp 目录结构后同时验证普通图片和高级原语，Typst 字符串路径可能相对导入文件。
- 修改预览命名时同步测试、manifest、视觉路径和 VLM 文件名校验。
- `typstSpawn` 只用于测试；生产 CLI/MCP 不应暴露任意进程执行参数。
- 不把测试通过数、critic 100 或 VLM 分数扩大为“出版无问题”。

---

## 11. 变更文件清单

| 文件 | 本轮主要变化 |
|---|---|
| `packages/semantic-schema/src/schema.ts` | 文档 ID 白名单 Schema |
| `packages/layout-engine/src/paths.ts` | 写前 realpath 复核辅助 |
| `packages/layout-engine/src/render.ts` | 每调用任务目录、输出/文档队列、预览隔离与清理、测量校验、热替换路径、EPERM 测试注入 |
| `packages/layout-engine/src/index.ts` | 导出边界辅助和文档队列 |
| `packages/layout-engine/src/deck-reflow.ts` | `canContinue`，不可拆页与可继续拆页解耦 |
| `packages/layout-engine/src/typst.ts` | 长 ICU segment 细分与不可断单元上限 |
| `packages/layout-engine/src/pixel-check.ts` | 实际 CLI 非 passed 状态退出 1 |
| `packages/critic/src/vlm.ts` | PDF 页数绑定、预览顺序校验、完整覆盖复核 |
| `packages/hot-patch/src/store.ts` | 文档库 realpath 边界 |
| `packages/mcp-server/src/server.ts` | ID/固定目录校验、VLM 页数、按文档事务队列 |
| `packages/layout-engine/test/path-boundary.test.ts` | 恶意 ID、固定目录隔离 Junction 测试 |
| `packages/layout-engine/test/render.test.ts` | 预览新命名、清理与生命周期 |
| `packages/layout-engine/test/render-async.test.ts` | 同输出/不同输出并发、EPERM、诊断归一化 |
| `packages/layout-engine/test/hot-patch.test.ts` | 最终测量路径与 sidecar 存在性 |
| `packages/layout-engine/test/reflow.test.ts` | 不可拆＋可拆混合多轮收敛 |
| `packages/layout-engine/test/title-wordwrap.test.ts` | 长 segment、长专名与主样例回归 |
| `packages/layout-engine/test/pixel-check.test.ts` | CLI 实际退出码 |
| `packages/layout-engine/test/fixtures/eperm-child.ts` | 独立 EPERM 回落子进程夹具 |
| `packages/critic/test/critic.test.ts` | VLM 全页/伪覆盖/非法输入 |
| `packages/mcp-server/test/server.test.ts` | 恶意 MCP ID 与既有路径边界 |
| `HANDOFF.md` | 当前完整交接，替换上一轮报告 |

---

## 12. 建议移交顺序

### 立即可做（不需外部服务）

1. 审查当前工作树并初始化本地 Git，先提交一个明确基线。
2. 运行 `render:all`、critic、quality、bench，按 commit 归档证据。
3. 重建 Windows manifest/comparison，并逐页查看新 PNG。
4. 修订 Deck 占位/跨平台文案和 A4 图文连续性。
5. 再跑全量测试与视觉检查，提交第二个“证据与内容”提交。

### 后续工程优先级

1. 多文件事务化提交与失败恢复。
2. 跨进程锁或部署单写者约束。
3. 临时目录保留/清理策略。
4. 续页 runs 保留、畸形 PNG 严格性等低优先项。

### 外部条件

- 提供真实 VLM 端点/模型/必要凭据后，通过 MCP 跑全页复核。
- 提供第二平台环境后，生成真实产物并执行像素比较。
- 最终出版/发布仍需人工编辑和印前审签。

---

## 13. 最终结论

本轮把上一轮报告遗漏的路径、VLM、混合拆页、预览、CI 和主要同 ID 共享状态问题落实为代码与测试。最终类型检查通过、**159/159 测试通过且 0 跳过**，并有针对安全/并发/门禁的定向证据。

但当前仍有三类不可省略的边界：

1. **当前代码的正式样张、质量报告、性能和 manifest 尚需重新生成并绑定版本。**
2. **多文件事务和跨进程互斥没有完整解决；同步/异步混合并发不在安全承诺内。**
3. **真实 VLM、第二平台和人工出版审签均未完成。**

因此建议的状态标签是：**工程加固候选，待证据重建与本地基线；非出版就绪，非发布版本。**
