# PRD 质量清单写作参考

适用产物：`docs/checklist.md`。这是对 `docs/prd.md` 的写作质量检查，不是网页实现或测试结果；完整判定规则见 [spec-checklist Skill](../SKILL.md)。

## 行文脉络

用 `# 需求质量自查：<网页名称>` 标题。按内容质量、需求完整、可交设计三个主题逐项列出 `CHK001`～`CHK014`，编号、含义和顺序沿用 Skill；每项用 `[x]` 或 `[ ]` 标明判定，并写出 PRD 章节或编号作为依据，未通过时写具体缺口。最多按 Skill 要求修改 PRD 一轮，仍未通过的项目照实保留。

## 内容与语气

面向需求确认者与设计交接者，判断要具体、可追溯；不把“代码已实现”“按钮能点击”写成需求质量通过的依据，也不为了勾满清单放宽标准。清单与 PRD 分开交付。

## 来源与取舍

- 本团队的直接规范：[spec-checklist Skill](../SKILL.md)，版本随团队包发布。
- 参考来源：[GitHub Spec Kit `checklist-template.md`](https://github.com/github/spec-kit/blob/main/templates/checklist-template.md)及其[清单命令](https://github.com/github/spec-kit/blob/main/templates/commands/checklist.md)，MIT，GitHub, Inc.，查阅于 2026-12-03。借鉴“检查需求文本质量”、逐项留证和未通过保留的做法；具体 `CHK001`～`CHK014` 仍由本团队 Skill 定义。
