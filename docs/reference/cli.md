# 命令参考

以下命令在仓库根目录运行，使用 Node.js 24+。首次完整顺序见[安装教程](../getting-started/01-install-and-feishu.md)。

## 安装与服务

| 命令 | 用途与条件 |
| --- | --- |
| `node setup.mjs` | 创建配置、安装依赖、检查模型并推进下一步；可能启动服务 |
| `node setup.mjs mode packages` | 选择新团队包安装；含旧项目时按迁移指南处理 |
| `node setup.mjs deploy local` | 记录在本机运行；后续 setup 安装常驻服务 |
| `node setup.mjs deploy server --host <主机> --user <账号> [--port 22] [--path /opt/feishu-team] [--identity-file <路径>]` | 记录远端信息并输出步骤，本命令本身不上传代码 |
| `node setup.mjs deploy server --here` | 在目标服务器记录本地执行，再跑 setup |
| `node setup.mjs model --base-url <地址> --model <模型> --key-file <文件>` | 写入并检查模型；读取后删除密钥文件，可只更新部分字段 |
| `node setup.mjs --use-anthropic-env` | 导入终端已有 Anthropic 变量 |
| `node setup.mjs scan` | 继续扫码；团队包模式补管理员，团队角色另用 bots |
| `node setup.mjs review human` / `auto` / `workflow` | 设置新项目默认审核方式；`workflow` 只保留团队包原有关口 |
| `node setup.mjs status` | 查看搭建进度；仍会初始化配置，已选部署时可能触发依赖准备 |
| `node setup.mjs resume <编号>` | 恢复正在等待重试的项目，要求服务已运行 |
| `node setup.mjs service status` | 显示系统服务信息 |
| `node setup.mjs service uninstall` | 停止并移除自启，保留项目数据 |
| `npm start` / `npm stop` / `npm run status` | 启动、停止、查询服务 |

`setup.mjs` 没有 `--help` 子命令；不要把试跑它当作只读帮助查询。旧 `mode basic`、`mode projects` 与 `upgrade-projects` 用于[旧安装](../guides/migration-from-legacy.md)。

## 团队包

统一前缀为 `node scripts/team-pack.mjs`；无参数时打印用法。

| 子命令 | 用途 |
| --- | --- |
| `install <目录或.team.json或GitHub固定提交目录链接>` | 校验并安装不可变团队版本 |
| `install newtype` | 下载并适配固定 Newtype 提交，包 ID 为 `newtype-editorial` |
| `list` | 列出本机安装的团队版本 |
| `bots <包ID>` | 需要时启动服务并打开角色扫码页 |
| `doctor <包ID>` | 检查已安装应用团队的 Docker 服务与固定运行镜像；只读，不拉取镜像 |
| `bind <包ID> <角色ID> <已有机器人键>` | 绑定本机已有凭据 |
| `validate <目录>` | 检查协议、文件与声明，不运行模型 |
| `export <目录> <输出.team.json>` | 导出声明文件与清单 |
| `verify-export <目录>` | 在临时目录验证导出与重装一致，不连接飞书 |
| `init` | 安装筑页、观澜、文枢三包；复用现有网页角色，不包含筑域 |

## 开发检查

| 命令 | 覆盖范围 |
| --- | --- |
| `npm ci` | 按锁文件安装开发依赖 |
| `npm test` | 离线自动测试；真实 Docker 测试默认跳过 |
| `npm run smoke` | 语法、替身服务与 setup 初始步骤 |
| `node scripts/check-doc-links.mjs` | 仓库 Markdown 本地链接 |
| `npm run check:legacy` | 只读旧引擎冻结清单 |
| `RUN_APP_LIVE=1 node --test test/app-studio-live.test.mjs` | 实际 Docker 迁移、测试、HTTP 与回滚；模型生成和人工关口使用替身 |

真实团队任务和管理员试跑会调用配置的模型并产生费用；飞书真人消息测试需从真实账号发起。
