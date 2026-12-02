# 配置参考

配置放在服务根目录 `.env`，由 setup 创建并维护为 0600。常规修改后等待任务空闲，再 `npm stop`、`npm start`；审核默认方式通过 setup 修改后对新项目生效。密钥不提交到 Git。

## 基础服务与模型

| 变量名 | 默认值 | 是否必填 | 作用 |
| --- | --- | --- | --- |
| `TEAM_MODE` | 新安装 `packages` | setup 自动写入 | 新项目使用团队包；旧 `basic/projects` 见迁移指南 |
| `MODEL_BASE_URL` | 无 | 是 | 主模型 Anthropic 兼容地址，供 SDK 使用 |
| `MODEL_API_KEY` | 无 | 是 | 主模型 API Key |
| `MODEL_NAME` | 无 | 是 | 默认模型，需支持工具调用与结构化输出 |
| `MODEL_FAST_NAME` | `MODEL_NAME` | 否 | Pi 路由与快模型任务使用的模型 |
| `MODEL_STRONG_NAME` | `MODEL_NAME` | 否 | 团队包强模型档位；Pi 文本任务与审核模型 |
| `PREVIEW_PORT` | `4870` | 否 | 工作台端口；页面预览用下一个端口，setup 遇占用会改写 |
| `PREVIEW_HOST` | `127.0.0.1` | 否 | 监听地址；容器中设 `0.0.0.0` |
| `PUBLIC_WORKBENCH_BASE` | 按本机端口生成 | 否 | 卡片和网页中的工作台链接前缀 |
| `PUBLIC_PREVIEW_BASE` | 按本机端口生成 | 否 | 页面预览链接前缀 |
| `CHROME_PATH` | 平台探测 | 否 | 本机 Chrome/Chromium 路径，用于截图和结构化配图 |
| `TEAM_REVIEW_MODE` | 新安装 `human` | 否 | `human` 人工确认、`auto` 独立审核或 `workflow` 仅原工作流关口；创建项目时锁定 |

## Pi 轻量执行

当前集成开放三种接口协议，不等于开放 Pi 上游所有供应商的配置入口。SDK 仍使用主接口；主接口需兼容 Anthropic。

| 变量名 | 默认值 | 是否必填 | 作用 |
| --- | --- | --- | --- |
| `MODEL_PI_API` | `anthropic-messages` | 否 | 也支持 `openai-completions`、`openai-responses` |
| `MODEL_PI_BASE_URL` | `MODEL_BASE_URL` | 否 | Pi 独立网关地址 |
| `MODEL_PI_API_KEY` | 同地址时 `MODEL_API_KEY` | 地址不同时必填 | 独立网关凭据；主密钥不回退到不同地址 |
| `MODEL_PI_REASONING_EFFORT` | 未设置 | 否 | `openai-completions` 接 Ollama Qwen 时设为 `none`，关闭默认推理以缩短普通问答；其他值暂不支持 |
| `PI_ROUTE_RUNTIME` | `pi` | 否 | 设 `sdk` 将协调路由切回 SDK |
| `PI_CHAT_RUNTIME` | `pi` | 否 | 设 `sdk` 将普通项目问答切回 SDK |
| `PI_REVIEW_RUNTIME` | `pi` | 否 | 设 `sdk` 将独立审核切回 SDK |
| `PI_ARCHIVE_RUNTIME` | `pi` | 否 | 设 `sdk` 将档案整理切回 SDK |
| `PI_WORK_MAX_OUTPUT_TOKENS` | `12000` | 否 | 单轮文本任务输出上限，整数 `4096–32768`，还受模型能力限制 |
| `PI_ROUTE_MAX_TURNS` | `4` | 否 | 路由最大轮次，整数 `1–200` |
| `PI_CHAT_MAX_TURNS` | `8` | 否 | 问答最大轮次，整数 `1–200` |
| `PI_REVIEW_MAX_TURNS` | `24` | 否 | 审核最大轮次，整数 `1–200` |
| `PI_ARCHIVE_MAX_TURNS` | `24` | 否 | 档案整理最大轮次，整数 `1–200` |
| `PI_WORK_MAX_TURNS` | `40` | 否 | 文本工作最大轮次，整数 `1–200` |
| `PI_VISION_MAX_TURNS` | `2` | 否 | 识图最大轮次，整数 `1–200` |

Pi 只读任务失败时可回退 SDK。达到预算、轮次、超时或主动停止时直接返回；文本任务已成功写文件后失败，也不自动重跑 SDK。纯文本工作由包节点 `execution: "pi"` 显式选择，默认任务仍走 SDK。

## 并发与费用

| 变量名 | 默认值 | 是否必填 | 作用 |
| --- | --- | --- | --- |
| `AGENT_CONCURRENCY` | `3` | 否 | 正式 SDK 通道并发，整数 `1–32` |
| `FAST_CONCURRENCY` | `16` | 否 | Pi 通道并发，整数 `1–64` |
| `AGENT_PROJECT_BUDGET_USD` | 未启用 | 否 | 单项目模型费用估算阈值，正数美元 |
| `MODEL_INPUT_USD_PER_MTOK` | 无 | 启用预算时必填 | 未缓存输入价格，正数美元/百万 token |
| `MODEL_OUTPUT_USD_PER_MTOK` | 无 | 启用预算时必填 | 输出价格，正数美元/百万 token |
| `MODEL_CACHE_READ_USD_PER_MTOK` | 输入价格 | 否 | 缓存读取价格，正数美元/百万 token |
| `MODEL_CACHE_WRITE_USD_PER_MTOK` | 输入价格 | 否 | 缓存写入价格，正数美元/百万 token |

管理员有固定 1 个专用名额。三个通道分别协调，Pi 回退 SDK 前释放快车道。

预算按配置价格和模型回报用量估算，保存于 `data/agent-budget/usage.sqlite`；识图计入所属项目，Pi 消耗先扣除再决定 SDK 回退额度。多模型共用这组价格，宜按实际接口选取保守价格。并发调用或供应商漏报用量可能超出阈值，因此它不是服务商硬扣费上限。管理员卡片的 token 统计也不等于最终账单。

## 搜索与附件

| 变量名 | 默认值 | 是否必填 | 作用 |
| --- | --- | --- | --- |
| `BRAVE_SEARCH_API_KEY` | 未配置 | 否 | Brave 搜索凭据；未配使用免费 Bing RSS |
| `MODEL_VISION_NAME` | 未配置 | 识图时需要 | Pi 网关上的视觉模型，必须支持图片输入 |

PDF 文字提取通过宿主 `pdftotext`（Poppler），不使用环境开关。XLSX、CSV 和文本直接提取；单条最多处理 3 个附件、每个 8 MB。扫描件 PDF、旧 `.xls`、音视频目前没有解析器。

本项目没有自定义代理环境变量协议；不要把 `MODEL_*_BASE_URL` 当作系统 HTTP 代理地址。网络受限时检查实际服务进程访问 npm、飞书和模型域名的能力。公开资料工具的网络规则见[访问模型](../architecture/security-model.md)。

## 飞书身份与内部变量

| 变量名 | 默认值 | 是否必填 | 作用 |
| --- | --- | --- | --- |
| `FEISHU_ADMIN_APP_ID`、`FEISHU_ADMIN_APP_SECRET` | 无 | 管理员私聊需要 | 管理员机器人凭据，扫码自动保存 |
| `FEISHU_ADMIN_OPEN_ID` | 无 | 管理员私聊需要 | 扫码管理员的可信身份 |
| `FEISHU_PRODUCT_*`、`FEISHU_DESIGNER_*`、`FEISHU_DEVELOPER_*` | 无 | 仅旧安装 | 原网页机器人凭据；新团队包不要求填写 |
| `TEAM_SERVICE_MANAGED` | 系统启动器设置 | 否 | 容器/守护模式恢复团队子进程，compose 已配置 |
| `SERVICE_LOG_FILE` | 启动器设置 | 否 | 管理服务日志路径 |

团队包凭据由 `bots` 按包和角色生成并绑定，不手工猜变量名。`ADMIN_WORKBENCH_TOKEN` 是进程生成的内部代操作凭据，不是工作台登录密码。`MODEL_VISION_INPUT` 是视觉适配器内部标记，无需配置。`APP_DB_PATH`、`MIGRATION_PATH` 是应用容器运行变量，不是团队服务安装项。

已有 `ANTHROPIC_BASE_URL`、`ANTHROPIC_AUTH_TOKEN` / `ANTHROPIC_API_KEY`、`ANTHROPIC_MODEL` 的终端可执行 `node setup.mjs --use-anthropic-env` 导入；以最终写入 `.env` 的值为准。

完整应用的业务变量由每个项目的工作台“应用配置”单独管理，不写入团队服务根目录的 `.env`。`APP_DB_PATH`、`MIGRATION_PATH`、`PORT`、`NODE_ENV` 由平台保留。配置文件位于本机 `data/app-env/<项目ID>.env`，权限为 0600；工作台只显示变量名。
