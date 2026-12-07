# Markdown 语法与 AST 契约

本文件只记录 `packages/layout-engine/src/markdown.ts` 与 `packages/semantic-schema/src/schema.ts` 实际实现的能力。解析器基于 markdown-it 15，`html: true`（读取约定标记、丢弃普通注释、识别 `<br>`，并拒绝其余原始 HTML）、`linkify: true`、`typographer: false`、`breaks: false`。

## 解析入口与稳定 ID

- `parseMarkdown(markdown, { id?, mode?, theme?, title?, author? })` 返回 `EditorialDocument`。
- 文档字段：`id`、`title`、`subtitle`、`author`、`mode`（`a4`/`deck`）、`theme`（`paper`/`swiss`/`dark`）、`language`（两或三字母的 ISO 639 码，默认 `zh`，会传给排版器）、`children`。
- 文档 `id` 缺省为 `doc-<Markdown 的 sha256 前 12 位>`。
- 节点 ID 为 `<type>-<语义内容 sha256 前 12 位>`，内容相同才加 `-2` 后缀；插入无关内容不会改变已有节点 ID。列表项内嵌套的块同样有节点 ID。
- 控制字符（U+0000–U+001F 中除制表、换行外的字符，以及 U+007F–U+009F）会被拒绝并报告行号：Typst 无法渲染它们，只会把 `\f`、`\u0007` 这样的转义印成可见文字。
- 文档开头的 H1 是标题的回退来源，见「标题」。

## Front matter

文件第一行必须是 `---`。结束行是单独的 `---`、`...` 或三个以上连字符。只解析 `key: value` 形式的字符串。

```markdown
---
title: 高审美文书素材库
subtitle: A4 出版级样张
author: Editorial Engine
mode: a4
theme: paper
language: zh
---
```

- `mode` 只能是 `a4` 或 `deck`；`theme` 只能是 `paper`、`swiss`、`dark`；`language` 必须是 ISO 639 码（`zh-CN` 这样的区域标记会取主语言 `zh`，`english` 会报错）。
- 未知键会被忽略；值两端的单/双引号会被去掉。
- 空的 `title:` 不算标题，会落到下一级来源。
- 标题优先级：解析参数 `title` > front matter `title` > 开头的 H1 > `未命名文档`。
- front matter 的第一行非空内容必须是 `键: 值`。正文如果恰好以 `---` 开头、后面接的是普通文字，它被当作分隔线，不会把第一节的正文吞掉。

## 行内语法

| 语法 | AST run | 说明 |
| --- | --- | --- |
| `普通文字` | `text` | 软换行变成空格；两个宽字符（汉字、全角标点）之间的软换行不产生空格 |
| `**粗体**` | `strong` | 内部格式被压平为纯文本 |
| `*斜体*` | `emphasis` | 内部格式被压平为纯文本 |
| `` `code` `` | `code` | 行内代码 |
| `[文字](https://example.com)` | `link` | 保留 `href`，文字被压平 |
| `![替代文本](assets/a.svg)` | `image` | 只有单独的图片段落会成为 `image` 节点 |
| 行尾两个空格或反斜杠 + 换行 | `text` 中的 `\n` | hardbreak |
| `<br>` | `text` 中的 `\n` | 等同于硬换行 |

- 相邻的 run 之间不插入空格：源文里有的空格在 `text` run 内，没有的就是没有。
- `~~删除线~~` 不解析，`~~` 标记原样保留为普通文字。
- 普通 HTML 注释会被丢弃。单独成段的 `<!-- pagebreak -->`（也接受 `page-break`、`page break`、`newpage`、`new page`）生成 `pagebreak` 节点，从新的一页继续；Deck 文档和列表项内不允许，会报错。
- 其余原始 HTML（如 `<div>`、`<b>`）会报 `Raw HTML is not supported (行号)`，不会被当作普通文字印出来；要展示标签请用代码跨度或代码块。
- 裸 URL 会被 `linkify` 转成 link run，但离线编译不会访问链接。
- 脚注语法不受支持：`x[^1]` 与 `[^1]: 说明` 会被解析成指向 `说明` 的链接，请不要使用。

## 块级语法

### 标题

```markdown
# 一级标题
## 二级标题
###### 六级标题
```

- 支持 `depth` 1–6。
- 文档开头的 H1：没有更高优先级的标题时，它成为文档标题；A4 文档里它随后显示在封面上，因此从正文中移除。front matter 已有 `title` 时，开头 H1 只有在与 `title` 文字相同时才移除（否则它会成为封面之后的第一节）。Deck 没有封面，开头的 H1 保留为第一张幻灯片，同时仍作为标题回退值。
- 文档中间的 H1 永远是普通章节标题，不会被拿去当标题。
- Deck 中 H1/H2 都会开启新幻灯片。
- `文字` 下一行写 `---` 会变成二级标题，而不是分隔线。

#### 知识读物的章节角色

在 A4 稿件的顶层 H2–H6 前单独写一行 `editorial-role` 注释。行内或引用块内的注释按普通注释处理。标记保存为标题的 `sectionRole` 字段，知识读物模板用它决定排法，PDF 保留原题名。未标注的标题仍按已有的常用名称匹配。

```markdown
<!-- editorial-role: deliverable -->
## 最终应提交什么

一份简明的交接记录。

<!-- editorial-role: acceptance-criteria -->
## 如何判定完成

接班人能找到原始证据。
```

- `actions` 用于该节的行动清单，列表可以使用无序项目符号。
- `deliverable` 和 `acceptance-criteria` 对应产出和完成标准。标题简短、同级相邻且各含一段短文时可排为双栏，其余情况按源顺序排在正文中。
- 角色名写错，或注释后没有对应的顶层 A4 小节标题时，解析会提示行号。

### 段落

连续文本段落之间用空行分隔；段内软换行变空格，但两个宽字符（汉字、全角标点、中文省略号与引号）之间的软换行不产生空格。

### 列表

```markdown
- 无序一
  - 嵌套子项
    - 第三层

  列表项的第二段

  ```ts
  列表项内的代码块
  ```

  > 列表项内的引用
- 无序二

3. 第三项
4. 第四项
```

- 有序列表 `start > 1` 会写入 `list.start`，Typst 使用 `enum(start: ...)`。
- 列表项有两种形状：没有嵌套内容的项是 `InlineRun[]`（原有形状，节点 ID 不变）；带嵌套内容的项是 `{ runs, blocks }`，`runs` 是该项的第一段，`blocks` 是随后的块：子列表、后续段落、代码块、引用、表格。
- 嵌套内容按源顺序渲染在该项的项目符号之下，多级嵌套不限层数。
- 列表项内不允许边注容器、`layout` 块和 `<!-- pagebreak -->`，会报错。
- 边注容器内的列表是例外，见「边注容器」。
- item 内支持粗体、斜体、行内代码、链接与行内图片。

### 表格（GFM）

```markdown
| 名称 | 数值 |
| --- | --- |
| 甲 | 1 |
| 乙 | 2 |
```

- 必须有表头行与分隔行；表头进入 `headers`，数据行进入 `rows`。
- 对齐标记（`:--`、`--:`）会被忽略；单元格内格式被压平为纯文本。
- 普通 A4 表格按表头和单元格内容推断默认列宽，再按实际字体和可用宽度验证窄列能否容纳文字。各列内容相近或窄列放不下时采用等宽。通过 AST 设置 `table.widths` 可指定相对列宽，优先使用该值。

### 引用与署名

```markdown
> 真正的高级感来自约束。  
> — 编辑准则
```

- 署名必须位于同一段落第一行的硬换行之后，模式为 `— 名字`、`-- 名字` 或 `By 名字`；行尾两个空格或反斜杠都可以。软换行之后的不算。
- 识别到署名时，`runs` 会被压成单条纯文本，`attribution` 保存署名。
- 引用内的多个段落和列表项各占一行（硬换行），不会粘连成一段。
- 引用内只能有文字、列表和其他引用；代码块、表格、边注容器会报错。

### 代码

````markdown
```ts
const value = 1;
```
````

- 任意语言的围栏代码生成 `code` 节点并保留 `lang`；缩进代码块生成无 `lang` 的 `code`。
- 末尾一个换行会被去掉。
- `diagram` 与 `layout` 是保留语言，见下文。

### 分隔线

```markdown
---
```

- `---`、`***`、`___` 都会生成 `divider` 节点，渲染为一条细分隔线，不产生分页。
- 段落正下方写 `---` 会触发 setext 标题，不会成为分隔线。

## 图片

```markdown
![双轨架构示意](assets/architecture.svg)
```

- 单独占一个段落的图片生成 `image` 节点；与文字混排时生成 `paragraph` 内的 `image` run。
- 必须是本地路径；渲染器拒绝 `scheme://` 远程资源，并要求资源位于 `assetRoot` 与项目根内。
- Markdown 无法设置宽度，`image.width` 只能通过 AST 设置；默认宽度：独占图片 `88%`，行内图片 `80%`。
- 独占图片与边注内图片的 Markdown title 都会成为 `caption`：`![替代文本](assets/a.svg "图注")`。

## diagram 围栏

````markdown
```diagram
{
  "kind": "flow",
  "title": "双轨架构",
  "nodes": ["输入", "解析", "PDF"],
  "edges": [["输入", "解析"], ["解析", "PDF"]],
  "caption": "所有排版决策在语义层完成。"
}
```
````

- JSON 必须是对象；非法 JSON 直接报错；未知字段被丢弃；`kind` 缺省为 `flow`。
- 通用可选字段：`title`、`caption`。
- A4 与 Deck 下，非 flow 的结构化图解都放在 `120mm` 高、`contain` 的容器里；flow 在 Deck 下使用紧凑渲染器，在 A4 下按层级分层排布。
- 图中文字按估算宽度换行，超出部分以 `…` 截尾；但 `bars` 与 `kpi` 的数值是数据，只会缩小字号，绝不截断。

| kind | 必填字段 | 约束与说明 |
| --- | --- | --- |
| `flow` | `nodes` | `edges` 可选，元素为 `[from, to]`；节点名必须唯一且非空，边引用的节点必须存在；A4 分层渲染最多 200 个节点、500 条边，Deck 紧凑渲染最多 16 个节点 |
| `cetz` | `nodes` | `edges` 可选；单行横向排布，方框宽度随节点名；节点最多 12 个，总宽不得超过 16.5 cm 的正文栏，边只能从前往后指（回边、自环会报错，请改用 `flow`） |
| `svg` | `src` | 直接引用本地 SVG |
| `architecture` | `layers` | `[{ "label": "...", "items": ["..."] }]`，1–6 层，每层 1–8 项 |
| `timeline` | `events` | `[{ "date": "...", "label": "...", "description"?: "..." }]`，1–8 项；首尾事件文字向外对齐，避免被画布边缘裁掉 |
| `steps` | `items` | 字符串或 `{ "label": "...", "description"?: "..." }`，1–6 项 |
| `bars` | `labels`、`values` | 长度必须相等，1–24 项；可选 `unit` |
| `kpi` | `metrics` | `[{ "label": "...", "value": 90, "unit"?: "%", "note"?: "..." }]`，1–6 项 |

````markdown
```diagram
{"kind":"bars","labels":["解析","编译"],"values":[42,168],"unit":"毫秒"}
```
````

## :::marginalia 边注容器

```markdown
:::marginalia label="01 / 证据" note="边注支持 **富文本** 与 `code`。"
主栏第一段。

- 主栏列表
- 第二项

| 名称 | 数值 |
| --- | --- |
| 甲 | 1 |

![边注图](assets/brand-mark.svg "图注进入 caption")
:::
```

- 开头行必须匹配 `:::marginalia`，后面只允许 `note` 与 `label` 两个属性；值可加引号。
- `note` 必填且非空；`label` 可选但不可为空；其他属性会报 `Invalid marginalia attributes`。
- 结束行是单独的 `:::`；未闭合会报 `Unclosed marginalia container`。
- 正文按源顺序支持四种块：`paragraph`、`list`（保留有序 `start`）、`table`、`image`。
- 边注内嵌套列表不会丢弃，会压平并追加到所属 item 文本。
- 边注正文不支持标题、代码块、引用、分隔线与嵌套边注；空正文会报错。
- `note` 是行内 Markdown（粗体、斜体、代码、链接、图片）；正文与 note 共用同一条注栏。
- A4 渲染为 34 mm 注栏 + 7 mm 栏距的双列网格；Deck 退化为正文之后的全宽提示块。

## layout 围栏（高级 A4 版面）

````markdown
```layout
{
  "type": "advanced-image",
  "src": "assets/architecture.svg",
  "height": "120mm",
  "fit": "contain",
  "caption": "固定容器 120 mm"
}
```
````

- JSON 必须是对象；`type` 只能是 `advanced-image`、`feature-spread`、`thesis-page`、`cross-grid`；非法类型报 `Layout type must be one of ...`。
- 只支持 A4；在 Deck 文档中解析可以通过，但渲染会报 `only supported in a4 documents`。
- 渲染时每个高级节点前后各加一个 `#pagebreak(weak: true)`：节点从新页开始，后续内容另起一页。
- 长度字段格式为数字 + `% | mm | cm | pt`；未知字段被丢弃。
- 节点 ID 自动生成为 `<type>-<hash>`（如 `advanced-image-<hash>`），无法从 Markdown 指定。

### advanced-image

| 字段 | 必填 | 默认 | 取值 |
| --- | --- | --- | --- |
| `src` | 是 | — | 本地资源路径 |
| `height` | 是 | — | 长度 |
| `width` | 否 | `100%` | 长度 |
| `fit` | 否 | `cover` | `cover`/`contain`/`stretch` |
| `alignX` | 否 | `center` | `left`/`center`/`right` |
| `alignY` | 否 | `center` | `top`/`center`/`bottom` |
| `caption` | 否 | — | 字符串 |
| `alt` | 否 | `""` | 字符串 |
| `border` | 否 | `true` | `false` 关闭细边框 |

### feature-spread

````markdown
```layout
{
  "type": "feature-spread",
  "kicker": "VISUAL ESSAY / 01",
  "title": "图像与论证拥有不同的阅读速度",
  "body": [{ "type": "text", "text": "窄栏保留连续论证。" }],
  "continuation": [{ "type": "text", "text": "续页正文。" }],
  "continuationTitle": "另一种阅读入口",
  "image": { "src": "assets/architecture.svg", "fit": "cover", "caption": "图注" }
}
```
````

- 必填：`kicker`、`title`、`body`、`image.src`。
- 可选：`continuation`、`continuationTitle`、`image.fit`（默认 `cover`）、`image.caption`、`image.alt`、`imageRatio`（`0<r<1`，默认 `0.58`）、`gap`（默认 `10mm`）、`height`（默认 `211mm`）。
- 提供 `continuation` 时可在同一节点内形成跨页续写。

### thesis-page

````markdown
```layout
{
  "type": "thesis-page",
  "statement": [{ "type": "text", "text": "高级感来自可执行的约束。" }],
  "kicker": "CORE THESIS / 03",
  "title": "减少每一次决策的不确定性",
  "support": [{ "type": "text", "text": "统一字体与比例。" }],
  "attribution": "Editorial Engine",
  "number": "03"
}
```
````

- 必填：`statement`。
- 可选：`kicker`（默认 `CORE THESIS`）、`title`、`support`、`attribution`、`number`、`height`（默认 `211mm`）。

### cross-grid

````markdown
```layout
{
  "type": "cross-grid",
  "cells": [
    { "kind": "article", "label": "01", "title": "语义先于样式", "body": [{ "type": "text", "text": "..." }] },
    { "kind": "image", "src": "assets/architecture.svg", "fit": "contain" },
    { "kind": "image", "src": "assets/architecture.svg", "fit": "cover", "alignX": "right" },
    { "kind": "article", "label": "04", "title": "确定性落版", "body": [{ "type": "text", "text": "..." }] }
  ]
}
```
````

- `cells` 必须恰好 4 个，按行优先排列；可选 `height`（默认 `211mm`）、`gutter`（默认 `8mm`）、`rowRatio`（默认 `1`）。
- article cell 必填 `label`、`title`、`body`；image cell 必填 `src`。
- image cell 可选 `alt`、`height`（缺省按行高计算）、`fit`（默认 `cover`）、`alignX`/`alignY`（默认 `center`）、`caption`、`border`。
- `height`、`gutter` 在渲染层只接受 `mm | cm | pt`；写成 `%` 会在渲染时报错。

## 只存在于 AST 的节点

- `callout`：渲染为 `editorial-callout`，没有 Markdown 语法（`pagebreak` 现可由 `<!-- pagebreak -->` 生成）。
- `table.widths`、`image.width` 只能通过 AST 设置。

## 明确不支持

- 原始 HTML（除注释与 `<br>` 外一律报错）、删除线格式、任务列表、脚注、`:::` callout 容器。
- 粗体、斜体、链接内部再嵌套格式：内部会被压平成纯文本，例如 `**见 [文档](https://x)**` 里的链接会失去 `href`。
- 引用内的代码块、表格与边注容器；边注容器内的标题、代码块与引用。
- 用 `{width=...}`、`{caption=...}` 等属性语法修改图片。
- 表格对齐、表头单元格格式、列宽（Markdown 层）。
- 远程图片或任何网络资源。

## 最小完整示例

````markdown
---
title: 示例报告
mode: a4
theme: paper
---

## 第一节

正文包含 **粗体**、`code` 与 [链接](https://example.com)。

3. 第三项
4. 第四项

| 名称 | 数值 |
| --- | --- |
| 甲 | 1 |

> 引文  
> — 作者

![架构](assets/architecture.svg)

```diagram
{"kind":"steps","items":["解析","编译","质检"]}
```
````
