# 飞书 AI 团队 · 版本导航

新安装统一使用团队包。先问用户要做网页、完整应用、投研、内容还是自定义工作流，再只安装所选团队。包内角色、Skill、Wiki、Workspace 和声明式 workflow 决定协作方式；旧项目保留创建时锁定的版本。

| 团队 | 用途 | 安装入口 |
| --- | --- | --- |
| 筑页 | 产品经理、设计、程序员协作交付网页 | [开放团队包提示词](../agents/prompts/ecosystem.md) |
| 筑域 | 五角色交付前后端、SQLite、测试和本机应用 | [开放团队包提示词](../agents/prompts/ecosystem.md) |
| 观澜 | 五角色公开资料投研 | [开放团队包提示词](../agents/prompts/ecosystem.md) |
| 文枢 | 八角色内容生产 | [开放团队包提示词](../agents/prompts/ecosystem.md) |
| 自定义 | 导入或分享自己的 Agent 团队 | [团队包规范](../reference/team-pack-spec.md) |

`node setup.mjs mode packages` 是新安装路径，只连接所选团队的机器人。旧启航版 `basic` 和领航版 `projects` 的安装仍可启动，但旧网页项目与 `/legacy` 只读；原机器人发起的新网页项目转给筑页团队包，创建独立项目群。原提示词保留在[启航版兼容说明](../agents/prompts/basic.md)和[领航版兼容说明](../agents/prompts/projects.md)。没有 `TEAM_MODE` 的旧安装按既有项目状态识别，避免切错模式。

个人知识与连续记忆按[Wiki 提示词](../agents/prompts/knowledge.md)维护；服务部署和常驻按[部署说明](../getting-started/03-deploy.md)操作。`learn` 分支用于学习历史实现，不用于安装现行服务。
