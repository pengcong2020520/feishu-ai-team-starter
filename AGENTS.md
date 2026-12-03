# 飞书 AI 团队：现行开发约定

本仓库的生产路径是**团队包工作流**。新项目一律由所选团队包的声明式 DAG 创建和推进；`src/flow/` 与 `/legacy` 只读保留旧网页项目。不要为新功能再扩展第二套流程，也不要将旧项目静默迁移。历史约定见 [归档](docs/archive/legacy/AGENTS-legacy-2026-11-29.md)。

## 安装与入口

- 先读 [版本导航](docs/guides/choose-team.md)。仅凭仓库链接搭建且需求未明确时，问用户要做网页、完整应用、投研、内容还是自定义团队；然后只安装所选团队包。新安装默认 `TEAM_MODE=packages`。启航、领航仅用于接续旧安装，新项目同样进入内置 `web-studio` 团队包；旧项目仍在 `/legacy` 查看。
- 先确认部署位置。安装以[安装与飞书](docs/getting-started/01-install-and-feishu.md)为连续主路径，结合 [部署与常驻](docs/getting-started/03-deploy.md) 和 `node setup.mjs` 输出进行；不要自写扫码、建群脚本。同一组飞书机器人只在一处运行。新包只配置该包机器人即可启动，无需旧网页三机器人。
- 工作台 `/`、`/teams` 聚焦当前团队；`/legacy` 只读。团队包安装、版本锁、机器人绑定、项目档案和成品交付分别见 [团队包标准](docs/reference/team-pack-spec.md)、[工作台复现](docs/guides/workbench-and-archive.md)。

## 数据与执行

- 团队包由角色提示词、Skill、协作 Skill、`workflow.json`、workspace、交付契约及可选 `knowledge: {format:"wiki/1",pages:[...]}` 组成。包版本不可变；旧项目锁定其创建时的版本。项目数据、协作记忆、管理员个人记忆按项目和身份分区，不自动导出。见 [Wiki 知识层](docs/guides/wiki-and-memory.md)。
- `src/packages/` 是唯一新项目编排入口。验证器只读且可重跑；平台 Hook 成功记录后不重复执行。团队包项目和工作台变化游标存于 SQLite；旧 JSON 只用于一次迁移和备份。避免全盘轮询和每次请求重算包哈希。
- 群路由、普通项目问答、独立只读审核及项目档案整理使用 Pi `@earendil-works/pi-ai` / `pi-agent-core`；Pi 只能按角色权限读当前项目文件与 Wiki，审核须实际读取受检产物，失败回退 SDK。团队包声明 `execution: "pi"` 的纯文本任务可用受控写入及本任务 Skill；代码、测试、部署仍使用 Claude Agent SDK。执行名额分三条跨进程队列：正式任务 `AGENT_CONCURRENCY=3`、Pi 快车道 `FAST_CONCURRENCY=16`、管理员固定 1；Pi 失败转 SDK 前先释放快车道名额。Pi 接口类型、地址、密钥可用 `MODEL_PI_API`、`MODEL_PI_BASE_URL`、`MODEL_PI_API_KEY` 单独配置；`PI_ROUTE_RUNTIME=sdk`、`PI_CHAT_RUNTIME=sdk`、`PI_REVIEW_RUNTIME=sdk`、`PI_ARCHIVE_RUNTIME=sdk` 可回退。模型用量区分主调用与缓存；不要用压缩或截断丢失原始讨论。
- 飞书入站附件由原消息所在会话的机器人通过 `im.v1.messageResource.get` 下载。PDF（需 pdftotext）、XLSX、CSV/文本提取有界内容；图片须配置 `MODEL_VISION_NAME` 且模型真实支持图片输入，识图失败明确标未读。附件提取结果随原消息记录进入项目讨论，不能把文件名或 key 当作已读内容。单条最多处理 3 个附件、每个最多 8 MB，超出部分要明确提示未读。
- 可选项目费用阈值用 `AGENT_PROJECT_BUDGET_USD` 与模型百万 token 价格设置，SQLite 持久化估算用量。预算用尽返回可重试错误；不得假称这个估算是服务商的精确账单。
- 角色和管理员的飞书回复使用 `src/presentation.mjs`：先给当前问题的结论，篇幅随任务调整，避免机械三节模板。卡片动作、文档跳转、普通对话须在呈现上可辨。
- 团队包的每种 Markdown 交付物先查本任务 Skill 的写作参考；缺少文档结构或风格依据时，作者查证适用的一手专业指南或可信开源模板，记录来源与取舍。每份文档都要在负责的 Skill 下登记 `references/document-profile.md`，写明实际交付路径；Skill 已有模板时可简要引用。文件须列入 `manifest.files` 与对应 `manifest.skills[].resources`，真实路径须列入该 Skill 的 `outputs`，再发布新版。新包安装、导出和校验会核对这项对应关系；已安装旧包按锁定版本继续读取。行文脉络、章节和内容由 Skill 决定；[飞书文档规范](docs/reference/document-presentation.md)只补充标题、来源、版本和呈现检查。平台不会在每轮生成时自动联网找模板，发布前的通用格式检查也不代替专业审稿。
- 群消息和管理员私聊必须保留真实入站身份与顺序。普通讨论不等于审批；工作台也不能凭客户端自称管理员。管理员试跑不应用草稿；应用须有匹配版本的真实通过记录。见 [群聊协调](docs/architecture/conversation-routing.md)、[团队包标准](docs/reference/team-pack-spec.md)。

## 修改规则

- 修改内置团队的角色、Skill、workflow 时，更新包源文件与语义版本，再安装新版本；不能只改旧的 `prompts/` 或 `team-skills/` 就声称团队包已更新。已锁定项目保持原版本。
- 包中不能包含密钥、账号身份、运行状态或安装 Hook。模型和飞书密钥只写 `.env`，权限 0600；不写进代码、日志、截图或命令行参数。路径读写先解析真实路径，拒绝软链接越界。角色只能使用被授权的 Skill 和宿主工具。
- 应用容器以宿主非 root 服务 UID:GID 运行；数据目录 0700，数据库 0600。工作台当前只支持**本机可信访问即可编辑**，没有登录或 RBAC，不可宣称具备更细权限。部署到外网前需另加认证。
- `src/flow/` 和旧网页前端是兼容归档，修改须明确说明原因并更新冻结清单；CI 会检查文件摘要。需要清理旧代码时先确认没有运行时引用。

## 验证与交付

- 使用 Node.js 24。改动后跑 `npm test`、`npm run smoke`；涉及完整应用时跑 Docker 应用试跑；涉及飞书交互时区分离线替身与真实飞书消息，不以内部调用冒充私聊或真人批准。
- PR 按依赖顺序提交，等待 CI 通过再合并。更新 README、安装提示词和架构图时，以当前已实现行为为准。优先给读者可复制的一步入口，细则放仓库文档。

## 文档维护

README 面向首次访问的人类读者，控制在 120 行内。按 `docs/README.md` 的教程、指南、参考和架构分组维护，配置只在配置参考定义，历史实测与设计原稿放归档。Coding Agent 约束留在本文件及 `docs/agents/`。移动文件时修复引用，运行 `node scripts/check-doc-links.mjs`；功能 PR 重编对应段落，不向首页追加参数墙。
