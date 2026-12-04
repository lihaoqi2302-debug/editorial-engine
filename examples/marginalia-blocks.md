---
title: 边注内的结构化内容
subtitle: 列表、表格与图像 · P1-8
author: Editorial Engine / Marginalia P1
mode: a4
theme: paper
language: zh
---

## 结构化边注

:::marginalia label="01 / 结构化正文" note="边注正文现在是按顺序排列的块：段落、列表、表格与图像共享同一条 34 mm 注栏与同一套锚点生命周期。**note** 仍是唯一的必填属性，label 只负责导航。"
主栏可以容纳段落、列表、表格与图像，顺序与 Markdown 源完全一致。下面的清单用于检查有序列表的起始编号与无序列表的标记。

- 段落保持原有的行内样式。
- 列表保留 **粗体** 与 `行内代码`。
- 图像默认占主栏宽度的 88%。

从第三条开始的有序列表应当在 PDF 中以 3、4、5 编号：

3. 解析块级 token。
4. 生成 Typst 内容序列。
5. 离线编译并校验分页。

| 块类型 | 渲染结果 |
| --- | --- |
| list | list / enum |
| table | editorial-table |
| image | figure(image(...)) |

![边注图像](assets/brand-mark.svg "边注内的图像默认使用 88% 栏宽")
:::
