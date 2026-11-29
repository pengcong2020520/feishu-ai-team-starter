> 历史快照：保存重构前的说明与测试记录；当前文档见[目录](../../README.md)。

# 施工图：飞书 AI 团队（历史启蒙版）

> 本文记录旧网页引擎的历史设计。旧项目仅在 `/legacy` 只读查看；新项目统一由团队包 DAG 执行。现行约定见 [AGENTS.md](../../../AGENTS.md) 与 [团队包标准](../../reference/team-pack-spec.md)。

管理服务带着团队服务，三个角色共用 Agent SDK 运行代码，按项目和角色隔离上下文；飞书走长连接，网页只开在本机。下图为多项目结构；原 [施工图.png](施工图.png) 为启蒙版历史图。约定细节以 [AGENTS.md](../../../AGENTS.md) 为准。

```
多个飞书项目群 ⇄ 接入层/完整讨论 ⇄ 原阶段编排 ⇄ 全局执行名额 ⇄ Agent SDK
                          ⇅          ⇅              ⇅          ⇅
                团队包/确认关口    本机工作台      管理员管家   各项目工作区
```

## 安装层（开箱即用时由 setup 完成；从零搭的路线对应第 1–2 步）

| 模块 | 文件 | 负责 | 接口 |
|---|---|---|---|
| 入口 | `setup.mjs`、`src/setup/run.mjs` | 判断搭到哪一步，做下一件事，打印给 AI 助手的"下一步"；服务停过时把它拉起来，列出没做完的项目，`resume` 替用户发"重试" | `node setup.mjs [scan\|status\|resume <编号>\|model …\|--use-anthropic-env]`；工作台 `GET /api/state`、`POST /api/message` |
| 配置 | `src/setup/env-file.mjs`、`progress.mjs` | `.env` 更新式读写（600）；进度写 `data/setup.json` | — |
| 模型检查 | `src/setup/model.mjs` | 沿用终端 `ANTHROPIC_*`；发一次极短请求检查连通 | `POST <MODEL_BASE_URL>/v1/messages` |
| 装依赖 | `src/setup/install.mjs` | 后台 `npm ci`，官方源连不上换 npmmirror | `data/install.json`、`data/install.log` |
| 扫码 | `src/setup/register.mjs`、`qr-page.mjs` | 标准扫码协议、断网重试、过期换码、建成即写入；数字生命页面按角色展示名称、职责、能力，以 status.js 原位刷新真实状态 | SDK `registerApp`（`createOnly`、`addons`） |
| 建群 | `src/setup/group.mjs` | 产品经理建「AI 团队」、用户当群主（不行就给群分享链接）、拉另外两个机器人、报到卡片 | `im.v1.chat.create`、`im.v1.chat.link`、`im.v1.message.create` |
| 服务管理 | `src/setup/service.mjs`、`scripts/service.mjs`、`src/admin/` | 后台常驻启动、停止、查看；端口被占自动换；后台跑的是管理服务，它把团队服务当子进程拉起、重启、停下，输出写进 `data/service.log` | `npm start / stop / status`、`data/service.pid`、`.env` 的 `PREVIEW_PORT` |
| 部署与系统守护 | `src/setup/deployment.mjs`、`managed-service.mjs`、`scripts/managed-service.mjs` | 初始化选择本地/远端；launchd/systemd 拉起管理服务，管理服务退避恢复子进程；只接续崩溃前已执行的项目，不代确认 | `setup.mjs deploy local\|server`、`service uninstall`；`data/deployment.json`、`data/service-manager.json` |
| 服务器初始扫码入口 | `src/setup/qr-server.mjs` | 标准二维码页面临时以回环 HTTP 提供，用户通过 SSH 转发扫码；只服务白名单文件，完成后关闭 | 临时本机端口；不开放公网 |

## 接入层

| 模块 | 文件 | 负责 | 接口 | 第几步 |
|---|---|---|---|---|
| 飞书 · 3 个机器人 | `src/feishu.mjs` | 每个机器人一条长连接；过滤（人发的、@ 了自己、message_id 去重、去掉 @ 占位符）；发消息、发卡片、更新卡片、传图片和文件；失败时带上飞书的 code 和 msg | 事件 `im.message.receive_v1`、回调 `card.action.trigger`；`im.v1.message.create / patch`、`im.v1.image.create`、`im.v1.file.create` | 1、2、6 |
| 回复展示 | `src/presentation.mjs` | 统一 Markdown 文本、简短任务摘要和友好错误；SDK 提示及普通任务 reply 结构要求结果与内部交接分开；原始内容留在项目记录与工作区 | `plainText`、`publicReply`、`publicError`、`replyInstructions` | — |
| 飞书 SDK 日志 | `src/feishu-logger.mjs` | 团队、管理员和安装流程共用；阻止 SDK 展开含请求头的原始错误对象，只保留错误码，业务层另记 code/msg | `createFeishuLogger(logger)` | 1、2、6 |
| AI 管理员助手 | `src/admin/bot.mjs`、`assistant.mjs`、`cards.mjs` | 第 4 个机器人，只在私聊、只听管理员；"状态""重启""撤销""停下"固定指令；每 30 秒巡检，项目停下、团队服务停了私聊提醒（项目按阶段和停下卡去重）；点"接着做"经工作台接口代你重试；其他话交给管家 | 私聊 `im.message.receive_v1`、`card.action.trigger`；工作台 `GET /api/state`、`POST /api/message`（`via: 'admin'` 与随机令牌） | — |
| 管家 | `src/admin/steward.mjs`、`tools.mjs`、`prompt.md`、`changes.mjs`、`deploy.mjs` | 单会话智能体：看整个仓库（密钥除外）、只改工作副本 `.admin-work/`；固定工具问同事、代你说话和点关口按钮、交改动、重启、撤销；文字类测试过了直接生效，代码类签字后在临时副本 `.admin-test/` 跑签字提交的测试，再上线、重启，起不来自动 `git revert` | Agent SDK `query` + `createSdkMcpServer`（zod）；工作台 `POST /api/message`、`/api/action`（`via: 'admin'` 与随机令牌）；`git worktree`、`merge --ff-only`、`revert` | — |
| 预览服务 | `src/preview.mjs` | 两个端口、不同源：模型写的页面和代码生成的页面分开；CSP、nosniff、no-store | `:4871 /p/<项目号>/wireframe`、`/site`；`:4870 /p/<项目号>/walkthrough` | 6 |
| 工作台接口 | `src/preview.mjs`（或 `src/workbench/`） | 读：项目、消息、PRD、角色原文；写：提需求、给角色发消息、点卡片按钮，调用编排里和飞书同一套处理函数；管理员代操作还要校验管理服务启动时的随机令牌 | `GET /api/state`、`GET /api/events`（SSE）；`POST` 写接口要 `X-Workbench: 1`、同源、JSON ≤ 16 KB；管理员代操作另带 `X-Admin-Token` | 7 |
| 工作台前端 | `web/` | 看板（6 列）、项目详情（流程 · 产物标签页 · 消息与卡片）、角色聊天、提需求 | 只调上面的接口；模型写的文字用 `textContent`，模型写的页面放 sandbox iframe | 7 |

接入层 ⇄ 编排：`onMessage({ chatId, role, text, user })`、`onCardAction({ chatId, value, formValue, user })`；编排通过接入层发卡片、更新卡片。

## 编排

以下编排图记录旧网页团队的历史实现。当前 `src/main.mjs` 将新工作接入团队包；`src/flow/` 对已有项目只读。没有配置字段的旧安装仍按既有独立项目判断模式，避免改变历史项目身份和权限。

| 新模块 | 文件 | 负责与接口 |
|---|---|---|
| 身份目录 | `src/projects/directory.mjs` | 可信扫码和入站身份；历史项目权限兼容；新团队包默认由发起人确认；数据 `data/team.json` |
| 项目管理 | `src/projects/manager.mjs` | 当前团队协调机器人创建独立群和邀请成员；持久化幂等请求 `data/project-registry.json`；校验项目动作权限，群内真人讨论不要求承担项目职责；写 `context/discussion.md` / `project.json`，阶段切换和服务启动时同步状态 |
| 讨论入口 | `src/projects/events.mjs` | 全部真人消息留档，多个机器人去重；点名多个角色按序交给原对话队列；未点名消息仅一次送到团队包接续判断，按项目、真人和十分钟有效期路由聊天，其他消息只留档 |
| 全局容量 | `src/agents/capacity.mjs` | `AGENT_CONCURRENCY` 默认 3；管理员和团队跨进程共用，超额等待、不启动 SDK；排队可取消 |
| 工作台接口 | `src/preview.mjs` | `/` 团队页，`/legacy` 旧网页详情，`/api/context` 讨论；人员名册与编辑接口已删除 |

工作台聚焦单个当前团队，首页优先展示四列项目看板，底部横滑头像通过浮窗展示项目、阶段与当前活动；团队生态入口切换成熟包，角色详情展示 Skill、项目详情保留完整流程；已有机器人通过 `node setup.mjs upgrade-projects` 更新原产品经理权限。飞书建群成功后先保存群号，再邀请人员，失败重试不另建群。新群终身绑定一个项目，旧项目行为保留。

团队包群聊由 `src/packages/engine.mjs` 管理独立回复卡与逐群队列。`src/agents/pi-route.mjs` 用 Pi 的 Agent 内核和 Anthropic 兼容传输完成只读协调路由；`src/agents/run.mjs` 的共享执行名额仍统一管理，并允许配置回退 SDK。路由只处理当前项目与最近讨论，结果由 `group-routing.mjs` 二次校验，不做工作流动作。普通问答与正式交付仍用原 SDK，保留其 Wiki 工具和项目会话。最近讨论直接送入模型，按需读取本地文档评论；后台文档同步不阻塞聊天。排队最多五分钟，实际回答另计一分钟；失败回复与正式任务失败分开。已完成群的协调角色可把新研究、写作目标或聊天提议交给 `lobby.mjs` 发开工卡，确认后才创建独立项目，不改变已安装包的 workflow。

| 模块 | 文件 | 负责 | 第几步 |
|---|---|---|---|
| 阶段表 | `src/flow/stages.mjs` | 9 个阶段 + 3 个打回分支，每个阶段谁负责、"现在该谁做什么"，只能按表跳转 | 5 |
| 编排 | `src/flow/index.mjs` | 按阶段派活、发任务消息；同角色续用会话、走查开新会话；人只在 4 个关口出手，其余自动接着派；群里 @ 角色先聊，开工、修改要点提议卡；对正在干活的角色说的话先记下，可插进这一步（引导）或让它停下；出错就停（停下卡：重试 / 结束项目）；每步时间上限 | 5 |
| 群聊对话 | `src/flow/chat.mjs` | 被 @ 时角色回一句话；按项目现状和被 @ 的角色算出能提的动作（开工、修改、回答、重试、结束），校验模型的提议；提议发成卡片，人点了才由编排执行 | 5 |
| 给用户的提示 | `src/flow/guide.mjs` | 出错时的一句话原因、"现在该做什么"、过期卡片该怎么说、进度卡上的人话（这一步在做什么、现在在做什么） | 5 |
| 交付检查 | `src/flow/validate.mjs` | 按文件契约检查每一步的产物，不信智能体说"做完了" | 4、5 |
| 卡片 | `src/flow/cards.mjs` | 进度卡（1.0，patch 更新；一行人话说现在在做什么 + 停下按钮）、问题卡（2.0 表单）、确认/打回卡（1.0 按钮）、提议卡、排队卡（现在引导 / 停下这一步）、停下卡、结束确认卡、完成卡 | 5、6 |
| 走查页 | `src/walkthrough-page.mjs` | 读 `design/walkthrough.json`，用固定模板生成走查页：每屏嵌真实网页、标记、反馈、导出 | 6 |
| 一览图 | `src/sheet.mjs` | 把线框、网页、走查的各个状态排成一页（两列、最多 6 格），无头 Chrome 截成一张图，上传后放进卡片，下面配"打开线框"等链接；失败不卡流程 | 6 |
| 消息记录 | `src/workbench/recorder.mjs` | 飞书和工作台的消息、卡片、按钮点击记到 `data/messages/<群>.jsonl` | 7 |

编排 ⇄ 智能体层：`runAgent({ role, prompt, projectDir, resume, onProgress, timeoutMs, mode, control }) → { ok, text, structured?, sessionId, error?, stopped?, stats }`。`control` 由 runAgent 填上 `steer(text)`（以 `priority: 'now'` 插进这一步）和 `stop()`（`interrupt()`）。`mode: 'chat'` 是群聊对话：只读、开新会话，`structured` 是 `{ reply, proposal }`。

## 智能体层（`src/agents/run.mjs` → Agent SDK `query()` → Claude Code 子进程）

| 角色 | 角色说明 | 技能（插件 team） | 写什么 | 第几步 |
|---|---|---|---|---|
| AI 产品经理 `product` | `prompts/product.md` | clarify · prd-spec · spec-checklist | `docs/questions.json`、`prd.md`、`outline.json`、`checklist.md` | 3 |
| AI 设计 `designer` | `prompts/designer.md` | lofi-wireframe · theme-pick · flow-walkthrough · consistency-check | `design/wireframe.html`、`theme.json`、`walkthrough.json` | 4 |
| AI 程序员 `developer` | `prompts/developer.md` | frontend-design | `site/index.html` | 4 |

三个角色共用：`prompts/shared.md`；工具 Read、Write、Edit、Glob、Skill（没有命令行）；`canUseTool` 只准写本角色的目录；env 白名单（拿不到飞书密钥）；`maxTurns: 30`；`onProgress` 实时报告工具调用。群聊对话时只给 Read、Glob，不用技能，`maxTurns: 6`，按固定格式返回回复和提议。角色表在 `src/agents/roles.mjs`。

## 基础设施（本机文件）

管理员团队调试由 `src/admin/team-lab.mjs` 管理草稿与版本，`team-lab-tools.mjs` 提供私聊天然语言工具。`team-trial-worker.mjs` 在独立目录调用原团队包编排和共享 SDK，`team-lab-page.mjs` 提供只读过程/产物页与结果卡。私聊附件进入 `data/admin/team-imports/`；草稿、逐次试跑和分享文件位于 `data/admin/team-lab/`。只有应用操作将已通过的精确摘要安装到正式包目录，不改变原项目记录与会话。

`src/admin/journal.mjs` 在经身份校验的私聊入口保留消息 ID、指令、可见回复与团队工具结果，写入 `data/admin/journal.jsonl`。排队保持独立轮次，插话关联当前轮次；不记录 SDK 推理。差异引用每次操作前后的不可变草稿摘要。`journal-page.mjs` 通过 `/admin/team-lab` 展示草稿、对话、差异及试跑入口；原试跑详情页链接回对应草稿。页面只读，不提供伪造入站消息的接口。

运行期间的 `run.json` 由试跑进程单独写入，通知回执另存 `notice.json`；故障接续必须等待旧进程退出，并核对草稿摘要，沿原项目的失败节点继续。`src/packages/edit-lock.mjs` 为管理员应用和工作台提示词编辑提供同一份进程锁，保留持有者信息并回收已退出进程的锁；草稿编辑、试跑和应用另共用跨进程草稿锁。锁的持有者信息完整写好后原子发布。

| 东西 | 位置 | 说明 |
|---|---|---|
| 密钥与配置 | `.env`（600） | 3 组飞书凭证、模型地址/密钥/模型名 |
| 项目状态 | `data/state.json` | 每个群一个当前项目：阶段、项目号、各角色会话 id、等人点的卡片；每个群最新的一条提议 |
| 消息记录 | `data/messages/<群>.jsonl` | 工作台读它 |
| 工作区 | `workspace/<项目号>/docs · design · site` | 智能体只读写这里 |
| 项目讨论与分工 | `workspace/<项目号>/context/` | 编排写入，三位同事只读；普通讨论不替代关口确认 |
| 隔离会话目录 | `.claude-agent-config/isolated/<路径摘要>/<角色>/` | 新项目按项目＋角色存 SDK 会话；禁用自动记忆注入，原文不跨项目共享 |
| 人员与建项请求 | `data/team.json`、`data/project-registry.json` | 身份/职责、项目分工、建群重试信息 |
| 共享执行名额 | `data/agent-capacity/` | 当前进程的执行与排队记录，管理服务与团队服务共用 |
| 角色与技能 | `prompts/`、`team-skills/` | 起步包提供的原文 |

## 开放团队包结构

```text
包目录 / .team.json / GitHub 固定提交
  → 清单与路径校验 → data/packages/<包>/<版本>/<摘要>
  → 项目锁定 → 通用编排 task / gate / plan / done
                  ↓                    ↓
          角色提示词 + Skill       可信身份与人工确认
                  ↓
          原 runAgent + 全局并发名额
                  ↓
        独立项目 Workspace / SDK 会话
```

| 模块 | 文件 | 负责 |
| --- | --- | --- |
| 标准与计划校验 | `src/packages/schema.mjs` | 严格字段、角色/技能/产物引用、可达性、分支、计划依赖与并行写冲突 |
| 安装与分享 | `store.mjs`、`scripts/team-pack.mjs` | 文件白名单、内容摘要、固定来源下载、不可变安装、导出与干净重新导入；工作台目录短缓存 3 秒，安装时失效，正式操作仍核对包摘要 |
| 飞书文档 | `documents.mjs`、`src/feishu-documents.mjs` | 按声明产物同步草稿/交付/完成版本；旧草稿续传后追上当前版本；官方 Markdown 转文档块；项目群协作者、独立正文版本及批次幂等续传；新旧版本评论分页回流本项目 context，不推进关口。映射在 data/project-documents，正文编辑不回写本地 |
| 通用编排 | `engine.mjs` | 固定步骤与受约束计划、持久化、局部重试、确认人校验、只读问答；群里记录简短回复，完整任务交接串行写入 context/task-history.json |
| 项目状态与增量游标 | `project-state.mjs`、`src/workbench/change-feed.mjs` | SQLite WAL 与 5 秒锁等待；项目分行提交、工作台按游标读取变化，不因页面刷新重扫所有项目 |
| 卡片任务与产物名 | `presentation.mjs`、`src/project-labels.mjs` | 从计划依赖显示当前任务；文档入口使用初稿、编辑稿等产物名称；群名取团队简称与项目主题，同名编号由项目管理持久化 |
| SDK 适配 | `runtime.mjs`、`src/agents/run.mjs` | 每角色 Skill 插件、成功加载回执、团队能力目录、项目文件权限、结构化计划、原共享 SDK 与全局名额 |
| 项目档案 | `archive.mjs`、`src/workbench/archives.mjs`、`web/team-archive.mjs` | 从最终确认节点反查成果；只读 AI 整理摘要、标签与带依据的生命周期；`GET/POST /api/packages/archive`；缓存 `data/project-archives/`，记录变化后重新整理；旧网页走 `/api/project-archives` 只读投影，原编排保持不变 |
| 成品检查 | `delivery-quality.mjs`、`engine.mjs` | 最终 Markdown 的结构与独立内容检查，实际 Read 回执和文件摘要校验；原角色最多两轮修正，不跳过原确认关口 |
| 来源与确认审计 | `evidence.mjs`、`engine.mjs` | 宿主保存网页缓存、抓取时间、摘要与确认入口；角色只读；工作台 evidence 接口展示 |
| 公开资料工具 | `research.mjs` | 来源抓取、文本提取、可选 Brave / 免费 Bing RSS 搜索、PDF 原文提取；DNS 固定、内网拦截、重定向逐次校验 |
| 本地研究计算 | `research-local.mjs` | Poppler PDF 按物理页提取、关键词定位；有限数字计算与明确口径，不执行模型代码；临时 PDF 用后清理 |
| 飞书绑定与新需求 | `bindings.mjs`、`lobby.mjs` | 本机角色映射、缺失机器人扫码、协调者收到新目标后经确认建群、建项讨论迁入 |
| 工作台 | `http.mjs`、`web/teams.*` | 首屏四列看板、头像浮窗、角色任务档案、完整对话及交付时间线，`web/team-board.mjs` 聚合真实项目状态，`web/team-ui.mjs` 渲染文稿与任务索引，`web/role-portraits.mjs` 共享身份头像，`web/cyber.css` 统一主题，`web/team-entry.mjs` 将身份落入底部角色栏；生态切换、锁定版本、Skill 原文、实际任务依赖、产物与确认；同源保护、服务端身份、HTML 沙箱 |
| 扫码连接 | `connections.mjs`、`src/setup/register.mjs`、`src/setup/qr-page.mjs` | `/api/packages/connect` 启动，`/connect/<包>/index.html` 展示数字生命资料与二维码，status.js 刷新；已连接角色复用凭据查看身份；成功串行保存 .env 与绑定，`feishu.connectCredentials` 动态连接各团队专属角色；全员 ready 后通过 `web/chamber-handoff.mjs` 进入一次性工作台转场 |
| 内置团队 | `team-packages/`、`newtype.mjs` | 网页包源；TradingAgents 固定提交、五角色十六技能适配及重建脚本 `scripts/adapt-tradingagents.mjs`；Newtype 固定来源适配，不执行上游宿主安装器 |
| 作者工具 | `skills/team-packager/SKILL.md`、`examples/team-package/` | 保真映射、声明分享范围、验证、导出与第四包复现 |

原项目状态仍在 `data/state.json`，只读归档展示；团队包项目在 `data/package-projects.sqlite`，旧 `package-projects.json` 首次导入后保留作回退副本。新项目统一进入团队包 DAG，旧三位机器人启动时绑定筑页包供旧安装复用。工作台统一汇总，两者不会接管对方项目。团队群同事数由本机已配置凭据和包绑定决定，管理员服务的就绪检查不再固定三个机器人。

## 外部系统

| 系统 | 怎么连 | 第几步 |
|---|---|---|
| 飞书开放平台 | 长连接（程序主动连出去，不用公网地址） | 1、2、6 |
| 模型接口 | 兼容 Claude 的接口：Anthropic、火山方舟、DeepSeek 等 | 3 |
| 服务器（可选） | 先收集 SSH 信息，远端标准 setup 安装 systemd 用户服务；已有 Docker 方式继续保留。二选一，端口只监听服务器本机，SSH 隧道打开工作台 | 8 |
| 无头 Chrome | 截一览图放进卡片（`.env` 的 `CHROME_PATH`） | 6 |

文档补充规则与发布外观由 `src/document-format.mjs` 提供：正式 SDK 任务附加写作要求，团队包文档同步使用正文标题并整理 frontmatter；专业 Skill、文件契约与工作流保持原样。详见 [文档与飞书呈现补充规范](../../reference/document-presentation.md)。

图文发布由 `src/document-visuals.mjs` 准备：有界数据生成固定图形、项目内图片真实路径校验及冻结；`packages/documents.mjs` 将素材快照保存在待发布版本，`feishu-documents.mjs` 在创建图片块后上传、绑定并回读 token。正文批次、图片块号、上传回执和完成状态一起落盘，失败后从原位置续传。缓存位于 `data/document-assets/<项目号>`。图文 Skill 在 `skills/illustrated-documents/`，GitHub 指南示例插图由 `scripts/render-document-examples.mjs` 重建。

## 命名与阶段审核

参见 [命名与审核模式](../../guides/naming-and-review.md)。`src/project-labels.mjs` 管理项目短名与卡片标题；`src/packages/engine.mjs` 在原团队包依赖图外增加可选审核暂停，`src/agents/run.mjs` 的 review 模式提供隔离只读审核。安装命令 `node setup.mjs review human|auto` 只影响新团队包项目，旧项目和原始网页引擎不自动改方式。

## 群聊协调与受控交接

`events.mjs` 保留 parent/root 消息引用和附件元数据；`packages/group-routing.mjs` 定义只读路由契约；`packages/engine.mjs` 的 groupMessage 管理逐群队列、分派回执与独立补充确认。旧网页项目已冻结为只读档案，不再接入群消息协调。确认补充写入项目 context/confirmed-inputs.json，当前任务经 control.steer 接收；已有成果修改回到原 reject 入口。路由判断、普通讨论与审批记录严格区分。

工作台显示态：`engine.mjs` 仅在内存维护 `liveActivities`，对外提供群聊回复、协调分派与独立审核的执行/排队状态，结束即移除，不写入项目状态或改变阶段。正式任务沿用 `activities` 与 `running`；旧网页项目沿用 `activeRole`、`queuedForAgent`。浏览器每三秒刷新，角色可关联多个项目；默认回到上次选择的团队。

## 工作台 V2 数据补充

- `src/workbench/history.mjs`：按项目过滤完整消息文件，以文件位置分页；卡片更新回填原卡片位置，不冒充新对话。`/api/messages?paginated=1` 支持向前游标及已加载卡片更新，旧接口行为保留。
- `src/packages/prompt-editor.mjs`：团队级保存锁、当前版本校验、复制到临时包、只修改目标角色提示词及清单版本、标准校验安装；旧项目继续用原摘要。`POST /api/packages/prompt` 沿用同源与管理员令牌约束。
- `engine.mjs`：成功记录补充任务名与输出引用，失败尝试放独立 `attempts`；产物补充文件更新时间、标题与作者关联。它们只用于展示，不替换 workflow 的成功标记或阶段表。
- `web/teams.*`：头像浮窗与横滑、提示词编辑、Skill 目录、历史任务、项目聊天及产物阅读窗；输入草稿与阅读位置按项目保留。

### 紧凑工作台与身份关联

- `directory.mjs` 的 `samePerson` / `equivalentPeople` 关联扫码和群聊产生的同人记录，保留历史人员编号；同应用 open_id 才可比较。
- `manager.mjs` 在服务端识别系统管理员；管理员可处理任意项目当前操作，其他成员仍按原确认人执行。`context/discussion.md` 单列管理员最新明确意见，不把聊天变成批准。
- `POST /api/packages/name` 调用 `engine.renameProject`、`manager.renameProject` 和 `feishu.renameChat`；同步项目/群/工作区名称，保留原工作流和历史名。
- 工作台消息通过飞书发送后只记一条用户记录，保存回执 ID；管理员助手使用的 `/api/message` 同样处理。飞书入站继续按消息 ID 去重，前端由 SSE 和轮询更新。
- 四列看板采用紧凑项目卡，底部职业头像点击直达角色页；交付物时间线显示文稿、作者头像和外链。操作按钮、文稿入口、历史动作分开呈现。

管理员用 `steward.mjs` 接续原 SDK 会话；`src/admin/context.mjs` 仅在首次启动提供近期交流索引，完整历史由 conversation_history 按需检索；`src/agents/usage.mjs` 从累计用量计算本次增量。`team-lab-tools.mjs` 默认给试跑摘要，按需读取完整轨迹。`data/admin/usage.jsonl` 保存本轮输入、缓存读写和输出，不记录模型推理或对话正文。


### Wiki 知识层

- `src/knowledge/schema.mjs`：团队包可选 knowledge 契约，与原 workflow 独立。
- `src/knowledge/wiki.mjs`：团队页跟随包锁；项目路径摘要/管理员身份摘要分区，版本不可变、当前页原子更新，关键词检索和正文分页。
- `src/knowledge/tools.mjs`：角色 knowledge.lookup 与正式任务的 remember；无全库注入，记忆写入固定为 proposed。
- `src/admin/knowledge-tools.mjs`：私聊 Wiki 维护、团队草稿原子编辑、完整可见历史检索；个人记忆不会交给群聊角色。
- `src/agents/run.mjs`：为各角色挂载当前项目知识工具；`src/packages/runtime.mjs` 传递锁定团队页。原文件权限、并发和阶段表不变。
- `data/knowledge/projects/<真实路径摘要>/<project|collaboration>/` 与 `data/knowledge/administrators/<身份摘要>/collaboration/`：当前版本索引及 revisions，不纳入分享包。

- `src/admin/history.mjs`：原生整理前将旧 SDK 会话的用户/助手文本归档，排除推理和工具载荷；作为 conversation_history 的可追溯来源。管理员上轮上下文超过32k 时在下轮前整理，记录一次性成本、前后大小与失败冷却。`snapshot:false` 让下一轮读取当前角色规范，同时保留会话历史。
