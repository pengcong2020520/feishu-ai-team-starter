# 选择一支团队

选择与你希望交付的成果对应的团队。工作台聚焦当前团队，可从“团队生态”切换；每个项目锁定创建时的团队版本。

| 团队 | 包 ID | 适合的目标 | 额外准备 |
| --- | --- | --- | --- |
| 筑页 | `web-studio` | PRD、设计与静态网页 | 无 |
| 筑域 | `app-studio` | 前端、HTTP 后端、SQLite、测试与本机应用 | Docker |
| 观澜 | `investment-lab` | 公开资料研究报告 | PDF 阅读安装 Poppler |
| 拾光 | `short-video-growth` | 四镜爆款拆解、局部质检、9:16 变体预览与模拟 24 小时赛马复盘 | 内置四份演示资料；真实素材需先整理为结构化输入 |
| 文枢 | `newtype-editorial` | 选题、研究、写作、编辑和归档 | 安装时下载 Newtype 固定版本 |
| 自定义 | 作者定义 | 自己的角色、Skill、协作流程与知识 | 按团队说明准备 |

安装命令与扫码顺序集中在[安装教程](../getting-started/01-install-and-feishu.md)。希望调整现成团队时，可通过[管理员私聊](admin-assistant.md)建立个人草稿。已有启航版或领航版请看[迁移指南](migration-from-legacy.md)。

选择拾光后，在仓库目录运行 `node scripts/team-pack.mjs install team-packages/short-video-growth`；本机工作台 `/teams` 可用内置演示资料建项目。需要飞书项目群时，再运行 `node scripts/team-pack.mjs bots short-video-growth` 为三个角色分别扫码连接。这个包生成的是结构化分镜和 HTML 预览，真实视频处理与投放由外部系统完成。
