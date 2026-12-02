# 安装并连接飞书

本教程在一台 macOS 或 Linux 电脑上安装服务，再连接一支团队。服务器用户先在目标机器完成[部署准备](03-deploy.md#linux-服务器)，然后从第 2 步继续。

## 准备

- Node.js 24+、Git，能访问 npm、模型接口和飞书服务。
- 可在所属飞书组织创建应用的账号，以及飞书手机版扫码。
- 支持工具调用和结构化输出的 Anthropic 兼容接口地址、API Key、模型名。Pi 的独立模型接口可在安装后配置。

## 1. 获取代码并选择运行位置

```bash
git clone https://github.com/pengcong2020520/feishu-ai-team-starter.git
cd feishu-ai-team-starter
node setup.mjs mode packages
node setup.mjs deploy local
node setup.mjs
```

所有后续命令都在仓库根目录执行。`setup` 创建权限为 0600 的 `.env`，在后台安装依赖，并输出下一步；每完成一项，再运行它继续。首次无需手动 `npm install`。

## 2. 配置模型

用编辑器打开 `.env`，填写这三个字段，保存后运行 `node setup.mjs`：

```dotenv
MODEL_BASE_URL=你的Anthropic兼容接口地址
MODEL_API_KEY=你的密钥
MODEL_NAME=你的模型名
```

地址使用服务商提供的 Anthropic 兼容地址，不是聊天网页地址。模型检查通过后继续安装依赖；如果依赖仍在安装，按提示稍后重跑 `node setup.mjs`。接口类型和 Pi 独立配置见[配置参考](../reference/configuration.md)。

## 3. 连接管理员助手

当 setup 提示补建管理员时执行：

```bash
node setup.mjs scan
```

在弹出的页面用飞书手机版扫码并确认。这一步在团队包模式只创建管理员助手；扫码人获得管理员身份。setup 安装常驻服务，并在需要时自动重启以连接助手。扫码中断可重跑，已经保存的身份会复用。

Linux 用户按输出启用 `loginctl enable-linger`，再运行 `node setup.mjs`。看到“开放团队包服务已就绪”后进入下一步。

## 4. 安装一支团队并连接角色

下面以三角色网页团队为例：

```bash
node scripts/team-pack.mjs install team-packages/web-studio
node scripts/team-pack.mjs bots web-studio
```

逐个扫描页面里的三个角色二维码。连接完成后打开工作台，选择筑页。团队包安装定义，`bots` 创建和连接角色，二者是不同步骤。

选择其他团队时，只替换上面两条命令：

| 团队 | 安装命令 | 连接命令 |
| --- | --- | --- |
| 筑域：完整应用，5 角色，需 Docker | `node scripts/team-pack.mjs install team-packages/app-studio` | `node scripts/team-pack.mjs bots app-studio` |
| 观澜：公开资料投研，5 角色 | `node scripts/team-pack.mjs install team-packages/investment-lab` | `node scripts/team-pack.mjs bots investment-lab` |
| 文枢：内容生产，8 角色 | `node scripts/team-pack.mjs install newtype` | `node scripts/team-pack.mjs bots newtype-editorial` |

文枢会联网下载固定上游版本并保留 SUL 来源声明。PDF 阅读需安装 Poppler；完整应用需可用 Docker。只安装所需团队即可；`init` 是三包批量安装命令，不包含筑域。
安装筑域时会立即检查 Docker 和固定运行镜像；镜像未在本机时，首次应用测试会下载。可运行 `node scripts/team-pack.mjs doctor app-studio` 重新检查。下载受阻见[故障排查](../reference/troubleshooting.md#国内网络下载)。

## 5. 确认连接与权限

打开 setup 输出的地址，默认 [http://127.0.0.1:4870](http://127.0.0.1:4870)。看到所选团队、全部角色和已连接状态后，私聊管理员发送“状态”，应收到状态卡。首次看板没有项目属于正常情况。

标准扫码会申请相应权限。企业审批或复用旧应用时，在飞书开放平台检查并发布权限变更：

| 能力 | 应用与权限 |
| --- | --- |
| 消息与附件 | 角色机器人：`im:message`、`im:message:send_as_bot`、`im:message.group_at_msg:readonly`、`im:resource` |
| 连续讨论与项目群 | 团队角色：`im:message.group_msg`、`im:message.p2p_msg:readonly`、`im:chat:readonly`、`im:chat:create`、`im:chat.members:write_only` |
| 成果文档 | 协调机器人：`docx:document`、`docs:permission.member:create`、`docs:document.media:upload` |

应用需启用机器人能力、对使用者可见；消息通过长连接接收，无需公网 Webhook。组织权限不足时由飞书管理员批准。文档与附件的操作效果见[使用指南](../guides/attachments-and-docx.md)。

继续：[完成第一个项目](02-first-project.md)。出现问题查[故障排查](../reference/troubleshooting.md)。
