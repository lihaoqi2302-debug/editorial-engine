---
title: 图框裁切校样
---

## 检查条件

下一张图框故意设为 260 mm，超过 A4 的 210 mm 宽度。校样应标注图框节点并拒绝签发。将宽度改为 125 mm 后不应再报裁切。

```layout
{"type":"advanced-image","src":"assets/architecture.svg","width":"260mm","height":"40mm","fit":"contain","caption":"FRAMEPAGE：超宽图框测试。"}
```
