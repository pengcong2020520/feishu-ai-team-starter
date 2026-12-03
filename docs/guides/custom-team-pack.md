# 制作、调试和分享团队包

团队包描述一整套协作方式：Agent 角色、Skill、workflow、workspace、交付物，以及可选 Wiki 知识。平台负责执行与飞书交互。可以在[管理员私聊](admin-assistant.md)里修改，也可以直接编写包文件。

## 从示例开始

在仓库根目录执行：

```bash
cp -R examples/team-package team-packages/my-team
node scripts/team-pack.mjs validate team-packages/my-team
```

修改 `manifest.json` 中的 ID、名称、版本、角色、成果和文件清单；在 `agents/` 写职责，`skills/` 写任务方法，`collaboration/workflow.json` 写依赖与关口，workspace 放初始模板。详细字段见[协议](../reference/team-pack-spec.md)。

团队会发布 Markdown 成果时，逐一查看负责该产物的 Skill：先用已有的专业模板与参考文档；若 Skill 尚未说明行文脉络、章节内容或风格，先查该文种的一手专业指南或可信开源模板，记录来源、版本与取舍，再补入 Skill。每份 Markdown 产物都需有 `skills/<skill-id>/references/document-profile.md`，写明实际交付路径；Skill 已有完整模板时，该文件只需指向它并说明适配。将参考列入 `manifest.files` 与对应 `manifest.skills[].resources`，将真实路径列入 Skill 的 `outputs`，再更新团队包版本。`validate`、安装和导出会检查这项对应关系。生成时按该 Skill 写作，飞书发布时再按[文档写作与呈现规范](../reference/document-presentation.md)检查标题、正文和版本。过程记录与最终成品分开定义交付物。

## 安装并试跑

```bash
node scripts/team-pack.mjs install team-packages/my-team
```

工作台选择新团队，用一条代表性需求创建本机项目，检查交接与成果。需要飞书时运行 `node scripts/team-pack.mjs bots <manifest中的包ID>`。已创建的本团队角色会复用。

修改已安装团队时更新版本后重新安装，新项目使用新版。管理员草稿试跑有独立工作区，结果页显示任务、Skill、差异和失败信息；应用新版本需明确操作。应用发布关口的试跑停在发布前，查看检查结果后再决定后续部署。

## 导出分享

```bash
node scripts/team-pack.mjs verify-export team-packages/my-team
node scripts/team-pack.mjs export team-packages/my-team /tmp/my-team.team.json
```

前一条在临时目录检查导出与重新安装的一致性，不调用模型。团队作者还需实际试跑业务目标，提供示例成果与所需工具。分享 `.team.json` 或固定 40 位提交的 GitHub 包目录链接，保留上游许可与改动说明。团队知识可以随包分享，项目对话和个人记忆留在本机。

贡献入口与提交流程见[贡献指南](../../CONTRIBUTING.md)。
