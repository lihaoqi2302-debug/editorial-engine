---
title: Windows 排版验收记录
subtitle: 实测语料 · 2026 年 12 月 8 日
author: Editorial Engine 项目试验编写组
template: technical-report
mode: a4
language: zh
---

<!-- editorial-role: summary -->
## 验证对象与结论

本次观测点是本地提交 **566989f**。测试 244 项全部通过，25 份演示稿直接通过，6 份 A4 稿中 5 份直接通过。另 1 份有意置入低分辨率图片，被正确拦截，不能算作可交付稿。这组结果只说明本次 Windows 运行，不代表 Ubuntu 或人工视觉验收。

<!-- editorial-role: methods -->
## 如何阅读证据

表 1 按原验收语料的顺序排列。页数来自实际 PDF，节点数来自最终语义树，分数是确定性检查结果。不同稿型的指标口径不同，不应仅凭分数判断客户是否接受。示意图 1 说明输入、检查和输出的关系；具体源文件及使用方法见 [Typst 文档](https://typst.app/docs/)。

![从语义输入到发布输出](assets/architecture.svg "排版引擎证据路径")

<!-- editorial-role: results -->
## 三十一份输入的运行结果

表 1：验收结果。长表可跨页，续页必须重复表头。最后一栏标示结果与对待该稿的处理方式。

| 序号 | 语料标识 | 稿型 | 页数 | 节点 | 分数 | 处理 |
| --- | --- | --- | --- | --- | --- | --- |
| 01 | 01-normal-text | deck | 1 | 2 | 100 | 通过 |
| 02 | 02-inline-emphasis | deck | 1 | 2 | 100 | 通过 |
| 03 | 03-bullet-list | deck | 1 | 2 | 100 | 通过 |
| 04 | 04-ordered-list | deck | 1 | 2 | 100 | 通过 |
| 05 | 05-table | deck | 1 | 2 | 100 | 通过 |
| 06 | 06-quote | deck | 1 | 2 | 95 | 通过 |
| 07 | 07-callout-note | deck | 1 | 2 | 95 | 通过 |
| 08 | 08-code | deck | 1 | 2 | 100 | 通过 |
| 09 | 09-flow-diagram | deck | 1 | 2 | 100 | 通过 |
| 10 | 10-flow-branches | deck | 1 | 2 | 100 | 通过 |
| 11 | 11-long-title | deck | 1 | 2 | 100 | 通过 |
| 12 | 12-exactly-120 | deck | 1 | 2 | 100 | 通过 |
| 13 | 13-svg-image | deck | 1 | 2 | 95 | 通过 |
| 14 | 14-svg-diagram | deck | 1 | 2 | 95 | 通过 |
| 15 | 15-image-caption | deck | 1 | 3 | 95 | 通过 |
| 16 | 16-dark-quote | deck | 1 | 2 | 95 | 通过 |
| 17 | 17-divider | deck | 1 | 4 | 100 | 通过 |
| 18 | 18-mixed-content | deck | 1 | 3 | 100 | 通过 |
| 19 | 19-statement | deck | 1 | 1 | 95 | 通过 |
| 20 | 20-english-code | deck | 1 | 3 | 100 | 通过 |
| 21 | 21-compact-table | deck | 1 | 2 | 100 | 通过 |
| 22 | 22-heading-list | deck | 1 | 3 | 100 | 通过 |
| 23 | 23-short-paragraphs | deck | 1 | 4 | 100 | 通过 |
| 24 | 24-local-palette | deck | 1 | 2 | 100 | 通过 |
| 25 | 25-auto-split | deck | 4 | 8 | 60 | 通过 |
| 26 | report | a4 | 3 | 17 | 100 | 通过 |
| 27 | advanced-spread | a4 | 6 | 4 | 100 | 通过 |
| 28 | consecutive-long-notes | a4 | 6 | 20 | 100 | 通过 |
| 29 | cross-page-table | a4 | 3 | 3 | 100 | 通过 |
| 30 | low-resolution-image | a4 | 2 | 1 | 75 | 按预期拦截 |
| 31 | knowledge-book | a4 | 1 | 13 | 100 | 通过 |

<!-- editorial-role: appendix -->
## 复核时保留哪些文件

锁定原稿、渲染 PDF、物理测量、逐页预览和对应版本的质检 JSON 是不同层次的证据。对低清反例，应核对被指到的是有图的那一页，而非仅检查总分不及格。对没有被拦截的稿件，也不能由此倒推出已经有人逐页确认。
