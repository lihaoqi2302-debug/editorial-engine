---
title: 两套渲染环境的交付路线
subtitle: 判断准则先于发布动作
author: Editorial Engine 项目试验编写组
template: project-proposal
mode: a4
language: zh
---

## 交付物

交付两份来源不同的平台清单、对应实际像素文件和一份能复查的差异报告。只有 Windows 的报告时，标作“未执行”，而不是通过。

<!-- editorial-role: milestones -->
## 分支内的三道关

| 关口 | 生产物 | 失败时怎么处理 |
| --- | --- | --- |
| 双端运行 | 独立执行测试和渲染 | 保留失败日志 |
| 清单汇集 | 每台机器各自的 PDF 与 PNG | 不能用副本补全同一来源 |
| 像素比对 | 相同页名的统计和阈值 | 保留差异图及解释 |

<!-- editorial-role: budget -->
## 要占用的资源

需要各一套 Windows、Ubuntu 运行环境，再安排一次跨平台汇总。计划不包含云账户开通、购买服务或自动推送。

<!-- editorial-role: acceptance-criteria -->
## 放行前的判断题

两端独立成功并不等于页面一致。只有真正取得两份输出并比较后，才能登记跨平台结果。
