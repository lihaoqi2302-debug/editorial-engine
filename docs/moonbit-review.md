# MoonBit 核心实现核验

Editorial Engine 把中文 Markdown 排成 A4 文书和 16:9 演示 PDF，支持校改、生成校样和签发。MoonBit 核心在同一个代码库内运行于正常渲染、质检、校改和签发流程。

## 从源码运行

安装 Node.js 24、Typst 0.15.1 和 [MoonBit 工具链](https://www.moonbitlang.cn/download/)。Windows 和 Ubuntu 可使用相同的命令。本项目使用 MoonBit 工具链 `0.1.20261207` 验证。首次 `npm ci` 会编译 MoonBit 核心。

```sh
npm ci
npm run verify
npm run review:moonbit
```

`npm run verify` 执行 MoonBit 单元测试、TypeScript 类型检查、各入口的集成测试和 A4、Deck 质量验收。`npm run review:moonbit` 调用常规 CLI，输出到 `dist/moonbit-review/run-*/`。

| 工作流程 | 可复查的产物 |
| --- | --- |
| 渲染普通 A4 文书和知识读物 | `report.pdf`、`knowledge-book.pdf` 及模板角色 |
| 渲染宽屏演示并自动拆分过长页 | `deck.pdf`、`deck-reflow.pdf` 及续页策略 |
| 质检低分辨率配图 | `blocked-image.critic.json`，质检退出码 1，定位到第 2 页 |
| 导入稿件、按节点校改并签发 | `manuscript.md`、`edit.json`、`published.pdf` 和发布质检结果 |

同目录下的 `review.json` 记录 Git 提交、MoonBit 编译产物 SHA-256、工具版本、样张页数、质量判定和签发版本。GitHub Actions 的 `editorial-engine-validation` 构建产物包含这组结果。

## 核心源码

| 模块 | 正常流程中的职责 |
| --- | --- |
| [排版](../moonbit/layout) | A4 独立页面与书章模板编排、书章角色和图表布局、按内容推断表格列宽、演示分页和版式节奏，生成文档与幻灯片的 Typst 外层布局源码 |
| [重排](../moonbit/reflow) | 根据正文与标题实测值判定溢出，决定节点、列表项、表行与字素的续页切点 |
| [质检](../moonbit/quality) | 版面结构、A4 定位、图像分辨率、演示物理测量及整稿质量评分 |
| [修订](../moonbit/patch) | 解析 JSON Pointer，执行六种 JSON Patch 操作，任一操作异常时拒绝整组修改 |

[MoonBit API](../moonbit/api) 编译为 Node.js 可加载的 ES 模块。TypeScript 负责 Markdown 解析、文件和资产读写、结构校验、Typst 排版命令、修订归档以及 CLI 和 MCP。Typst 负责字体度量、组件绘制和 PDF 输出。渲染、质检或修改调用 MoonBit 时，构建文件缺失会提示重新编译。

可独立运行 `npm run test:moonbit`，或者运行 `moon -C moonbit test --target wasm-gc` 检查核心库的另一个编译目标。
