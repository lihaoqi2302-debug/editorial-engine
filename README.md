# Editorial Engine

Editorial Engine 把本地 Markdown 排成中文 A4 长文和 16:9 静态演示 PDF。它支持两种工作方式。一次性出稿用渲染命令，需要反复校改时用修订项目。

## 启动

安装 Node.js 24、npm 和 Typst 0.15.1，确认 `typst` 可以从 PATH 运行。主题、中文字体和 Typst 组件随仓库提供。安装 Node 依赖后，排版无需联网。

```sh
npm ci
npm run render:all
```

`npm ci` 默认从 npm 官方仓库下载。项目的 `.npmrc` 只把锁文件中历史的 `registry.npmmirror.com` 下载地址映射到本次配置的仓库；安装版本与完整性校验仍以 `package-lock.json` 为准，锁文件不会重写。GitHub 验收和 `npm --prefix <安装目录> ci` 使用同一设置，发布溯源也会核验 `.npmrc`。

若所在网络只允许访问镜像，可以显式选择该镜像，不必改全局配置。安装遇到下载或完整性错误时应停下来处理，不要改用 `npm install` 更新锁文件。

```sh
npm ci --registry=https://registry.npmmirror.com/
```

`dist/report.pdf` 是 A4 长文样张，`dist/deck.pdf` 是宽屏样张。同目录有 PDF、逐页 PNG、语义 AST 和适用的测量数据。

```sh
npm run render -- --input examples/report.md --output dist/my-report.pdf
npm run critic -- --ast dist/my-report.pdf.ast.json --pdf dist/my-report.pdf --asset-root examples
```

普通渲染的输出留在项目目录内。图片路径相对于输入文件目录，也可以用 `--asset-root` 指定配图目录。长行内代码会随正文折行，源文件里的标识保持完整。

## 文书模板

知识读物模板从普通 Markdown 的标题、段落、清单、配图和表格自动编排整章。章首与正文共页。导语、行动步骤和图表使用各自版式。相邻且简短的「产出」「完成标准」自动使用双栏，篇幅较长时沿用连续正文。两种排法都保留段落顺序。

```sh
npm run --silent render -- --list-templates
npm run render -- --input examples/knowledge-book.md --template knowledge-book --output dist/knowledge-book.pdf
```

在 Markdown front matter 中写 `template: knowledge-book` 也可启用。修订项目导入使用相同的 `--template` 参数，改稿和恢复时继续沿用。主题仍可从 `paper`、`swiss`、`dark` 选择。渲染结果的 `templatePlan` 列出各版式及对应源节点，便于核对自动编排。

自定义标题可通过前置注释声明章节角色，例如 `<!-- editorial-role: deliverable -->`，让模板仍按产出排版。普通 A4 表格会在内容明显不均时给长说明列更多宽度，AST 中的 `table.widths` 可指定各列比例。

MCP 可调用 `list_editorial_templates`，渲染或导入时传入 `template`。

## 校改与签发

修订项目导入时留存完整 Markdown、配图和来源行号。草稿修改编辑 AST 中的节点，原稿副本及历史 PDF 可随时查阅。使用还没导入过的项目 ID。以下命令的 stdout 是 JSON。

```sh
npm run --silent editorial -- import --id editorial-demo --input examples/report.md
npm run --silent editorial -- show --id editorial-demo
```

在 `nodes` 中找到要改的节点 ID，并打开 `proofPath`。下面的 JSON 保存为 `edit.json`，用于更换选中段落的第一个行内文本片段。

```json
[{"op":"replace","path":"/runs/0/text","value":"这是一段已核准的新正文。"}]
```

```sh
npm run --silent editorial -- patch --id editorial-demo --base r-0001 --node NODE_ID --patch edit.json --request first-edit
npm run --silent editorial -- show --id editorial-demo --revision r-0002
```

打开 `proofPath`，逐页查看 `visualConfirmation.pending` 列出的待确认页。下面以实际检查了第 1、2、3 页为例；请换成真实审阅人姓名及本次实际检查的页码。分批审阅时，等 `pending` 为空再签发。

```sh
npm run --silent editorial -- review --id editorial-demo --revision r-0002 --reviewer "审阅人姓名" --pages 1,2,3
npm run --silent editorial -- publish --id editorial-demo --revision r-0002
```

校样列出正文改前改后和有变化的页面，`pages` 分别报告修改、新增和移除的页码。签发只接受当前草稿，核验摘要、阻断项及逐页确认。`publish` 在本地档案登记已签发版本并返回 PDF 路径，不上传文件，也不是 PDF 数字签名。

要恢复旧版，先创建恢复草稿并检查差异，再决定是否签发。

```sh
npm run --silent editorial -- restore --id editorial-demo --base r-0002 --to r-0001
npm run --silent editorial -- status --id editorial-demo
npm run --silent editorial -- --help
```

- 修订数据保存在 `.editorial/projects`，迁移或备份时复制整个项目目录及对应代码、字体和依赖版本。
- 校改时使用当前的 `base`。相同请求键和载荷重复提交会返回已经生成的修订。多个进程同时写同一项目时，先完成的一方提交，另一方看到忙碌或版本冲突后重新读取状态。
- 进程异常退出可能留下 `.write-lock`。报错给出路径。确认锁内记录的进程已经退出后，可将这个锁文件移走，再继续读取和修订。已提交版本由 `project.json` 确定。
- 当前修订入口导入 Markdown，并保留导入时引用的本地图片。需要开启新稿件、重新组织章节或新增未归档资产时，先从作者源稿建立新的修订项目。长文跨页比较按物理页码，页号移动也会计入可见变化。
- 校样是本地静态 HTML。打开 `proofPath` 后可直接看前后页和质检问题，签发由命令或 MCP 单独执行。

### 从独立稿件目录启动校改

从自己的稿件目录运行下面的命令，不用把来稿复制进代码仓库。把示例路径改成已检出的 Editorial Engine 绝对路径；依赖只需首次或锁文件更新时安装。运行时应有权写入这个检出目录的 `.editorial/`。

Windows PowerShell：

```powershell
$engine = 'C:\path\to\editorial-engine'
npm --prefix "$engine" ci
$cli = Join-Path $engine 'packages\hot-patch\src\cli.ts'
node --experimental-strip-types "$cli" import --id editorial-demo --input "技术报告.md"
```

POSIX shell：

```sh
engine='/path/to/editorial-engine'
npm --prefix "$engine" ci
cli="$engine/packages/hot-patch/src/cli.ts"
node --experimental-strip-types "$cli" import --id editorial-demo --input "技术报告.md"
```

用同一 `node` 命令前缀执行 `show`、`patch`、`review` 和 `publish`。相对的 `--input`、`--asset-root`、`--patch` 从当前稿件目录解析；默认配图路径从 Markdown 所在目录解析。校样、归档和 PDF 仍出现在安装目录的 `.editorial/projects` 下，具体路径见命令返回的 JSON。`npm --prefix ... run` 则会把脚本切换到安装目录；如用它运行 CLI，请传稿件的绝对路径。

## MCP

从仓库根目录运行 `npm run --silent mcp`。保留直接渲染及热替换接口。修订项目的工具依次为 `import_editorial_project`、`patch_editorial_revision`、`show_editorial_revision` 和 `publish_editorial_revision`。使用 `status_editorial_project` 查询历史，用 `restore_editorial_revision` 生成恢复草稿。

## 验证

```sh
npm run verify
```

该命令执行类型检查、全量测试及双轨质量验收。报告写入 `.editorial/quality-deck` 和 `.editorial/quality-a4`。

[质量语料与计时口径](benchmarks/README.md) · [Markdown 语法](skills/editorial-engine/references/markdown-syntax.md)

### 校样与逐页签发

打开 `editorial import/patch/show` 返回的 `proofPath`。测得的图框裁切、不同节点的图框重叠以及可定位的跨页文本溢出可跳至页图；这些检查**不是**全页自动审美评判。图框边界与图像主动设置的 `cover` 裁剪是不同概念。红框表示可见的诊断区域，完全在纸张之外时只显示定位说明。

审阅人实际检查完指定页面后，用自己的姓名和明确页码留痕：

```sh
npm run --silent editorial -- review --id my-document --revision r-0001 --reviewer "审阅人姓名" --pages 1,2
npm run --silent editorial -- publish --id my-document --revision r-0001
```

`review` 返回带人工确认记录的新版 `proofPath`；旧版校样不改写。记录绑定修订、页码和实际预览摘要，不提供身份认证。只有同一页码、预览内容逐字节不变的页才可沿用上版登记；新增或变动页必须重新确认。已经签发的旧版本保持原状态。CLI 和 MCP 的同一签发门禁均拒绝未确认页或阻断项，请勿把测试账号或模型检查当作人工签名。

### 整文模板与内部试刊原稿

| 模板 | 建议材料 | 版面行为 |
| --- | --- | --- |
| `technical-report` | 方法、结果、长表、图注与附录 | 紧凑题头、可跨页表格、固定顺序的证据章节 |
| `project-proposal` | 里程碑、预算、交付与验收 | 突出关键关口，保留正文原顺序与标题 |
| `knowledge-book` | 连贯的多章读物 | 用 `chapter` 明示章首；从第二章起换页，每章正文有导语 |

在 Front Matter 设置 `template: technical-report`，或使用 `--template`。在 H2–H6 标题前用 `<!-- editorial-role: budget -->` 等明示章节角色，编辑改题名后仍有效。没指明时只对少量**完全匹配**的常见标题使用专门版式；不适用的角色保留原始通栏标题。新模板在 `templatePlan.entries[].reason` 解释采用及回退理由。

六份内部工程实稿：`examples/technical-{validation,geometry,signing}.md`、`examples/proposal-{pilot,proof,platform}.md`。额外的三章读物是 `examples/knowledge-chapters.md`。这些稿为本项目试刊新编；实测表来自 566989f 在 Windows 的真实结果，提案的投入明确为估算。它们不是外部客户的委托稿，也不宣称第三方授权或客户人工签发。未提供外部稿时，不用公开他人文书充数。

```sh
npm run --silent render -- --input examples/technical-validation.md --output dist/technical-validation.pdf
npm run --silent render -- --input examples/proposal-pilot.md --output dist/proposal-pilot.pdf
```
