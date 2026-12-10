---
name: variant-generate
description: 生成三条去重创意变体与自包含 9:16 竖屏分镜 HTML 模拟器。
---

本步使用 SDK 执行。读 `blueprint/blueprint.json`、`qc/qc-report.json`、`inputs/store-profile.json`，只用通过的四镜做创意。先逐条拟定三种首屏钩子（问题、反差、邻里场景可各一条），按城市、商圈与周边小区变化表达，不编造素材里没有的画面或报价。

在 `creative/variants.json` 写 `status` 和至少三条 `variants`。每条含唯一 `variantId`、`storeName` 或 `city`、`hookType`、`hookText`、1–8 条 `captionLines`、`ctaText`、`dedupSeed`。种子是 `{crop,zoom,transition,lut,coverFrame}` 五字段，三条指纹必须不同；不要只换一个 ID 却复用同一组剪辑参数。每条字幕最多两行、每行最多 28 字。先检索团队合规页的禁语，碰到禁语时 `status` 写 `blocked` 并在 `blockedReasons` 明确列出词项；修正并复核后才能写 `ready`。

同时交付 `creative/variants-preview.html`，包括 `blocked` 状态也需写文件。它必须是完整单文件 HTML：内联 CSS/JS，不用外部脚本、字体、图片、样式或网络请求。画面为居中的 9:16 手机框，四段分镜按蓝图顺序呈现；用虚线标出 `safe-area`，字幕放安全区内，字大、黑白高对比并有不透明底色。顶部做三个可点击的变体 Tab，切换时同步更新手机画面、钩子、字幕、CTA；旁边提供三条 `dedupSeed` 的五字段对比面板，当前变体醒目标记。动态文案用 `textContent` 填入，不将输入字符串直接解释为 HTML。预览中出现所有 `variantId`，文案与 JSON 一致。可用 CSS 抽象图形模拟画面，须标注“结构化分镜演示，非真实视频”。

若 `blocked`，预览以醒目状态说明命中词并避免把该词做成可发布字幕；下一轮覆盖原文件修正。若 `ready`，预览应能在隔离预览端口 `/p/<projectId>/artifact/variants-preview` 打开；最终以平台校验结果为准。
