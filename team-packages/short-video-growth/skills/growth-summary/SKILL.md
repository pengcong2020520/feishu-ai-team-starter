---
name: growth-summary
description: 将原始 24 小时漏斗、诊断和人工审批决定写成可复核的增长复盘。
---

读取 `inputs/metrics-24h.json` 当前剧本、`experiment/diagnosis.json`、三组变体和已存在的 `context/last-approval-decision.json`。在 `experiment/growth-report.md` 先给当前结论，再列数据口径与每条变体的原始数值，解释五档矩阵命中哪一行。将事实、判断、待验证项分开；模拟数据显著标注为演示。

如已通过 L3 改参，引用审批记录的 `before`、`after`、原因和操作者，明确原提案与最终生效数值；没有真实审批决定时不能写“已批准”或“已投放”。止损分支写停止条件，普通变体分支写下一次试验变量。末尾写下一轮观察指标、止损线与回滚动作。

文档结构、来源和取舍见 `references/document-profile.md`。不要增加未经输入证明的播放量、转化率、营业额或平台账单。
