# VLM 两轮收敛统计

`packages/critic/src/convergence.ts` 提供与具体模型、语料格式和修复策略解耦的 `runVlmConvergence`。
它只编排注入函数，**不会自行选择端点，也不会把 mock 结果标记为真实 VLM 实测**。

## 判定与输出

每个语料项最多执行两次 `render` 和 VLM 评审：

1. 第一次使用 `initialVlm`。
2. 未收敛时调用一次 `repair`，重新 `render`，再使用 `secondVlm`。
3. 某一轮只有同时满足以下条件才收敛：`structure.errors.length === 0`、`vlm.score >= 90`、不存在 `severity === "high"` 的 issue。
4. 第一轮已收敛则跳过 repair 和第二轮。

输出包含 `convergedCount / corpusSize` 形式的 `convergenceRate`（0 到 1），以及逐例 `id`、`attempts`、`converged`、`reasons`。
`reasons` 表示最终失败原因，而不是历史原因累加；成功时为空。渲染、VLM 或 repair 抛错时，该例不收敛，记录阶段原因和错误信息，但继续统计后续语料。

`status: "complete"` 只表示注入工作流执行完毕；`execution: "injected"` 明确说明调用来自注入函数。调用方必须根据实际注入实现标注真实实测或 mock，不能仅凭这个状态宣称真实 VLM 已运行。

## Mock 验证（不是实测）

```powershell
node --experimental-strip-types --test packages/critic/test/convergence.test.ts
```

测试覆盖首轮收敛、修复后第二轮收敛、两轮未收敛、严格阈值、阶段异常及空语料。测试证明的是统计与编排逻辑，不提供真实模型质量、端点可用性或出版就绪证据。

## 注入真实 Editorial Engine 工作流

通用入口可这样连接现有函数。`render` 返回渲染结果及结构报告；`repair` 返回下一轮使用的语料项。以下 `applyReviewedRepair` 是**调用方必须实现的领域修复策略**，仓库没有默认自动修复器，不能用恒等函数冒充有效修复。

```ts
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseMarkdown, renderMarkdownAsync } from "@editorial/layout-engine";
import { criticDocument } from "@editorial/critic";
import { runVlmCritic } from "../../packages/critic/src/vlm.ts";
import { runVlmConvergence } from "../../packages/critic/src/convergence.ts";

const root = process.cwd();
const corpus = ["benchmarks/corpus/a4-20.md", "benchmarks/corpus/deck-20.md"]
  .map((path) => ({ id: path, path, markdown: readFileSync(path, "utf8") }));
const config = {
  baseUrl: process.env.VLM_BASE_URL!, // 例如 https://provider.example/v1，不带 /chat/completions
  model: process.env.VLM_MODEL!,
  apiKey: process.env.VLM_API_KEY,
};
const vlm = (rendered: Awaited<ReturnType<typeof renderMarkdownAsync>>, document: ReturnType<typeof parseMarkdown>) =>
  // The gate checks the previews against the page count read from the PDF: they must be one
  // complete set, numbered and ordered, or no request is made.
  runVlmCritic(document, rendered.previewPaths, { ...config, expectedPageCount: rendered.pageCount });

const report = await runVlmConvergence({
  corpus,
  getId: (item) => item.id,
  render: async (item, { attempt }) => {
    const parsed = parseMarkdown(item.markdown, { id: `${item.id}-attempt-${attempt}` });
    const output = `dist/vlm-convergence/${item.id}-attempt-${attempt}.pdf`;
    // 异步入口：Deck 的物理测高与编译并发执行；preview: true 才会产出逐页 PNG 供 VLM 读取。
    const rendered = await renderMarkdownAsync(item.markdown, { id: parsed.id }, {
      root,
      output: resolve(root, output),
      preview: true,
    });
    // 与产品路径一致：critic 判的是拆页后的最终文档，而不是解析结果。
    const document = rendered.renderedDocument;
    const structure = criticDocument(document, {
      root,
      pdfPath: rendered.pdfPath,
      ...(rendered.deckMeasurements ? {
        deckMeasurements: {
          version: 1,
          source: "typst-context-measure",
          protocol: "eval",
          unit: "pt",
          minWhitespaceRatio: 0.45,
          measurementDurationMs: rendered.measurementDurationMs,
          slides: rendered.deckMeasurements,
        },
      } : {}),
    });
    return { rendered: { rendered, document }, structure };
  },
  initialVlm: ({ rendered, document }) => vlm(rendered, document),
  repair: async ({ item, structure, vlm }) => ({
    ...item,
    markdown: await applyReviewedRepair(item.markdown, structure, vlm),
  }),
  secondVlm: ({ rendered, document }) => vlm(rendered, document),
});
console.log(JSON.stringify({ ...report, execution: "real-vlm" }, null, 2));
```

实际适配时应复用统一的语料/文档类型，避免示例中为突出适配边界而省略的严格类型。示例走异步入口 `renderMarkdownAsync` 并读 `rendered.renderedDocument`，与 CLI / MCP / quality / bench 的产品路径一致：Deck 自动拆页后预览覆盖 `1..pageCount`，VLM 才能拿到每一页 PNG。Deck 的 `minWhitespaceRatio` 应与项目当前基准口径一致。若修复策略调用生成模型，其提示词、模型、版本与人工审核过程也应随报告保存。

## 真实端点配置

使用现有 OpenAI 兼容 `runVlmCritic` 时，需要：

| 变量 | 要求 |
| --- | --- |
| `VLM_BASE_URL` | 必需；服务前缀，工具会追加 `/chat/completions` |
| `VLM_MODEL` | 必需；支持图像输入的实际模型名 |
| `VLM_API_KEY` | 取决于服务；需要鉴权时设置 |
| `VLM_MAX_PAGES` | 可选；调用方传给 `VlmConfig.maxPages`，默认 12 页 |

这些变量名属于本示例脚本。MCP 服务读取的是带前缀的 `EDITORIAL_VLM_BASE_URL`、`EDITORIAL_VLM_MODEL`、`EDITORIAL_VLM_API_KEY`、`EDITORIAL_VLM_MAX_PAGES`，两者互不通用。无论哪条路径，文档标题都不会进入发给 VLM 的指令。

示例（请替换占位值，不要把密钥写入源码或报告）：

```powershell
$env:VLM_BASE_URL = "https://your-provider.example/v1"
$env:VLM_MODEL = "your-vision-model"
$env:VLM_API_KEY = "your-secret"
```

当前 `convergence.ts` 不读取环境变量，也不发起网络请求。真实运行入口由调用方注入上述 `runVlmCritic`，并自行落盘真实报告。该独立实现未修改现有 `vlm.ts`、server 或 config，也未新增默认 CLI。

本次实际检查了 `VLM_BASE_URL`、`VLM_MODEL`、`VLM_API_KEY` 以及常见 OpenAI/Azure/Anthropic/Google 变量的**是否存在**，未读取或输出密钥内容。环境缺少真实端点配置，因此没有调用真实模型，报告为：

`.editorial/agent-output/vlm-convergence.json`

其顶层 `status` 为 `"not-run"`，收敛率与逐例统计为 `null`，原因字段记录缺失配置。该文件不是 0% 收敛，也不是 mock 通过或真实失败。

## 限制

- 两轮上限包含初始评审与修复后的复审，不包含 repair 内部的额外模型调用。
- 注入函数按语料顺序执行；当前实现不做并发、重试、缓存、超时或成本统计。
- VLM score 是模型评审结果，不等同于可复现的确定性结构分数。
- 默认 `maxPages` 为 12 时，长文档没有被评审的页面不在 VLM 统计覆盖范围内。
- 真实运行需要可用渲染链、预览图、端点和明确的修复策略；仅有密钥不代表模型支持视觉输入。
- 未配置环境时只生成 `not-run` 报告，不生成成功统计。
