---
name: growth-diagnose
description: 对当前 24 小时赛马漏斗逐数归因，按五档矩阵给动作和条件性 L3 审批单。
---

读取 `inputs/metrics-24h.json` 的顶层 `variants` 作为当前剧本；`scenarios` 只是可切换样例，不能混用数字。再读 `creative/variants.json`，只讨论确实存在的变体。`experiment/diagnosis.json` 必须写所裁决的 `variantId`、原始 `variants` 指标行、`action` 与 `riskLevel`。指标键为 `retention3s`、`completionRate`、`cpl`、`spend`、`leads`；每一项逐数照抄原始行，不四舍五入、不补未给出的指标。

按 `knowledge/growth-playbook.md` 的五档顺序裁决：先止损，再弱首屏，再中段拖沓，再潜力爆款放量，余下增强 CTA。`mutate-hook`、`trim-middle`、`boost-cta`、`stop-loss` 都是 L2；加预算超过 100 元、超过 500 元的扩量或跨店铺开要用 `scale-l3` 与 L3。给出可复核的阈值证据和下一步，但不执行真实投放。

只有 `action: scale-l3` 时，额外写 `approvals/approval-card.json`。内容含 `title`、`riskLevel: L3`、`triggerEvidence`、`impactScope`、`stopLossRule`、`rollbackPlan`，以及可改参 `paramDiff`：例如 `{ "field": "dailyBudgetCny", "label": "日预算", "before": {"dailyBudgetCny": 100}, "after": {"dailyBudgetCny": 1000}, "min": 100, "max": 2000, "unit": "元" }`。前后对象都要有明确数值，范围要能容纳审批人调低预算。审批卡只提出方案，最终以平台人工关口为准。
