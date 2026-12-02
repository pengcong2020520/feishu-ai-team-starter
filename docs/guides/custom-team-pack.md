# 制作、调试和分享团队包

团队包描述一整套协作方式：Agent 角色、Skill、workflow、workspace、交付物，以及可选 Wiki 知识。平台负责执行与飞书交互。可以在[管理员私聊](admin-assistant.md)里修改，也可以直接编写包文件。

## 从示例开始

在仓库根目录执行：

```bash
cp -R examples/team-package team-packages/my-team
node scripts/team-pack.mjs validate team-packages/my-team
```

修改 `manifest.json` 中的 ID、名称、版本、角色、成果和文件清单；在 `agents/` 写职责，`skills/` 写任务方法，`collaboration/workflow.json` 写依赖与关口，workspace 放初始模板。详细字段见[协议](../reference/team-pack-spec.md)。

团队会发布 Markdown 成果时，在角色和 Skill 中写明文档类型、目标读者、专业大纲与来源要求，并按[飞书文档写作与呈现规范](../reference/document-presentation.md)检查标题和正文。过程记录与最终成品分开定义交付物。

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
