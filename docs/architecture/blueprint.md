# 架构与数据流

现行新项目由团队包声明的 DAG 编排。飞书和工作台共享同一份项目状态；Pi、Claude Agent SDK 与平台 Hook 承担不同执行任务。旧网页引擎只用于读取历史档案。

```mermaid
flowchart TB
    F[飞书长连接] --> M[消息记录与身份识别]
    W[工作台 HTTP] --> M
    A[管理员私聊] --> ADM[管理员 SDK 与团队草稿工具]
    M --> E[团队包 DAG 引擎]
    PACK[不可变包：角色 / Skill / workflow / workspace / Wiki] --> E
    E --> PI[Pi 快通道]
    E --> SDK[SDK 正式任务通道]
    ADM --> LAB[隔离试跑]
    LAB --> E
    E --> V[只读交付验证]
    E --> H[平台 Hook：应用测试 / 部署]
    E <--> DB[SQLite 项目状态与变化游标]
    E --> EV[SQLite 项目事件账本]
    E --> EF[审批与合规反馈 JSONL]
    E <--> FS[项目工作区 / 对话 / 知识]
    E --> DOC[飞书文档发布与评论同步]
    DB --> SSE[增量通知]
    SSE --> W
```

## 模块职责

| 模块 | 入口 | 负责什么 |
| --- | --- | --- |
| 管理服务 | `src/admin/main.mjs`、`supervisor.mjs` | 启动团队子进程、恢复异常退出、管理员连接 |
| 飞书接入 | `src/main.mjs`、`src/feishu.mjs`、`src/attachments/` | 连接机器人、接收入站消息、附件提取、卡片动作 |
| 团队协议与版本 | `src/packages/schema.mjs`、`store.mjs` | 包校验、不可变版本与摘要；目录短时缓存 |
| 项目编排 | `src/packages/engine.mjs` | DAG 节点、规划依赖、关口、重试、任务状态 |
| 执行与并发 | `src/agents/run.mjs`、`capacity.mjs` | Pi / SDK 分流、三个独立执行通道、取消与回退 |
| 费用 | `src/agents/budget.mjs`、`pi-guard.mjs` | 持久化用量、剩余额度、轮次限制 |
| 应用运行 | `src/packages/` 中的 application 模块 | 源码摘要、容器迁移与测试、部署和回滚 |
| 管理员团队调试 | `src/admin/team-lab*.mjs`、`team-trial-worker.mjs` | 草稿差异、隔离试跑、应用和导出 |
| Wiki | `src/knowledge/` | 分区知识、版本、检索与协作记忆 |
| 工作台 | `src/preview.mjs`、`src/packages/http.mjs`、`web/` | 项目、角色、对话、交付预览、档案 |
| 飞书文档 | `src/feishu-documents.mjs`、`src/packages/documents.mjs` | 产物发布、素材、版本与评论回流 |
| 短视频增长包 | `team-packages/short-video-growth/`、`src/packages/growth-validators.mjs` | 四镜结构化演示、局部质检、变体预览与逐数归因 |
| 安装 | `setup.mjs`、`src/setup/` | 模型、身份扫码、部署位置与常驻服务 |

## 一次任务怎样完成

项目创建时锁定团队包及审核模式。引擎读取节点、角色、依赖和文件契约，派发当前可执行任务；计划型节点先生成并校验任务计划，再执行具体工作。收到结果后进行只读交付检查，进入下一节点或等待确认。

项目事件账本按项目保存阶段变化、任务完成或失败、确认和飞书入站消息的轻量记录。同一任务的每次重做单独留痕；阶段、任务和确认事件与项目状态在同一个 SQLite 事务中提交。飞书消息按消息 ID 去重，事件只保留消息预览与原消息引用。原始讨论和交付文件仍在各自的存储位置。当前账本用于追溯和后续上下文组装，DAG 仍由项目状态推进。

群聊路由与回复由编排层组合当前项目状态、最近任务和关口决定、本角色已确认补充、近六条讨论，以及事件账本中与问题相关的较早发言。近期任务直接取项目状态，避免群消息过多时被事件窗口挤走。事件引用不替代原话；需要核对细节时仍可读取本项目原始讨论和文件。路由与回复只读取所属项目的事件，团队包 workflow 不因聊天而改变。

正式任务和独立审核在调用模型前生成角色专属的当前任务简报，包含项目目标、关口决定、相关事件及近期讨论。Agent 首先读取简报和本节点所需产物；历史原文仍在项目讨论文件中供核对。现有 SDK 角色会话继续按项目隔离并在该角色后续任务中接续。

近期消息从记录文件尾部读取；项目讨论文件按消息游标追加，重启后从游标接续。项目改名或旧文件没有游标时会重新生成一次。完整讨论仍可用于档案和人工核对，不随每次群聊问答进入模型。

验证器不启动容器。应用测试、部署属于独立平台 Hook，成功回执随节点访问保存；同次访问重试复用成功结果。测试 Hook 先产生真实回执，再检查文件契约；发布核对已测试源码摘要，源码变化需重新测试。详见[完整应用](../guides/fullstack-apps.md)。

管理员试跑复用同一引擎和独立工作区，模拟关口明确记为测试。在 `node.release === true` 的关口停下，finally 清理本次试跑容器；“发布前检查通过”不等于应用已上线。

拾光团队包沿同一 DAG 引擎运行：拆解官产出蓝图，质检官只退回不合格镜头并制作三组自包含 9:16 HTML 分镜，归因官从模拟 24 小时原始指标中逐数裁决。合规词、肖像授权、去重种子、外链和数值一致性由只读校验器检查；`scale-l3` 进入不可由自动审核跳过的人工审批关口。通过、改参、驳回和过期决定由引擎保存，改参后的最终值进入复盘；HTML 产物只在隔离的 4871 端口开放。

## 执行通道与模型

Pi 负责路由、问答、只读审核、档案及显式声明的文本任务；SDK 负责默认正式任务与代码。管理员 SDK 有独立通道。默认并发为正式任务 3、Pi 16、管理员 1，跨进程名额按通道协调。

Pi 普通失败回退 SDK 时先释放快通道并扣除已用费用；成功写入后的失败、超预算、超轮次、超时或停止不自动重跑。模型接口和预算值以[配置参考](../reference/configuration.md)为准。

## 数据与同步

| 数据 | 位置 |
| --- | --- |
| 团队包项目状态与事件账本 | `data/package-projects.sqlite` |
| 工作台变化游标 | `data/workbench-changes.sqlite` |
| 项目费用估算 | `data/agent-budget/usage.sqlite` |
| 原始消息与工作区 | `data/messages/`、`workspace/<项目号>/` |
| 运行期知识和协作记忆 | `data/knowledge/` |
| 管理员对话与试跑 | `data/admin/journal.jsonl`、`data/admin/team-lab/` |
| 飞书文档映射 | `data/project-documents/` |
| 结构化审批回流 | `data/eval-feedback.jsonl`；项目内另有 `context/approvals.json` 与改参后的 `context/last-approval-decision.json` |

SQLite 使用 WAL 与忙等待；项目状态按变更写入，工作台用游标补齐变化。团队目录短时缓存减少重复加载，执行时仍校验锁定包。消息和工作区文件保留原始记录，不由档案摘要替代。详见[增量同步](incremental-sync.md)和[访问权限](security-model.md)。

## 短视频四侧边界

本仓 `feishu-ai-team-starter` 负责飞书协作、轻量结构化分镜、HTML 模拟器、确定性校验与审批回流；`crewOS` 承接真实 FFmpeg 渲染、VLM 抽帧、语音转写和真实媒体或投放执行；`eval-trace` 可在后续接入 `data/eval-feedback.jsonl` 做评测回归，目前没有自动导入链路。第四侧是门店及其广告平台的真实授权、素材、指标与资金执行记录，须由外部系统核验后输入，演示夹具不能冒充这些记录。这四侧通过明确文件和人工关口交接，本仓没有引入媒体重依赖或真实广告扣费接口。

历史设计与实现保存在[归档](../archive/README.md)，不代表当前新项目运行路径。
