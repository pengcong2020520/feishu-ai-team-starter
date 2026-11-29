# 旧启航版与领航版迁移

启航版 `basic`、领航版 `projects` 是历史安装模式。现行新安装统一采用 `packages`，新项目使用团队包 DAG；旧网页项目从 `/legacy` 只读查看。`learn` 分支仅供学习历史实现。

## 已有安装

1. 在原目录检查 `npm run status`，等待正在执行的任务结束。
2. 备份 `.env`、`data/`、`workspace/` 与 SDK 会话目录，再更新代码。
3. 保留原安装模式与机器人绑定，不在含旧项目的目录强行切换为 `packages`。
4. 使用原三位机器人的安装可安装筑页并绑定已有角色：

```bash
node scripts/team-pack.mjs install team-packages/web-studio
node scripts/team-pack.mjs bind web-studio product product
node scripts/team-pack.mjs bind web-studio designer designer
node scripts/team-pack.mjs bind web-studio developer developer
```

绑定要求 `.env` 中已有对应机器人凭据。原机器人发起的新项目走筑页团队包；旧项目和成果仍保留。缺少群消息或建群权限时运行 `node setup.mjs upgrade-projects`，扫码批准并发布后重新检查连接。

## 换机器或试新安装

用独立目录安装新服务。迁移时先 `npm stop`，再 `node setup.mjs service uninstall` 停用原机器自启，完成数据备份与复制后，在目标机器重新选择部署位置。不能让同一组机器人在两处连接。

详细常驻与数据迁移见[部署指南](../getting-started/03-deploy.md)。历史提示词和从零教程保存在[归档](../archive/README.md)，不用于现行新安装。
