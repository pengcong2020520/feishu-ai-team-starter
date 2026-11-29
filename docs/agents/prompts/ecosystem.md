# 开放团队包 · 搭建提示词

适合使用筑域应用开发、观澜投研、文枢内容或他人分享的团队。工作台一次聚焦一支团队；切换团队不改变旧项目的角色和流程。无需同时创建所有团队的机器人。

只复制下面整个代码块，交给 Coding Agent：

```text
项目：https://github.com/pengcong2020520/feishu-ai-team-starter
我要做什么：在飞书搭一支适合我业务的 AI 团队，可以选现成团队，也可以定制角色、技能、协作流程和知识。
怎么做：读取仓库 main 的 AGENTS.md、docs/agents/setup-and-delivery.md 和 docs/agents/prompts/ecosystem.md。先了解我的目标和已有配置，推荐一支团队；全新独立安装先选 `node setup.mjs mode packages`，选定后按仓库步骤安装、连接并试用。
最终给我：可用的飞书群与工作台、一项真实任务的成果，以及我能继续调整团队的方法。
限制：只安装我选的团队，复用已有配置；旧项目保持原版本，未实测的能力如实说明。
```

## 团队特有准备

- **筑域 1.2.1**：先安装 Docker（macOS 可用 Colima），确认 Docker daemon 可用；执行 `node scripts/team-pack.mjs install team-packages/app-studio`，再用 `bots app-studio` 连接这支团队自己的五位机器人。Node 24 + SQLite 应用从规格、架构、任务、实现、复核、测试走到本机发布和验收。发布关口始终需要真人确认；工作台和飞书卡片显示真实运行地址。参考[完整应用团队](../../guides/fullstack-apps.md)和 `examples/app-studio-demo/`；本机实测运行 `RUN_APP_LIVE=1 node --test test/app-studio-live.test.mjs`。Docker 不可用或迁移/测试失败时停下，不以文档报告冒充通过。
- **观澜 2.1**：适配 TradingAgents 固定提交，五角色十六技能，保留 Apache-2.0。默认用免费 Bing RSS 和公开 HTTPS 来源；先检查 `pdftotext`，缺少时安装 Poppler。真实研究核对 `context/source-ledger.jsonl` 中的搜索、PDF 和计算记录。Calculate 是本地运算，不提供实时行情或付费数据。
- **文枢**：安装器下载固定 Newtype 提交，保留 SUL-1.0 声明；网络失败需恢复安装，不能创建空包冒充成功。文章与归档说明是不同交付物，最终入口应指向文章正文。
- **第三方团队**：用 `team-pack.mjs install` 安装 `.team.json`、本地目录或固定 40 位提交的 GitHub 包目录链接。需要分享时使用 [team-packager Skill](../../../skills/team-packager/SKILL.md)，完成校验、导出和干净目录重新安装，再按用户要求发布。

更多说明：[命名与审核模式](../../guides/naming-and-review.md) · [群聊协调](../../architecture/conversation-routing.md) · [文档同步](../../guides/attachments-and-docx.md)。


知识维护完整步骤见 [Wiki 搭建提示词](knowledge.md)：无需额外数据库；团队知识随包分享，项目知识和协作记忆留在使用者的安装中。
