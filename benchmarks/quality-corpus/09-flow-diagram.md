---
title: 流程图
mode: deck
theme: swiss
---

## 处理流程

```diagram
{
  "kind": "flow",
  "nodes": ["输入", "解析", "排版", "质检"],
  "edges": [["输入", "解析"], ["解析", "排版"], ["排版", "质检"]]
}
```
