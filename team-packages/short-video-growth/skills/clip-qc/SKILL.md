---
name: clip-qc
description: 对结构化四镜原料做授权与逐槽质量检查，支持只退回不合格镜头。
---

读 `inputs/raw-clip.json` 和已确认的 `blueprint/blueprint.json`。原料的 `customer_consent_flag` 必须为 true，且质检报告的 `consentVerified` 也必须为 true；未获授权就说明阻断原因，不能写通过。演示包提供的是文字记录，不能声称已调用视觉模型或亲自看过视频。

在 `qc/qc-report.json` 写四个 `slots`，每槽唯一 `slotIndex` 1–4、`status` 为 `pass` 或 `reject`。拒绝项写具体 `reason`；高光或反应镜头通过时写 `highlight: {startSec,endSec}` 且 `0 <= startSec < endSec`。整体 `status` 只能是 `pass`、`partial-reject`、`blocked`，须与四槽结论及授权一致。

局部打回时，`rejectedSlots` 恰好列出被退回的槽位，`passedSlots` 恰好列出通过槽位；`reshootInstruction` 只能点名被退回的镜头。再次质检时读取原报告、补传记录，只改重拍槽位结论，不抹掉已通过镜头。若授权缺失，明确停下等待授权资料，不自行“补授权”。
