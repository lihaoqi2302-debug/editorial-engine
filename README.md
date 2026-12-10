# Editorial Engine

Editorial Engine 把本地 Markdown 排成中文 A4 长文和 16:9 静态演示 PDF。MoonBit 实现文书编排、演示重排、确定性质检和修订补丁。Typst 负责绘制和输出 PDF。

[MoonBit 核心实现与一键复现](docs/moonbit-review.md)

## 启动

安装 Node.js 24、npm、[MoonBit 工具链](https://www.moonbitlang.cn/download/)和 Typst 0.15.1。确认 `moon`、`typst` 可以从 PATH 运行。`npm ci` 会编译 MoonBit 核心。主题、中文字体和 Typst 组件随仓库提供，构建完成后可离线排版。

```sh
npm ci
npm run render:all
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
npm run --silent editorial -- publish --id editorial-demo --revision r-0002
```

校样列出正文改前改后和有变化的页面，`pages` 分别报告修改、新增和移除的页码。这些页码来自 PNG 对照。每次都渲染完整草稿，A4 前文变长导致的后文移动也会反映在差异里。签发只接受当前草稿，先检查文件摘要与阻断项。已签发的 PDF 路径可以继续引用。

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

## MCP

在仓库根目录完成 `npm ci` 后运行 `npm run --silent mcp`。保留直接渲染及热替换接口。修订项目的工具依次为 `import_editorial_project`、`patch_editorial_revision`、`show_editorial_revision` 和 `publish_editorial_revision`。使用 `status_editorial_project` 查询历史，用 `restore_editorial_revision` 生成恢复草稿。

## 验证

```sh
npm run verify
```

该命令编译并测试 MoonBit 核心，执行 TypeScript 类型检查、全量集成测试及双轨质量验收。报告写入 `.editorial/quality-deck` 和 `.editorial/quality-a4`。

[质量语料与计时口径](benchmarks/README.md) · [Markdown 语法](skills/editorial-engine/references/markdown-syntax.md)

## 许可证

本项目的原创代码和文档按 [MIT 许可证](LICENSE)发布。随仓库分发的字体和第三方组件适用各自的许可证，许可文本见 `fonts/` 和 `vendor/` 的相应目录。
