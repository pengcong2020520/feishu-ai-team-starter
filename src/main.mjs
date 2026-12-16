import { startPreview } from './preview.mjs';
import { createTeam } from './team.mjs';
import { teamModeNames, resolveTeamMode } from './team-mode.mjs';
import { extraCredentials } from './packages/bindings.mjs';
import { bindRole, readBindings } from './packages/bindings.mjs';
import { installPackage, listPackages } from './packages/store.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readDeployment } from './setup/deployment.mjs';

process.loadEnvFile();
const selectedMode = resolveTeamMode();
const credentials = {};
for (const role of selectedMode === 'packages' ? [] : ['product', 'designer', 'developer']) {
  const prefix = `FEISHU_${role.toUpperCase()}_`;
  if (!process.env[`${prefix}APP_ID`] || !process.env[`${prefix}APP_SECRET`]) throw new Error(`缺少配置：${prefix}APP_ID 或 ${prefix}APP_SECRET`);
  credentials[role] = { appId: process.env[`${prefix}APP_ID`], appSecret: process.env[`${prefix}APP_SECRET`] };
}
if (selectedMode !== 'packages') {
  const root = process.cwd();
  if (!(await listPackages(root)).some(pack => pack.id === 'web-studio')) {
    await installPackage(path.resolve(fileURLToPath(new URL('../team-packages/web-studio', import.meta.url))), root);
  }
  const bound = await readBindings(root, 'web-studio');
  for (const role of ['product', 'designer', 'developer']) {
    if (!bound.roles[role]) await bindRole(root, 'web-studio', role, role, process.env);
  }
}
// 工作台用 PREVIEW_PORT（默认 4870），模型写的页面用下一个端口
const port = Number(process.env.PREVIEW_PORT || 4870);
if (!Number.isInteger(port) || port < 1024 || port > 65534) throw new Error('PREVIEW_PORT 必须是 1024–65534 的整数');
const workbenchBase = process.env.PUBLIC_WORKBENCH_BASE || `http://127.0.0.1:${port}`;
const previewBase = process.env.PUBLIC_PREVIEW_BASE || `http://127.0.0.1:${port + 1}`;
const allCredentials = extraCredentials(process.env, credentials);
const { mode, flow, feishu, recorder } = createTeam({ credentials: allCredentials, workbenchBase, previewBase });
const preview = await startPreview({ flow, feishu, recorder, host: process.env.PREVIEW_HOST || '127.0.0.1', previewBase, workbenchPort: port, modelPort: port + 1 });
try {
  await feishu.start();
  await flow.packages.resumeGroupMessages();
  flow.packages.startDocumentPolling();
  console.log(`启动时 ${feishu.connectedRoles().length} 个机器人已连上飞书；后续扫码的角色会加入当前服务`);
  console.log(`当前版本：${teamModeNames[mode]}`);
  console.log(`预览地址：${previewBase}；走查与工作台地址：${workbenchBase}`);
  if (readDeployment(process.cwd())?.recovery === 'resume-interrupted') {
    for (const engine of [flow, flow.packages]) {
      try { await engine.resumeInterrupted(); } catch (e) { console.error(`中断步骤未自动恢复，请在工作台重试：${e.message}`); }
    }
  }
} catch (error) {
  await preview.close();
  feishu.close();
  console.error(error.message);
  process.exitCode = 1;
}
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, async () => { flow.packages.stopDocumentPolling(); feishu.close(); await preview.close(); process.exit(); });
