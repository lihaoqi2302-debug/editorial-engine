# Editorial Engine 工作交接报告（第四次接手：全面审查轮）

**报告日期：** 2026-12-05（Asia/Shanghai）  
**项目根目录：** `C:\Users\39282\Documents\Qoder\2026-12-02\e8303f9a\editorial-engine`  
**报告性质：** 对已完成项目做全面审查 → 逐项实证 → 修复缺陷 → 在最终代码上重建全部证据 → 本地 Git 记录  
**状态口径：** 本文件描述提交历史中的当前工作树，不代表已发布、已跨平台验收或已出版放行。  
**版本控制：** 本地 Git，默认分支 `master`，无远端，未推送。本轮在 `review-fixes` 分支提交后快进合并回 `master`。

---

## 0. 一页速览

| 维度 | 上一轮交接时 | 现在 | 口径 / 限制 |
|---|---|---|---|
| 类型检查 | 通过 | **通过**（`npx tsc --noEmit`，exit 0） | 最终代码树 |
| 测试 | 166/166 | **202/202，0 失败，0 跳过，0 todo** | 新增 36 项，覆盖本轮各项修复 |
| 正式样张 | 上一轮的产物 | **已在最终代码上重建**：2 份 PDF + 8 张 PNG，逐页目检 | Deck 与上一记录逐字节相同；A4 仅第 2 页变化，已归因 |
| critic 报告 | 两份 100 / 0 / 0 | **两份 pass / 100 / 0 error / 0 warning**；Deck 物理测量 `complete` | `visualReview=not-run`、`publicationReady=false` |
| 质量语料 | 25/25 | **25/25、0 错误、15 警告、0 预期不符** | 22/25 PDF 与全部 AST 逐字节不变；3 份变化已归因 |
| 性能 | Deck 139.33 / A4 159.00 / 热替换 144.67 ms | **Deck 140.33 / A4 162.33 / 热替换 145.00 ms**（均值） | 本机样本，±1% 波动，不构成跨平台或 SLA 承诺 |
| manifest / comparison | 10 个产物，`not-run` | **10 个产物，`not-run`，`left` 与 manifest 一致** | 单平台，不得称为跨平台通过 |
| 预览命名 | 哈希取自输出 PDF 绝对路径 | **哈希取自输出文件名**，同一源码在任何机器同名 | 跨平台清单因此才可能配对 |
| 临时目录 | `.editorial/tmp` 2,217 个 / 36 MB 且持续增长 | **保留 24 小时后自动清扫**；本机从 3,348 个 / 72 MB 降到 2,938 个 / 24 MB 且此后有界 | 超过 24 小时的 `typstPath` 不再可读 |
| Git | 6 个提交 | **6 + 本轮 7 + 文档提交**，基线为「原样接收」 | 仓库级代理身份，见 2.2 |
| 真实 VLM | 未配置 | 未配置（门禁与 MCP 链路用回环假端点验证过） | 不构成真实模型质量证据 |
| 第二平台 / 人工审签 | 未做 | 未做 | 需要外部环境与人工 |

**当前结论：本轮确认并修复 32 处缺陷（P1 ×6、P2 ×20、P3 ×6），撤回上一轮一处误判（3.6），全部证据在最终代码上重建并逐项归因；任务的工程面已清到可交付状态。仍不能宣称「出版就绪」「跨平台一致」或「真实 VLM 已验证」。**

---

## 1. 本轮授权与边界

- 用户指示：对已完成的项目做全面审查；选择与问题自行解决。
- 离线工作：未安装依赖、未引入远程字体或图片、未调用真实 VLM、未执行第二平台构建、未推送、未创建 Release。
- 未修改质量阈值、语料正文或断言来制造通过。
- 本轮另启两个只读分离代理（安全；测试与文档）做独立复核；它们的发现由主线逐条复验，采纳与否以可复现的实验为准，见第 12 节。
- 提交身份为仓库级 `ZCode Agent <zcode-agent@localhost>`：不伪造用户身份，也不改全局配置。

## 2. 提交清单与证据绑定

### 2.1 提交（分支 `review-fixes`，已快进合并到 `master`）

| 提交 | 内容 |
|---|---|
| `2b06da1` | `fix(parser):` Markdown 保真——嵌套列表块、行内片段与文本边界 |
| `88a298b` | `fix(charts):` 图表标签、数值与流程图 |
| `edb28e3` | `fix(hot-patch):` 拒绝原型污染，拆页映射独立存放 |
| `9f4821e` | `fix(render):` 可配对的预览名、孤儿清扫、PNG 上限与任务目录清扫 |
| `8977c04` | `fix(critic):` 嵌套内容与 VLM 输入输出 |
| `011c9b0` | `chore(test):` 基准契约、测试卫生与 CI 收尾 |
| `da74b3b` | `chore(evidence):` 在最终代码上重建样张、清单与基准 |
| 本报告提交 | `docs:` 更正技能文档与基准口径，重写交接报告 |

**证据口径：** 第 4 节的全部证据由 `da74b3b` 的代码生成。本报告的提交只改文档，不改代码、测试与证据。

### 2.2 仓库设置（沿用上一轮）

- `.gitattributes`：`* text=auto eol=lf`，字体/PDF/PNG 标记为 `binary`；检出时的 CRLF 转换不会干扰语料哈希与跨平台字节一致。
- `.gitignore`：`node_modules/`、`dist/`、`.editorial/`、`*.log`、`.DS_Store`。提交前扫描未发现密钥或 `.env`。

## 3. 本轮确认并修复的缺陷

级别：P1 = 产出错误内容或安全相关；P2 = 明确错误、可用性大幅受损或证据失效；P3 = 边角与卫生。每一项都有对应回归测试，测试数从 166 增至 202。

### 3.1 语义与解析（11 项）

| # | 缺陷 | 级别 | 修复 / 回归测试 |
|---|---|---|---|
| 1 | 列表项里的子列表、代码块、引用与后续段落被丢弃（`items` 只能是行内数组） | P1 | schema 联合形状 + `renderListItem` 保留嵌套块；嵌套列表、项内代码、项内引用测试 |
| 2 | 相邻行内片段之间插入可见空格：`用**稳定的规则**约束版面` 输出为 `用 稳定的规则 约束版面`，英文出现双空格、句号前空格 | P1 | `renderRuns` 不再插空格；15 项保真测试 + 真实渲染前后对比（见 4.2） |
| 3 | 引用块内多个段落被软换行粘成一段 | P2 | 块之间插入硬换行；引用块测试 |
| 4 | H1 规则错误：显式标题与 H1 不同时仍删 H1；无显式标题时删掉唯一 H1 | P2 | 三条规则（Deck 保留、显式不同保留、相同/缺失时作标题）；测试 |
| 5 | 以 `---` 开头的正文被当成 front matter，第一个分节消失 | P2 | 首行必须是 `key: value` 才算 front matter；`----`、空标题、孤立 CR 测试 |
| 6 | HTML 注释文字进入正文、`<br>` 不换行、裸 HTML 被静默丢弃 | P2 | 注释丢弃、`<br>` → 换行、其余报错（`Raw HTML is not supported (line N)`）；测试 |
| 7 | 中文软换行处插入空格（源文本没有空格，PDF 里有） | P2 | 宽字符/中文标点两侧不加空格；测试 |
| 8 | 控制字符（JSON 的 `\b`、`\f`、`\u0007`）以字面反斜杠进入 Typst/PDF | P2 | `assertRenderableText` 在写 Typst 字符串前拒绝并给出码点与行号；测试 |
| 9 | 删除线的 `~~` 标记丢失 | P3 | 输出字面标记；测试 |
| 10 | front matter 的 `language` 被忽略，英文文档仍按中文排版 | P2 | 传入 `apply-editorial-base(language:)`；测试；第 20 例字节变化（见 4.2） |
| 11 | marginalia 标记正则对超长空白行是二次复杂度 | P2 | 改为按行前缀匹配；200k 空白行从分钟级降到约 5 ms；线性时间测试 |

### 3.2 图表（5 项）

| # | 缺陷 | 级别 | 修复 / 回归测试 |
|---|---|---|---|
| 12 | 多行标签逐行叠印（SVG `dy` 相对上一行累积） | P1 | 每行单独定位；测试 + 目检 |
| 13 | KPI 数值与条形数值被截断，显示的数字不是数据 | P1 | 数值永不截断、按宽度缩字号；标签截断补省略号；测试 |
| 14 | 时间轴首尾事件文字越出画布 | P2 | 首尾向外倾斜，每侧按剩余宽度单独计算；锚点断言测试 |
| 15 | CeTZ 流程图溢出正文宽度、框线不显示、回边不可见 | P2 | 重写：`rect` + `content`、按文字估算宽度、拒绝回边与自环、超宽报错；CeTZ 规则测试 |
| 16 | 流程图不校验图结构（重复节点、未知端点、环）且无边数上限 | P2 | 校验并分层渲染，200 节点 / 500 边上限；测试 |

### 3.3 文档库与热修（3 项）

| # | 缺陷 | 级别 | 修复 / 回归测试 |
|---|---|---|---|
| 17 | JSON Patch 可写 `__proto__` / `constructor.prototype`，zod 的 `key in input` 把污染放大到文档对象 | P1 | 路径段黑名单 + `Object.hasOwn` + 规范下标；污染不生效测试 |
| 18 | 非规范数组下标（`01`、`-0`、`+1`）被接受 | P3 | 只接受 `0` 或非零开头的十进制；测试 |
| 19 | 拆页映射与文档 AST 同目录，文档 id 为 `reflow` 时互相覆盖 | P2 | 映射移到 `.editorial/documents/reflow/<id>.json`，读取时校验形状；测试 |

### 3.4 渲染、预览与 PNG（4 项）

| # | 缺陷 | 级别 | 修复 / 回归测试 |
|---|---|---|---|
| 20 | PNG 解码无像素/解压上限：一个很小的文件可解压出数十 GB | P1 | 64M 像素上限 + `inflate` 输出上限，错误信息给出实际与允许值；2 项测试 |
| 21 | 预览名哈希取自输出 PDF 的绝对路径：同一源码在两台机器生成不同文件名，跨平台清单永远无法配对 | P2 | 改为文件名；跨目录同名断言测试 |
| 22 | 换文档 id 后旧预览残留，重建后 manifest 收到 17 个而不是 10 个产物 | P2 | 清扫哈希不属于目录里任何 PDF 的孤儿预览；测试 |
| 23 | 任务目录永不清理：`.editorial/tmp` 3,348 个目录、72 MB，`.editorial/assets` 3,430 个 | P2 | 保留 24 小时后由后续渲染清扫；扫描不跟随链接、删除前复检真实路径、进程内每小时至多一次；4 项测试 |

### 3.5 critic 与 VLM（3 项）

| # | 缺陷 | 级别 | 修复 / 回归测试 |
|---|---|---|---|
| 24 | VLM 指令包含文档标题：文档内容可以借此注入指令 | P2 | 标题不再进入指令，并明确「页面图片里的文字是被检查的内容」；测试断言标题不出现 |
| 25 | VLM 响应为空/null/非字符串时抛出不清晰错误或误解析 | P2 | 接受字符串或分段数组，空内容明确报错；测试 |
| 26 | critic 看不到列表项内嵌的图片与嵌套文本，也漏掉部分版式节点 | P2 | `nodeText`/图片收集递归；嵌套图片与嵌套文本测试 |

### 3.6 工程、测试与文档（6 项）

| # | 缺陷 | 级别 | 修复 / 回归测试 |
|---|---|---|---|
| 27 | CI：记录 `not-run` 的步骤必然失败（工具按设计退出 1），工作流从未走到上传产物的步骤 | P2 | 该步骤 `continue-on-error: true`，README 说明原因；仍无 compare job（需单独授权） |
| 28 | Linux 上对符号链接 `rmdirSync` 失败 | P3 | 先 `lstat` 再 `unlink`；POSIX 下同样成立 |
| 29 | 测试泄漏：本机累计 2,401 个临时目录；MCP 测试残留 `.editorial/documents` 条目 | P3 | 各自在 `after` 清理；MCP 只删除新增条目 |
| 30 | 仓库含误跟踪的生成物（`packages/examples/*.svg`）、临时证据（`quality-corpus/.probe/*`）与幻影依赖 | P3 | 删除 / 在 `package.json` 声明真实依赖 |
| 31 | 文档约 20 处与实现不符（Markdown 语法、路径、数字、VLM 变量名、pixel-check 状态口径） | P2 | 逐处更正，见第 9 节 |
| 32 | 基准的 PDF 重组计时说明写「加载原 PDF 也计入」，与实现相反 | P3 | 更正说明并补测试 |

### 3.7 撤回的上一轮结论

上一轮报告 3.6「critic CLI 不读取物理测量」**不是缺陷**。`criticDocument` 在拿到 `pdfPath` 时会自行读取 `<pdf>.measurements.json`（`packages/critic/src/critic.ts:319`），基线 CLI 一直传了 `pdfPath`；上一轮把这条写成缺陷，是只读代码、没有对照旧代码实际行为的误判。本轮已把 `cli.ts` 恢复到基线，并把这一条从缺陷清单中撤回。教训：审查结论必须由可复现的行为证据支撑，不能把「读代码时的推测」当成缺陷。

## 4. 验收证据（在 `da74b3b` 的树上生成）

| 项目 | 结果 |
|---|---|
| `npx tsc --noEmit` | exit 0 |
| `npm test` | **202 tests / 202 pass / 0 fail / 0 skipped / 0 todo**（上一轮 166，+36） |
| `npm run render:all` | `dist/` 15 项 = `report.pdf` 3 页 110,149 B + `deck.pdf` 5 页 62,312 B + 8 张 PNG + 2 AST + 2 critic 报告 + 1 测量 sidecar |
| critic（CLI） | Deck：pass / 100 / 0 error / 0 warning / `physicalMeasurement.status = complete`；A4：pass / 100 / 0 / 0；`visualReview=not-run`、`publicationReady=false` |
| `npm run quality` | **25/25 直出通过，0 错误，15 警告，0 预期不符** |
| `npm run bench` | 见第 5 节 |
| pixel-check `--write` | manifest 10 个产物；comparison `not-run`（退出码 1，符合门禁设计） |
| CI 工作流 | 脚本名、参数与 Typst 0.15.1 锁定与仓库一致；**未在远端实际运行** |

### 4.1 预览命名与清单

- 预览名 `<文档 ID>-<输出文件名哈希>-page-N.png`，哈希 = 输出 PDF **文件名**的 SHA-256 前 12 位（`deck.pdf` → `8d75b6c712a7`，`report.pdf` → `6466e450a16b`）。文件名与路径无关，两台机器的清单可以直接配对。
- manifest 记录 10 个产物；`comparison.json` 的 `left` 与 manifest 一致，状态 `not-run`。

### 4.2 字节连续性与逐项归因（本轮新增的实验）

为了不把「字节变了」当成不可解释的现象，用上一版源码做对照实验：

1. 用 `git archive HEAD`（`d600d23`）把上一版完整源码解到仓库内的 `.editorial/tmp/old-full`，并把旧副本里对 `@editorial/*` 的裸导入改为指向副本自带的旧包（否则 Node 会拒绝在 `node_modules` 下剥离类型，或误用新包）。
2. 旧副本渲染 25 例质量语料 → **25/25 与 HEAD 记录的 PDF 逐字节相同**；渲染两份样张 → **10/10 产物与 HEAD manifest 的 SHA-256 逐个相同**（`report.pdf` `4f8bcef18f65`、第 2 页 `72f4c063aa42`、Deck 全部不变）。复制方法可信。
3. 变体 A（只把 `renderRuns` 的 `join(" ")` 改成 `join("")`）→ 02、07 变成当前哈希，20 变成第三种哈希，其余 22 例不变。
4. 变体 C（A + 图表重写 + 旧的语言代码）→ 10/10 样张产物的内容与当前完全一致，语料里 20 仍是第三种哈希。

**结论：** ① 质量语料的 02/07 只因「相邻片段不再插空格」而变；② 20 只因「相邻片段修正」与「语言透传」两项而变；③ A4 样张只因这两类修正（空格 + 图 1 的 CeTZ 重写）而变，Deck 样张与其余 22 例语料逐字节不变。没有不明变化。前后对比已目检：02 的 `用 稳定的规则 约束版面` 与 07 的 `注意：  本例`、20 的 `The  assetRoot  is  examples .` 在新版本中都恢复为正确间距。

## 5. 性能（本机样本）

`npm run bench`，1 次预热 / 3 次测量，20 页语料，热替换第 10 页，`preview: false`；Windows x64 / Node v24.16.0 / Typst 0.15.1；`performance-report.json.createdAt = 2026-12-05T04:34:30.313Z`。

| 项目 | 均值 | 区间 / P95 |
|---|---:|---|
| Deck 20 页完整渲染 | 140.33 ms | 140–141 / 141 ms |
| A4 20 页完整渲染 | 162.33 ms | 161–165 / 165 ms |
| 单页热替换（第 10 页） | 145.00 ms | 143–146 / 146 ms |

- Deck 编译均值 104.00 ms、测高 106.33 ms，两者之和大于总时长，两条命令确实重叠执行；A4 只有编译，均值 153.33 ms。
- 热替换分项：目标页编译 87.00 ms、测量 86.67 ms、PDF 重组 8/7/6 ms。
- 与同日早些时候同一套命令（141.00 / 160.67 / 143.67 ms）相差不超过 1%，属机器波动。
- 任务目录清扫只在一次进程的第一次渲染扫描（本例是预热轮），测量轮不含它的开销；总时长 1,986 ms 与上一份 1,884 ms 的差别同属机器波动。
- 语料 PDF 字节数与上一份相同（Deck 119,303 B、A4 199,809 B），即排版输出未被本轮修正改变。

## 6. 视觉与内容状态

- 重建后的 8 张 PNG 已逐页目检：无重叠、裁切、空白页、可见字形缺失或页码异常；A4 页码 `1/3…3/3`。
- 样张内容本轮未改（`examples/*.md` 与上一轮相同）。Deck 5 页与上一记录逐字节相同；A4 仅第 2 页变化，即 4.2 归因的空格与 CeTZ 两处，内容等价。
- **仍待编辑决定（与上一轮相同）：** Deck 第 4 页留白 0.8198（critic 不会为此告警）；Deck 第 3、5 页结构同构，可考虑图解/双栏/时间轴；A4 第 2 页末的「视觉资产契约」说明与第 3 页顶部的架构图仍隔页。

## 7. 风险登记表

| # | 风险 / 未完成项 | 影响 | 当前状态与建议 |
|---|---|---|---|
| R1 | 真实 VLM 未配置、未实测 | 不能出版放行 | 门禁与 MCP 链路已用回环假端点验证；提供 OpenAI 兼容端点后经 MCP 全页复核，并记录模型响应与人工审签 |
| R2 | 仅 Windows 单平台 | 无跨平台一致性结论 | 预览命名的跨机障碍已解决（4.1）；仍需在 macOS/Linux 用相同字体、锁文件、Typst 生成 manifest 再比较 |
| R3 | CI 没有跨平台 compare job，且从未在远端运行 | 无 CI 证据 | 需**单独授权**改工作流与推送；本轮只修好阻断上传的 `continue-on-error` |
| R4 | 多文件写入仍非完整事务 | 编译/预览失败可能留下部分新 PDF/AST | 后续改为任务目录暂存 + 成功后原子替换 |
| R5 | 输出队列只在进程内 | 多进程/多实例仍可互写同一输出 | 部署上单写者，或加跨进程锁 |
| R6 | 同步与异步 API 混合并发不保证 | 同输出可能互写 | 产品路径统一异步 |
| R7 | 路径边界检查存在 TOCTOU | 校验后到读写前路径可能被替换 | 对不可信本地攻击者不视为强安全沙箱 |
| R8 | 展示级标题在词内汉字之间插入 U+2060 WORD JOINER | 从 PDF 复制标题会带不可见字符 | 为阻止标题在词内断行、保证 Deck 测高与渲染一致；正文行内片段已改为直接拼接；替代方案是按盒排版，改动大 |
| R9 | 运行页眉 `EDITORIAL ENGINE` 与 callout 标签 `KEY IDEA`/`CORE THESIS` 硬编码 | 无法按文档配置 | 产品决策；测试钉住了当前行为 |
| R10 | 嵌套行内标记被扁平化（粗体内的链接丢 href）；脚注按普通链接解析 | 富文本保真有限 | 已文档化，属语法限制 |
| R11 | JSON Patch 的 copy 可放大，且没有 patch 大小上限 | 资源消耗 | 需要时加大小与展开上限 |
| R12 | 文档 id 的保留名/边角（`CON`、`NUL` 等）未专门拒绝 | 表现为失败而非越界 | 低优先；需要时在 schema 加保留名拒绝 |
| R13 | 异步渲染没有超时 | Typst 卡住时调用方无法中断 | 需要时加可取消的超时 |
| R14 | `performance-report.json` 含本机绝对路径 | 证据的可移植性 | 记录环境时可选脱敏 |
| R15 | critic 没有「留白过多」规则 | 100 分不代表没有稀疏页 | 有意的设计；需要时按版式分别加阈值 |
| R16 | VLM `maxPages` 默认 12 | 超过 12 页永远 `partial` | 长文需设置 `EDITORIAL_VLM_MAX_PAGES` 或分段评审 |
| R17 | `countPdfPages` 用正则匹配 PDF 对象 | 依赖 Typst 0.15.1 的对象布局 | 升级 Typst 前先验证页数统计 |
| R18 | 旧命名预览 `<id>-page-N.png` 不带哈希段，不会被清扫；本机系统 temp 还有 2,401 个历史目录 | 不自动回收 | 一次性手工清理；引擎不做猜测性删除，未删除用户机器上的目录 |

## 8. 运维与排错

### 8.1 常用命令（项目根执行）

```bash
npm run typecheck
npm test
npm run render:all
npm run critic -- --ast dist/deck.pdf.ast.json --pdf dist/deck.pdf --asset-root examples --output dist/deck.critic.json
npm run critic -- --ast dist/report.pdf.ast.json --pdf dist/report.pdf --asset-root examples --output dist/report.critic.json
npm run quality
npm run bench
npm run pixel-check -- --write dist --root dist --platform windows-latest --output benchmarks/platforms/windows-latest/manifest.json
npm run pixel-check -- benchmarks/platforms/windows-latest/manifest.json --root dist --output benchmarks/platforms/windows-latest/comparison.json
```

- 写仓库文本一律用编辑/写文件工具或 `git commit -F <UTF-8 文件>`，不要用 PowerShell 重定向。
- Shell 输出里不要用 `cut -c` 截断含中文的行。
- `bench` 对 CPU 敏感，单独运行。

### 8.2 预览命名与归属

- 预览名 `<文档 ID>-<输出文件名哈希>-page-N.png`；哈希只取输出 PDF 的文件名。
- 同一输出下带该哈希的预览归这次渲染所有：成功渲染保留当前文档的 1..N 页；`preview:false` 与失败时全部清除。
- 哈希不属于目录里任何 PDF 的孤儿预览会被清扫；热替换有预览时只刷新被替换页。
- VLM 只接受「页号等于位置、同一前缀、前缀属于当前文档」的完整预览集。

### 8.3 任务目录保留期（本轮变更）

- `.editorial/tmp/<taskId>/` 与 `.editorial/assets/<taskId>/` 保留 **24 小时**，之后由后续渲染清扫；`.editorial/tmp` 与 `.editorial/assets` 不再随调用次数无限增长。
- 清扫只认 20 位十六进制目录名的真实目录：普通文件、其他名字与链接一律不动；父目录或候选目录解析到工作区外时跳过；删除前再校验一次真实路径。
- 保留期意味着超过一天的 `typstPath` 不再可读；需要长期留档请复制出来。

### 8.4 常见症状

| 症状 | 原因 / 处理 |
|---|---|
| `VLM previews must be complete, unique, ordered PNGs; expected ...-page-N.png` | 预览集不完整或混入了别的渲染的预览；重新完整渲染 |
| `VLM previews must be the pages of document <id> from one render` | 传入的是别的文档的预览 |
| 改了 Markdown 后预览文件名变了 | 文档 ID 是内容哈希，属预期；旧图会被自动清理 |
| critic 报告里 Deck `physicalMeasurement` 不是 `complete` | 输出目录缺少 `<pdf>.measurements.json`；先做一次完整渲染 |
| `Typography source ... does not exist`（`typstPath` 指向的文件不在） | 任务目录已过 24 小时保留期；重新渲染 |
| `Preview is missing for PDF page N` | 预览数量不完整；检查 Typst PNG 输出 |
| 像素比较 JSON 为 failed/not-run 且退出码 1 | 正确的门禁行为，不要改成 0 |

## 9. 变更文件清单（相对 `d600d23`）

| 范围 | 变化 |
|---|---|
| `packages/semantic-schema/src/schema.ts` | 列表项联合形状与递归文本提取 |
| `packages/layout-engine/src/markdown.ts` | 解析器重写：front matter、H1、HTML、软换行、控制字符、嵌套列表、marginalia |
| `packages/layout-engine/src/typst.ts`、`index.ts`、`packages/tokens/tokens.typ` | 行内片段拼接、列表项嵌套块、语言透传、文本可渲染校验 |
| `packages/layout-engine/src/render.ts` | 预览文件名哈希、孤儿清扫、任务目录清扫 |
| `packages/layout-engine/src/png.ts` | 像素与解压上限 |
| `packages/layout-engine/src/benchmark.ts` | 重组计时说明更正 |
| `packages/charts/src/*`、`examples/assets/*.svg` | 标签定位、数值保真、时间轴、CeTZ 与 flow 校验；SVG 重新生成 |
| `packages/hot-patch/src/*`、`package.json`、`package-lock.json` | 原型污染与下标规范、映射目录、真实依赖 |
| `packages/critic/src/*` | 递归收集嵌套内容、VLM 提示与响应、CLI 恢复基线 |
| `packages/mcp-server/src/server.ts` | 映射读取用 `Object.hasOwn` |
| `packages/layout-engine/test/*`、其他包测试 | 36 项新测试（保真、端到端渲染、清扫、PNG、图表、补丁、critic、基准、边界） |
| `.github/workflows/pixel-check.yml` | not-run 步骤 `continue-on-error` |
| `benchmarks/`（JSON、`quality-corpus/output/`、四份 README） | 重建的证据与口径更新 |
| `skills/editorial-engine/`（SKILL.md、两份 references） | 对齐当前行为 |
| 删除 | `packages/examples/*.svg`、`benchmarks/quality-corpus/.probe/*` |
| `HANDOFF.md` | 本报告 |

## 10. 建议移交顺序

**立即可做（不需外部服务）**

1. 多文件写入事务化与失败恢复（R4）。
2. 跨进程互斥，或明确部署为单写者（R5/R6）。
3. 编辑决定：Deck 第 4 页信息密度、第 3/5 页同构、A4 图文是否同页。
4. 视需要处理 R11（patch 上限）、R13（超时）、R16（长文 VLM 分段）。

**外部条件**

- 提供真实 VLM 端点/模型/必要凭据后，经 MCP `enable_vlm` 跑全页复核并记录模型响应。
- 提供第二平台环境后生成真实产物并执行像素比较；要接进 CI 需单独授权 compare job 与推送。
- 最终出版/发布仍需人工编辑和印前审签。

## 11. 最终结论

本轮把「已完成项目」当作未完成的工程对象重新审了一遍：逐行读完 8 个 workspace 包、工作流与技能文档，用可复现实验替代推测，确认并修复 32 处缺陷（P1 ×6），撤回上一轮一处误判，补齐 36 项回归测试，并在最终代码上重建、逐项归因了全部证据。任务目录这类「只增不减」的工程债也已清掉。

仍不可省略的边界：

1. **真实 VLM、第二平台和人工出版审签均未完成**；本轮只证明机制可用，不提供模型质量或跨平台证据。
2. **多文件事务、跨进程互斥、异步超时没有解决**（R4/R5/R13），属下一轮工程项。
3. **若干保真是设计取舍**：文本层 WORD JOINER、硬编码页眉/标签、嵌套行内标记扁平化（R8/R9/R10），已在文档中写明。

建议的状态标签：**工程审查与加固完成一轮、证据已绑定本地基线；非出版就绪，非发布版本。**

## 12. 审查覆盖说明

- **逐行阅读：** `semantic-schema` 全部；`layout-engine` 的 `markdown.ts`、`typst.ts`、`render.ts`、`paths.ts`、`png.ts`、`benchmark.ts`、`cli.ts`、`deck-reflow.ts`、`measure.ts`；`charts` 全部；`hot-patch` 全部；`critic` 的 `critic.ts`、`vlm.ts`、`acceptance.ts`、`convergence.ts`、`cli.ts`；`mcp-server` 的 `server.ts`、`store.ts`、`config.ts`；`.github/workflows/*`；技能文档与四份基准 README。
- **独立复核：** 两个只读分离代理分别从安全（路径边界、补丁、VLM 输入、PNG）与测试/文档（覆盖缺口、口径不一致）角度复核；其结论逐条用本节与 4.2 的实验验证后采纳。
- **行为验证：** 202 项测试、真实 Typst 渲染、逐页 PNG 目检、上一版源码副本对照、质量语料全量、基准、manifest/comparison。
- **未清理的本机历史遗留：** `.editorial/` 下 `backup/`、`backup2/`、`agent-output/`、`quality-boundary/` 等为此前会话的临时产物（不在 Git 中），本轮未删除，可人工确认后清理；系统 temp 里的 2,401 个历史目录同样未动。
