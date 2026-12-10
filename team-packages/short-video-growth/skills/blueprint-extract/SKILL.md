---
name: blueprint-extract
description: 将对标脚本摘要与门店资料转成四镜结构化蓝图和现场拍摄清单。
---

先读 `inputs/benchmark-samples.json`、`inputs/store-profile.json` 与任务目标。对标数据仅为脚本摘要；标出借鉴的开场、转折、CTA，不补造播放量或真实画面。选一套首发母版，在 `blueprint/blueprint.json` 写 `blueprintId`、`track`、`status`（`draft`、`active`、`champion`、`retired` 之一）、`hookPatterns` 与恰好四个 `slots`。每槽用唯一 `slotIndex` 1–4，写正数 `durationSec`、非空 `shotType`、能现场照做的 `instruction`；可以补 `sourceSampleIds`、`audience` 与 `claimBoundary`。

同步写 `blueprint/shot-checklist.md`。每镜都有独立标题和至少一条打卡项，包含主体、景别、拍法、可见证据和补拍判断。清单不替代肖像授权检查，不把对标话术直接当成自身可证实承诺。写作结构、读者和来源取舍见 `references/document-profile.md`。

交付前检查四镜编号与 JSON 一致，所有动作具体，没有占位项。只有收到用户确认后，后续角色才能按蓝图质检。
