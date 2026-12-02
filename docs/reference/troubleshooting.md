# 故障排查

先在服务目录运行 `npm run status`，确认运行的是哪一份安装。日志在 `data/service.log`，依赖安装日志在 `data/install.log`；分享日志前去掉身份、密钥和项目正文。

| 症状 | 检查与处理 | 恢复后的表现 |
| --- | --- | --- |
| 工作台打不开 | 核对 setup 打印端口，运行 `npm start`；首次安装运行 `node setup.mjs` 看下一步 | 工作台可访问，状态命令显示进程 |
| macOS bootstrap 失败 | 检查 `data/service-manager.json` 的服务 ID，用 `launchctl print-disabled gui/$(id -u)` 检查是否 disabled；必要时 `launchctl enable gui/$(id -u)/<服务ID>` 后 `npm start` | 系统服务启动成功 |
| 依赖安装失败 | 查看 `data/install.log`，恢复网络后重跑 `node setup.mjs` | 依赖检查通过 |
| 模型检查失败 | 核对地址、密钥、模型名与 Anthropic 工具调用兼容性；修改后重跑 setup | 输出模型连通检查通过 |
| Pi 独立网关报缺密钥 | 不同 `MODEL_PI_BASE_URL` 必须配置 `MODEL_PI_API_KEY` | 路由或问答正常返回 |
| 飞书无回复 | 工作台确认角色已连接、应用对账号可见；确保同组机器人只连一处，检查日志和应用权限是否发布 | 群消息进入项目对话 |
| 扫码中断 | 管理员重跑 `node setup.mjs scan`；团队重跑 `node scripts/team-pack.mjs bots <包ID>` | 复用已保存角色，继续未完成部分 |
| 文档或图片同步失败 | 检查协调机器人文档与素材权限，发布后点“同步文档与评论” | 出现文档链接和同步状态 |
| 图片或 PDF 未读 | 图片需 `MODEL_VISION_NAME` 支持视觉；文字 PDF 需 `pdftotext`；扫描 PDF 尚需外部 OCR | 讨论中出现提取内容 |
| 项目停下 | 查看卡片原因，修复依赖、模型或内容问题，再点重试；`node setup.mjs resume <编号>` 可恢复等待重试的项目 | 从失败步骤接续 |
| 应用测试失败 | 检查 Docker 是否运行及迁移、测试日志，按反馈修复源码后重试 | 平台生成测试回执 |
| 筑域镜像下载超时 | 运行 `node scripts/team-pack.mjs doctor app-studio`，确认 Docker 服务与固定镜像；按下方方法配置镜像源后重试 | 预检显示 `imageReady: true` |
| 文档出现新版 | 正文或配图变化会发布独立版本；从当前卡片打开最新链接 | 旧版编辑与评论保留 |
| 没有项目或知识 | 新安装不含截图中的私人数据；先创建项目或私聊管理员保存知识 | 对应项目或知识页可查 |

## 国内网络下载

- **Node.js 24**：通过能访问的可信软件源安装，再运行 `node --version`。项目不绑定某个第三方 Node 下载镜像；安装包来源与校验方法见 [Node.js 官方下载页](https://nodejs.org/en/download)。
- **npm 依赖**：如果 `data/install.log` 显示 registry 超时，在自己的 npm 配置中设置可用的可信 registry，再运行 `node setup.mjs`。用 `npm config get registry` 核对当前地址；配置字段见 [npm 官方说明](https://docs.npmjs.com/cli/using-npm/config/#registry)。
- **Docker 镜像**：先运行 `docker version`。Docker Hub 不通时，按 [Docker 官方镜像缓存配置](https://docs.docker.com/docker-hub/image-library/mirror/#configure-the-docker-daemon)给 Docker daemon 设置可用的 `registry-mirrors`；本项目仍按固定摘要拉取 Node 镜像。设置后重启 Docker，运行 `docker pull node@sha256:dc26ae92c9fb15cf6b1d63e20f0944b2efe0f115b20e00be48fb23fceb061c54`，再用 `node scripts/team-pack.mjs doctor app-studio` 核对。

## 提交问题

在 [GitHub Issues](https://github.com/pengcong2020520/feishu-ai-team-starter/issues) 附上提交号、系统与 Node 版本、操作步骤、预期和实际结果、脱敏日志。配置变量定义见[配置参考](configuration.md)，日常操作见[命令参考](cli.md)。
