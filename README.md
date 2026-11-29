# 飞书 AI 团队

[![CI](https://github.com/pengcong2020520/feishu-ai-team-starter/actions/workflows/ci.yml/badge.svg)](https://github.com/pengcong2020520/feishu-ai-team-starter/actions/workflows/ci.yml)
![Node.js 24+](https://img.shields.io/badge/Node.js-24%2B-339933)
[![MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

**在飞书群里与 AI 同事一起完成项目，用工作台查看进度与成果，把自己的协作方法打包分享。**

你提出目标，AI 按角色、Skill 和工作流完成分工，在关键节点请你确认，交付网页、应用、研究报告或文章。每个项目有独立群、工作区和上下文；工作台同步显示角色状态、完整讨论、飞书文档与项目档案。

![工作台：当前团队的项目看板与八位数字同事](docs/archive/design/cyber-workbench/board.jpg)

*文枢团队的本机运行截图；新安装从空看板开始。*

## 选择一支团队，或制作自己的团队

| 团队 | 适用场景 | 交付物 |
| --- | --- | --- |
| **筑页** · 3 角色 | 活动页、产品原型、静态网页 | PRD、设计与可打开的网页 |
| **筑域** · 5 角色 | 带后端和数据库的完整应用 | 前后端、SQLite、测试、本机 Docker 应用与回滚 |
| **观澜** · 5 角色 | 公开资料研究 | 来源、计算过程、专家意见与研究报告 |
| **文枢** · 8 角色 | 选题与内容生产 | 研究、核查、文章、编辑稿和归档 |

**开放生态以团队包为单位。** 一个包包含 Agent 提示词、Skill、协作工作流、Workspace 模板、交付契约和 Wiki 知识。你可以安装别人的成熟团队，也可以通过管理员私聊复制、修改、试跑和导出自己的团队；已有项目保留原版本。

```mermaid
flowchart LR
    F[飞书群与管理员私聊] <--> S[团队服务]
    W[项目工作台] <--> S
    P[团队包与 Wiki] --> D[声明式 DAG 编排]
    S <--> D
    D --> L[Pi：路由、问答与文本任务]
    D --> H[Claude Agent SDK：复杂任务与代码]
    D --> K[平台 Hook：测试与部署]
    D <--> DB[SQLite 状态 + 项目文件与记忆]
    S <--> DOC[飞书文档与评论]
```

## 快速开始

- 准备 Node.js 24+、Git，以及联网的 macOS 或 Linux；服务器部署见[部署指南](docs/getting-started/03-deploy.md)。
- 准备可创建应用的飞书账号和手机版，用于扫码连接机器人。
- 准备支持工具调用的 Anthropic 兼容模型接口；筑域另需 Docker，阅读 PDF 另需 Poppler。

**1. 获取代码并启动安装向导。**

```bash
git clone https://github.com/pengcong2020520/feishu-ai-team-starter.git
cd feishu-ai-team-starter
node setup.mjs mode packages
node setup.mjs deploy local
node setup.mjs
```

**2. 按向导配置并连接。** 在生成的 `.env` 填模型地址、密钥和名称，重跑 `node setup.mjs`；提示扫码时执行 `node setup.mjs scan`，用手机确认管理员身份。接着按[安装教程第 4 步](docs/getting-started/01-install-and-feishu.md#4-安装一支团队并连接角色)安装所选团队并连接角色。依赖与常驻服务由 setup 配置。

**3. 开始第一个项目。** 打开向导输出的工作台地址（默认 [localhost:4870](http://127.0.0.1:4870)），看到所选团队与已连接角色后点“新项目”。在飞书中讨论、确认阶段成果，最终从交付物入口打开结果。完整示例见[首个项目](docs/getting-started/02-first-project.md)。

日常使用 `npm start`、`npm stop`、`npm run status`。模型分流、并发、预算和附件设置统一查[配置参考](docs/reference/configuration.md)。

<details>
<summary>让 Coding Agent 帮你搭建</summary>

复制下面的提示词，并补充你的目标和部署位置：

```text
请从 https://github.com/pengcong2020520/feishu-ai-team-starter 搭建飞书 AI 团队。
我的目标：[希望团队完成什么]；部署位置：[本机或服务器]；已有配置：[有或无]。
读取 main 的 AGENTS.md 和 docs/getting-started/01-install-and-feishu.md，推荐并安装一支合适的团队，按仓库步骤配置和试用。
交付可访问的工作台、已连接的飞书角色和一个代表性项目成果。保留已有项目；需要我扫码时提示，尚未完成的步骤明确列出。
```

</details>

## 文档

| 想做什么 | 从这里开始 |
| --- | --- |
| 安装并完成首次使用 | [安装与飞书](docs/getting-started/01-install-and-feishu.md) · [首个项目](docs/getting-started/02-first-project.md) |
| 管理团队、知识和项目 | [工作台](docs/guides/workbench-and-archive.md) · [管理员助手](docs/guides/admin-assistant.md) · [Wiki 与记忆](docs/guides/wiki-and-memory.md) |
| 定制或分享团队 | [团队包制作](docs/guides/custom-team-pack.md) · [协议](docs/reference/team-pack-spec.md) |
| 查参数、命令或故障 | [配置](docs/reference/configuration.md) · [CLI](docs/reference/cli.md) · [故障排查](docs/reference/troubleshooting.md) |
| 理解实现并贡献代码 | [架构](docs/architecture/blueprint.md) · [贡献指南](CONTRIBUTING.md) |

[完整文档目录](docs/README.md) · [飞书文档与附件](docs/guides/attachments-and-docx.md) · [提交问题](https://github.com/pengcong2020520/feishu-ai-team-starter/issues)

## 共建与许可

欢迎贡献业务团队包、角色和 Skill、平台集成及使用案例。从[两角色示例](examples/team-package/)开始制作团队，或提交 Issue / PR 改进平台；具体步骤见[贡献指南](CONTRIBUTING.md)。

平台使用 [MIT](LICENSE)。观澜适配 TradingAgents（Apache-2.0），文枢下载 Newtype（SUL-1.0）；第三方内容遵循各自许可，见[来源说明](THIRD_PARTY_NOTICES.md)。

已有启航版或领航版安装？请看[迁移指南](docs/guides/migration-from-legacy.md)。
