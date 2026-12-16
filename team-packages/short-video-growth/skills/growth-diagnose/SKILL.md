---
name: growth-diagnose
description: 对当前 24 小时赛马漏斗逐数归因，按五档矩阵给动作和条件性 L3 审批单。
---

读取 `inputs/metrics-24h.json` 的顶层 `variants` 作为当前剧本；`scenarios` 只是可切换样例，不能混用数字。再读 `creative/variants.json`，只讨论确实存在的变体。`experiment/diagnosis.json` 必须写所裁决的 `variantId`、原始 `variants` 指标行、`action` 与 `riskLevel`。指标键为 `retention3s`、`completionRate`、`cpl`、`spend`、`leads`；每一项逐数照抄原始行，不四舍五入、不补未给出的指标。

按 `knowledge/growth-playbook.md` 的五档顺序裁决：先止损，再弱首屏，再中段拖沓，再潜力爆款放量，余下增强 CTA。`mutate-hook`、`trim-middle`、`boost-cta`、`stop-loss` 都是 L2；加预算超过 100 元、超过 500 元的扩量或跨店铺开要用 `scale-l3` 与 L3。给出可复核的阈值证据和下一步，但不执行真实投放。

## 放量提案

仅在 `action: scale-l3` 时按顺序写两份文件。

1. 先写 `experiment/diagnosis.json`。加预算时，在顶层给出原预算 `currentBudgetCny` 和提议预算 `proposedBudgetCny`。可选的 `budgetDeltaCny` 必须等于提议预算减原预算。跨店时标明 `multiStore: true`，仅扩店不调预算时可省略预算字段。
2. 再写 `approvals/approval-card.json`。写明 `title`、`riskLevel: L3`、`triggerEvidence`、`impactScope`、`stopLossRule`、`rollbackPlan` 和可改参的 `paramDiff`。预算变更时，`before`、`after` 逐项对应诊断中的原预算和提议预算，以元为单位填写数字。可改范围须包含提议值，并允许审批人调低。

内置模拟剧本可用下表中的试点提案。真实项目使用项目提供的预算，缺少时先问负责人。指标里的 `spend` 是实际花费，不能当作预算。

| 文件 | 预算示例 |
| --- | --- |
| 诊断顶层 | `{"currentBudgetCny":100,"proposedBudgetCny":1000,"budgetDeltaCny":900}` |
| 审批单的 `paramDiff` | `{"field":"dailyBudgetCny","label":"日预算","before":{"dailyBudgetCny":100},"after":{"dailyBudgetCny":1000},"min":100,"max":2000,"unit":"元"}` |

审批单只记录原提案。审批人改参后保留这两份文件，复盘采用人工关口记录的最终决定。
