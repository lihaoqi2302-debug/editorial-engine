---
title: 高级 A4 版面样张
subtitle: layout 围栏 → 高级 AST → Typst 原语
author: Editorial Engine
mode: a4
theme: paper
language: zh
---

```layout
{
  "type": "feature-spread",
  "kicker": "VISUAL ESSAY / 01",
  "title": "让图像与论证拥有不同的阅读速度",
  "body": [
    {
      "type": "text",
      "text": "窄栏保留连续论证，宽栏用固定容器承载图像。非对称不是随意分割，而是让信息权重直接决定版面比例。第一屏由文字建立问题，第二屏交换图文位置，用同一组视觉证据继续叙事。"
    }
  ],
  "continuation": [
    {
      "type": "text",
      "text": "跨页不是重复模板。第二页把视觉证据移到阅读入口，同时保留独立的续写标题与正文。图像始终服从 211 mm 高的固定容器；裁剪不会改变文本栏宽或推动分页。"
    }
  ],
  "continuationTitle": "同一组证据，另一种阅读入口",
  "image": {
    "src": "assets/architecture.svg",
    "alt": "系统架构示意",
    "fit": "cover",
    "caption": "本地 SVG · cover 模式 · 0.75 pt 暖灰边框"
  }
}
```

```layout
{
  "type": "thesis-page",
  "statement": [{ "type": "text", "text": "真正的高级感，不来自装饰，而来自可执行的约束。" }],
  "kicker": "CORE THESIS / 03",
  "title": "设计的价值，在于减少每一次决策的不确定性",
  "support": [
    { "type": "text", "text": "统一字体、比例、留白与图片几何，让内容可以变化，版面秩序保持稳定。" }
  ],
  "attribution": "Editorial Engine · Layout Contract",
  "number": "03"
}
```

```layout
{
  "type": "cross-grid",
  "cells": [
    {
      "kind": "article",
      "label": "01 / GRID",
      "title": "语义先于样式",
      "body": [{ "type": "text", "text": "标题、正文与图解先成为结构，再映射为视觉原语。四象限共享同一套栅格与阅读节奏。" }]
    },
    {
      "kind": "image",
      "src": "assets/architecture.svg",
      "fit": "contain",
      "caption": "contain：完整保留图像，空余区域允许留白"
    },
    {
      "kind": "image",
      "src": "assets/architecture.svg",
      "fit": "cover",
      "alignX": "right",
      "caption": "cover：填满并裁切，alignX 控制裁切重心"
    },
    {
      "kind": "article",
      "label": "04 / OUTPUT",
      "title": "确定性落版",
      "body": [{ "type": "text", "text": "四象限由一条连续十字轴组织，图文混排不会改变列宽、行高或页高。" }]
    }
  ]
}
```

```layout
{
  "type": "advanced-image",
  "src": "assets/architecture.svg",
  "height": "120mm",
  "fit": "contain",
  "alt": "高级图片容器",
  "caption": "advanced-image · contain · 固定容器 120 mm"
}
```
