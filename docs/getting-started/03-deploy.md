# 部署与常驻

模型调用、团队编排和工作区运行在你选择的机器上。飞书负责消息交互。需要全天在线时，使用持续联网的 Linux 服务器；本机休眠、关机或断网期间机器人会离线。

## 本地电脑

在代码目录执行 `node setup.mjs deploy local`，然后按照[安装教程](01-install-and-feishu.md)完成模型、管理员和团队连接。setup 自动安装系统服务：

| 系统 | 常驻方式 | 自启动范围 |
| --- | --- | --- |
| macOS | 当前用户 LaunchAgent | 登录后启动，异常退出恢复 |
| Linux | systemd 用户服务 | 启用 linger 后可无人登录开机运行 |
| Windows | 暂无原生常驻安装器 | 使用 Linux 服务器 |

Linux 在服务账号下执行 `loginctl enable-linger`，用 `loginctl show-user "$USER" -p Linger` 确认。权限不足时请系统管理员处理。

## Linux 服务器

1. 准备普通服务账号、Node.js 24+、Git、联网能力及可写代码目录，确保该账号能使用 systemd 用户服务。
2. SSH 登录目标机器，在选定目录克隆仓库并进入目录。
3. 执行下面的命令，然后继续安装教程的模型与扫码步骤：

```bash
node setup.mjs mode packages
node setup.mjs deploy server --here
node setup.mjs
```

如果由 Coding Agent 远程搭建，可以先在本机运行下列命令记录目标信息；它只保存计划并输出步骤，代码安装仍需通过 SSH 执行：

```bash
node setup.mjs deploy server --host example.org --user ubuntu --port 22 --path /opt/feishu-team
```

有单独 SSH 密钥时追加 `--identity-file <本机密钥路径>`。首次 SSH 连接核对主机指纹。

管理员扫码时，服务器会打印临时二维码端口。电脑通过 `ssh -N -L <端口>:127.0.0.1:<端口> ubuntu@example.org` 转发后打开该地址。团队角色的扫码页由工作台提供，使用下列隧道访问：

```bash
ssh -N -L 4870:127.0.0.1:4870 -L 4871:127.0.0.1:4871 ubuntu@example.org
```

端口以 setup 输出为准。服务器上运行 `bots <包ID>` 即使不能自动打开本机浏览器，也会打印页面地址；在电脑的隧道连接中打开即可。

## 日常操作

```bash
npm run status
npm stop
npm start
node setup.mjs service uninstall
```

最后一条移除系统自启并保留数据。`npm stop` 停止当前任务，安装文件仍保留；以后登录或开机可能重新启动，长期停用请卸载自启。移动目录或更换 Node 路径前卸载原服务，迁移后重新跑 setup。

服务恢复后会尝试接续崩溃时正在执行的任务，十分钟内同项目最多一次。待确认阶段和主动停止的项目仍等待操作；业务错误由用户修复后重试。日志位于 `data/service.log`。

## 已有 Docker 部署

仓库 `compose.yaml` 使用 `restart: unless-stopped`，宿主端口为 4880/4881，容器内为 4870/4871；启用 Docker 自身自启动。Docker 与系统用户服务选择一种，以免同组机器人重复连接。构建前按现有部署准备 `.env` 和数据卷，普通新用户优先使用上面的 setup 路径。

## 迁移已有安装

等待任务结束，停止并卸载原机自启，再备份完整代码、`.env`、`data/`、`workspace/` 和 SDK 会话目录。模型和机器人只在一处连接。

不要复制 `node_modules`、活进程 PID、锁、并发槽、旧 service-manager/deployment 记录或二维码缓存。目标机重新选择部署位置；路径变化后检查旧会话能否接续。工作台目前采用[本机可信访问](../architecture/security-model.md)，远程访问建议使用 SSH 隧道。
