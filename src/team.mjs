import { createFeishu } from './feishu.mjs';
import { createFlow } from './flow/index.mjs';
import { createRecorder } from './workbench/recorder.mjs';
import { createChangeFeed } from './workbench/change-feed.mjs';
import { createProjectManager } from './projects/manager.mjs';
import { resolveTeamMode } from './team-mode.mjs';
import { createPackageEngine } from './packages/engine.mjs';
import { readBindings } from './packages/bindings.mjs';
import { createPackageLobby } from './packages/lobby.mjs';
import { createPackageConnections } from './packages/connections.mjs';
import path from 'node:path';
import { createHash } from 'node:crypto';

// Existing legacy projects are read-only. All new project execution uses package DAGs.
export function createTeam({ root = process.cwd(), env = process.env, credentials, workbenchBase, previewBase, agent, transport = createFeishu } = {}) {
  const mode = resolveTeamMode({ root, env });
  const changeFeed = createChangeFeed(root);
  const recorder = createRecorder(root, { changeFeed });
  let flow, projects, packageProjects, packages, lobby;
  const feishu = transport({ credentials, recorder,
    visionProject: async chatId => {
      const project = await packages?.get(chatId);
      return project ? path.join(root, 'workspace', project.id) : path.join(root, 'data', 'inbound-vision', createHash('sha256').update(chatId).digest('hex'));
    },
    roleOrder: async chatId => { const p = await packages.get(chatId); return p ? p.roles.map(r => p.botBindings[r.id]).filter(Boolean) : Object.keys(credentials || {}); },
    observe: (identity, name) => (packageProjects || projects)?.observe(identity, name),
    onDiscussion: async event => {
      if (!(await packages.get(event.chatId))) return;
      await packages.ingestDiscussion(event);
      // The discussion file is a rebuildable projection, not the inbound receipt.
      await packages.syncContext(event.chatId).catch(() => console.error('讨论文件稍后重新同步'));
    },
    onUnaddressed: async event => (await packages.get(event.chatId)) ? packages.groupMessage(event) : undefined,
    onMessage: async event => {
      const current = await packages.get(event.chatId);
      if (current) return event.chatType === 'group' ? packages.groupMessage(event) : packages.message(event);
      if (await flow.getProject(event.chatId)) {
        await feishu.sendText(event.chatId, '这个旧网页项目已归档。请在团队工作台新建筑页项目，原成果仍可查看。', event.role);
        return { archived: true };
      }
      return await lobby.message(event) ? undefined : { ignored: true };
    },
    onAction: async event => {
      if (!event.value?.action?.startsWith('package_')) return { toast: { type: 'error', content: '旧网页项目已归档，请从团队工作台新建项目' } };
      // 飞书回调先返回；权限、过期校验和实际执行在同一个受控入口完成。
      void (event.value.action === 'package_start' ? lobby.action(event) : packages.action(event)).catch(error => feishu.sendText(event.chatId, error.message).catch(() => {}));
      return { toast: { type: 'info', content: '已收到，请看项目进度' } };
    },
  });
  if (mode === 'projects') projects = createProjectManager({ root, feishu, recorder, env });
  flow = createFlow({ root, feishu, recorder, projects, workbenchBase, previewBase, readOnly: true, ...(agent ? { agent } : {}) });
  packageProjects = projects || createProjectManager({ root, feishu, recorder, env });
  packages = createPackageEngine({ root, feishu, recorder, projects: packageProjects, changeFeed, workbenchBase, previewBase, bindings: id => readBindings(root, id), ...(agent ? { agent } : {}) });
  lobby = createPackageLobby({ root, engine: packages, projects: packageProjects, feishu, recorder });
  packages.newProject = lobby.message;
  packages.isCurrentProposal = lobby.isCurrent;
  flow.packageLobby = lobby;
  flow.packages = packages;
  flow.packageProjects = packageProjects;
  flow.changeFeed = changeFeed;
  flow.mode = mode;
  flow.legacyWritable = false;
  flow.connections = createPackageConnections({ root, feishu, projects: packageProjects });
  // 旧编排扫描 workspace 时会把未知目录视为已完成；团队包项目由自己的持久化状态补入。
  const legacyState = flow.getState;
  flow.getState = async () => {
    const snapshot = await legacyState(), packProjects = await packages.snapshot();
    const ids = new Set(packProjects.map(p => p.id));
    snapshot.projects = [...snapshot.projects.filter(p => !ids.has(p.id)), ...packProjects];
    snapshot.projects.sort((a, b) => a.createdAt.localeCompare(b.createdAt)); snapshot.projects.forEach((p, i) => { p.number = i + 1; });
    for (const p of packProjects) snapshot.groups[p.chatId] = p;
    return snapshot;
  };
  const legacyGet = flow.getProjectById;
  flow.getProjectById = async id => await packages.get(id) || legacyGet(id);
  flow.updateTeam = async input => await packages.get(input.projectId) ? packages.updateTeam(input) : Promise.reject(Error('旧网页项目已归档'));
  recorder.subscribe(record => { void packages.get(record.chatId).then(p => p ? packages.syncContext(record.chatId) : undefined).catch(error => console.error(`项目讨论保存失败：${error.message}`)); });
  return { mode, recorder, feishu, flow };
}
