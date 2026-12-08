import { legacyArchiveService, legacyArchiveHttp } from './workbench/archives.mjs';
import { teamLabHttp } from './admin/team-lab-page.mjs';
import http from 'node:http';
import { lstat, readFile, realpath } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { walkthroughPage } from './walkthrough-page.mjs';
import { roles } from './agents/roles.mjs';
import { inside, listPackages, lockedPackage, safeFile } from './packages/store.mjs';
import { packageHttp } from './packages/http.mjs';
import { messagePage } from './workbench/history.mjs';

const headers = model => ({ 'Content-Security-Policy': model ? "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; form-action 'none'; connect-src 'none'" : "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; connect-src 'self'; frame-src 'self' http://127.0.0.1:*; img-src 'self' data: blob:", 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store' });
const send = (res, status, body, model = false, type = 'text/html; charset=utf-8') => { res.writeHead(status, { ...headers(model), 'Content-Type': type }); res.end(body); };
const valid = id => /^[a-zA-Z0-9-]{1,80}$/.test(id);
const artifactIdOk = id => /^[a-z][a-z0-9-]{0,63}$/.test(id) && !['constructor', 'prototype', '__proto__'].includes(id);
const previewStatus = (status, message) => Object.assign(Error(message), { status });
const unsafePreviewPath = value => value.includes('\\') || value.includes('..') || /%(?:2e|2f|5c|00)/i.test(value);
// Public path for one locked HTML artifact on the untrusted model origin.
export const packageArtifactPreviewPath = (projectId, artifactId) => {
  if (!valid(projectId) || !artifactIdOk(artifactId)) throw Error('预览地址无效');
  return `/p/${projectId}/artifact/${artifactId}`;
};
export const adminRequestAllowed = (via, header, token) => via !== 'admin' || Boolean(token && header === token);

const parseArtifactRoute = value => {
  const match = /^\/p\/([^/]*)\/artifact(?:\/([^/]*))?\/?$/.exec(value);
  return match ? { projectId: match[1], artifactId: match[2] ?? '' } : null;
};
function modelArtifactTarget(req) {
  let pathname = '/';
  try { pathname = new URL(req.url || '/', 'http://localhost').pathname; } catch { return { status: 400, body: '标识无效' }; }
  const rawPath = (req.url || '/').split('?')[0];
  const rawRoute = parseArtifactRoute(rawPath);
  const pathRoute = parseArtifactRoute(pathname);
  const prefixed = /^\/p\/[^/]*\/artifact(?:\/|$)/.test(rawPath) || /^\/p\/[^/]*\/artifact(?:\/|$)/.test(pathname);
  if (!rawRoute && !pathRoute && !prefixed) return null;
  if (req.method !== 'GET') return { status: 404, body: '未找到' };
  if (!rawRoute || !pathRoute || unsafePreviewPath(rawPath) || unsafePreviewPath(pathname) || rawRoute.projectId !== pathRoute.projectId || rawRoute.artifactId !== pathRoute.artifactId) return { status: 400, body: '标识无效' };
  return pathRoute;
}
async function projectWorkspace(root, projectId) {
  const rootReal = await realpath(root);
  const workspace = path.join(root, 'workspace');
  let workspaceStat;
  try { workspaceStat = await lstat(workspace); }
  catch (error) { if (error.code === 'ENOENT') throw previewStatus(404, '未找到'); throw error; }
  if (workspaceStat.isSymbolicLink() || !workspaceStat.isDirectory()) throw previewStatus(403, '不允许预览该产物');
  const workspaceReal = await realpath(workspace);
  if (!inside(rootReal, workspaceReal)) throw previewStatus(403, '不允许预览该产物');
  const project = path.join(workspace, projectId);
  let stat;
  try { stat = await lstat(project); }
  catch (error) { if (error.code === 'ENOENT') throw previewStatus(404, '未找到'); throw error; }
  if (stat.isSymbolicLink() || !stat.isDirectory()) throw previewStatus(403, '不允许预览该产物');
  const projectReal = await realpath(project);
  if (!inside(workspaceReal, projectReal)) throw previewStatus(403, '不允许预览该产物');
  return projectReal;
}
async function projectPackageLock(root, flow, projectId) {
  if (typeof flow?.packages?.get === 'function') {
    const project = await flow.packages.get(projectId);
    if (!project?.package?.id) throw previewStatus(404, '未找到');
    return project.package;
  }
  const dir = await projectWorkspace(root, projectId);
  try { return JSON.parse(await readFile(await safeFile(dir, 'context/package-lock.json'), 'utf8')); }
  catch (error) {
    if (error.status) throw error;
    if (String(error.message).includes('软链接') || String(error.message).includes('越界')) throw previewStatus(403, '不允许预览该产物');
    throw previewStatus(404, '未找到');
  }
}
async function readPackageHtml(root, flow, projectId, artifactId) {
  if (!valid(projectId) || !artifactIdOk(artifactId)) throw previewStatus(400, '标识无效');
  const lock = await projectPackageLock(root, flow, projectId);
  let pack;
  try { pack = await lockedPackage(root, { id: lock.id, version: lock.version, hash: lock.hash }); }
  catch { throw previewStatus(404, '未找到'); }
  const artifact = pack.manifest.artifacts.find(item => item.id === artifactId);
  if (!artifact) throw previewStatus(404, '未找到');
  if (artifact.format !== 'html' || !artifact.path.endsWith('.html')) throw previewStatus(403, '不允许预览该产物');
  const dir = await projectWorkspace(root, projectId);
  try {
    const file = await safeFile(dir, artifact.path);
    const info = await lstat(file);
    if (info.isSymbolicLink() || !info.isFile() || info.size > 5 * 1024 * 1024) throw previewStatus(403, '不允许预览该产物');
    return await readFile(file);
  } catch (error) {
    if (error.status) throw error;
    if (error.code === 'ENOENT') throw previewStatus(404, '未找到');
    throw previewStatus(403, '不允许预览该产物');
  }
}

export async function startPreview({ root = process.cwd(), assetsRoot = root, host = '127.0.0.1', modelPort = 4871, workbenchPort = 4870, previewBase = `http://127.0.0.1:${modelPort}`, flow, feishu, recorder } = {}) {
  const legacyArchives = flow && legacyArchiveService({ root, assetsRoot, flow, recorder, previewBase });
  const model = http.createServer(async (req, res) => {
    const artifact = modelArtifactTarget(req);
    if (artifact?.status) return send(res, artifact.status, artifact.body, true, 'text/plain; charset=utf-8');
    if (artifact) {
      try { return send(res, 200, await readPackageHtml(root, flow, artifact.projectId, artifact.artifactId), true); }
      catch (error) {
        const status = Number.isInteger(error.status) && error.status >= 400 && error.status < 600 ? error.status : 500;
        return send(res, status, status === 500 ? '预览失败' : error.message, true, 'text/plain; charset=utf-8');
      }
    }
    const match = /^\/p\/([^/]+)\/(wireframe|site)$/.exec(new URL(req.url, 'http://localhost').pathname);
    if (req.method !== 'GET' || !match || !valid(match[1])) return send(res, 404, '未找到', true, 'text/plain; charset=utf-8');
    try { send(res, 200, await readFile(path.join(root, 'workspace', match[1], match[2] === 'site' ? 'site/index.html' : 'design/wireframe.html'), 'utf8'), true); }
    catch { send(res, 404, '文件尚未生成', true, 'text/plain; charset=utf-8'); }
  });
  const workbench = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const hostValue = req.headers.host ?? '';
    if (!/^(127\.0\.0\.1|localhost):\d+$/.test(hostValue)) return send(res, 403, 'Host 不允许', false, 'text/plain; charset=utf-8');
    if (await teamLabHttp({req,res,url,root,send})) return;
    if (legacyArchives && await legacyArchiveHttp({ req, res, url, service: legacyArchives, send })) return;
    if (await packageHttp({ req, res, url, root, flow, feishu, recorder, send })) return;
    const qr = /^\/connect\/([a-z][a-z0-9-]{0,63})\/(index\.html|status\.js|[a-z][a-z0-9-]{0,63}\.png)$/.exec(url.pathname);
    if (req.method === 'GET' && qr) {
      try { const page = await flow?.connections?.page(qr[1], qr[2]); return send(res, page ? 200 : 404, page?.body || '未找到', false, page?.type); }
      catch { return send(res, 500, '二维码读取失败'); }
    }
    const match = /^\/p\/([^/]+)\/(walkthrough|outline|shot\/(?:outline|design|site|walkthrough))$/.exec(url.pathname);
    if (req.method === 'GET' && match && valid(match[1])) {
      try {
        if (match[2] === 'outline') return send(res, 200, await readFile(path.join(root, 'workspace', match[1], 'shots/outline.html'), 'utf8'));
        if (match[2].startsWith('shot/')) { const kind = match[2].slice(5); return send(res, 200, await readFile(path.join(root, 'workspace', match[1], 'shots', `${kind === 'outline' ? kind : `${kind}-sheet`}.png`)), false, 'image/png'); }
        const report = JSON.parse(await readFile(path.join(root, 'workspace', match[1], 'design/walkthrough.json'), 'utf8'));
        return send(res, 200, walkthroughPage(match[1], report, previewBase));
      } catch { return send(res, 404, '页面尚未生成', false, 'text/plain; charset=utf-8'); }
    }
    if (req.method === 'GET' && url.pathname === '/api/state' && flow) return send(res, 200, JSON.stringify(await flow.getState()), false, 'application/json; charset=utf-8');
    if (req.method === 'GET' && url.pathname === '/api/config') return send(res, 200, JSON.stringify({ modelBase: previewBase, teamMode: flow?.mode || (flow?.projects ? 'projects' : 'basic'), legacyWritable: flow?.legacyWritable !== false }), false, 'application/json; charset=utf-8');
    if (req.method === 'GET' && url.pathname === '/api/context' && flow?.projects) {
      const p = await flow.getProjectById(url.searchParams.get('projectId'));
      if (!p) return send(res, 404, '项目不存在', false, 'text/plain; charset=utf-8');
      return send(res, 200, await flow.projects.context(p), false, 'text/plain; charset=utf-8');
    }
    if (req.method === 'GET' && url.pathname === '/api/messages' && recorder) {
      const role = url.searchParams.get('role');
      if (role && !roles[role]) return send(res, 400, '角色无效', false, 'text/plain; charset=utf-8');
      const projectId = url.searchParams.get('projectId');
      let chatId = url.searchParams.get('chatId') ?? '';
      let after = null, before = null;
      if (projectId && flow?.getProjectById) {
        const project = await flow.getProjectById(projectId);
        if (!project) return send(res, 404, '项目不存在', false, 'text/plain; charset=utf-8');
        chatId = project.chatId;
        after = new Date(new Date(project.createdAt).getTime() - 5000).toISOString();
        const projects = (await flow.getState()).projects.filter(p => p.chatId === chatId && p.createdAt > project.createdAt).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
        before = projects[0]?.createdAt ?? null;
      }
      if (url.searchParams.get('paginated') === '1') {
        if (!projectId || !flow?.getProjectById) return send(res, 400, '请选择项目');
        try {
          const messages = await recorder.list(chatId, { limit: Number.MAX_SAFE_INTEGER });
          return send(res, 200, JSON.stringify(messagePage(messages, { projectId, after, before, cursor: url.searchParams.get('beforeIndex'), loadedFrom: url.searchParams.get('loadedFrom'), limit: 50 })), false, 'application/json; charset=utf-8');
        } catch { return send(res, 400, '读取消息失败'); }
      }
      const messages = await recorder.list(chatId, { role, limit: role && projectId ? Number.MAX_SAFE_INTEGER : 300 });
      return send(res, 200, JSON.stringify(messages.filter(row => (!after || row.at >= after) && (!before || row.at < before))), false, 'application/json; charset=utf-8');
    }
    if (req.method === 'GET' && url.pathname === '/api/prd' && flow) {
      const project = url.searchParams.get('projectId') && flow.getProjectById ? await flow.getProjectById(url.searchParams.get('projectId')) : await flow.getProject(url.searchParams.get('chatId') ?? '');
      if (!project || !valid(project.id)) return send(res, 404, '项目不存在', false, 'text/plain; charset=utf-8');
      try { return send(res, 200, await readFile(path.join(root, 'workspace', project.id, 'docs/prd.md'), 'utf8'), false, 'text/plain; charset=utf-8'); }
      catch { return send(res, 404, 'PRD 尚未生成', false, 'text/plain; charset=utf-8'); }
    }
    if (req.method === 'GET' && url.pathname === '/api/role') {
      const role = url.searchParams.get('role');
      if (!roles[role]) return send(res, 404, '角色不存在', false, 'text/plain; charset=utf-8');
      const skills = await Promise.all(roles[role].skills.map(async skill => ({ name: skill.replace('team:', ''), text: await readFile(path.join(assetsRoot, 'team-skills/skills', skill.replace('team:', ''), 'SKILL.md'), 'utf8') })));
      return send(res, 200, JSON.stringify({ role: roles[role].name, prompt: await readFile(path.join(assetsRoot, 'prompts', `${role}.md`), 'utf8'), skills }), false, 'application/json; charset=utf-8');
    }
    if (req.method === 'GET' && url.pathname === '/api/events' && flow) {
      res.writeHead(200, { ...headers(false), 'Content-Type': 'text/event-stream; charset=utf-8', Connection: 'keep-alive' });
      const change = event => res.write(`event: change\ndata: ${JSON.stringify(event || {})}\n\n`);
      const unsubscribe = flow.changeFeed ? flow.changeFeed.subscribe(change) : recorder?.subscribe(() => change({}));
      change({ cursor: flow.changeFeed?.current() || 0 });
      const timer = setInterval(() => res.write(': keepalive\n\n'), 25000);
      res.on('close', () => { clearInterval(timer); unsubscribe?.(); });
      return;
    }
    if (req.method === 'GET' && url.pathname === '/api/chats' && feishu?.listChats) {
      try { return send(res, 200, JSON.stringify(await feishu.listChats('product')), false, 'application/json; charset=utf-8'); }
      catch (error) { return send(res, 502, JSON.stringify({ error: error.message }), false, 'application/json; charset=utf-8'); }
    }
    if (req.method === 'GET' && url.pathname === '/api/questions' && flow) {
      const chatId = url.searchParams.get('chatId');
      const p = chatId && await flow.getProject(chatId);
      if (!p || p.stage !== 'clarifying' || !valid(p.id)) return send(res, 404, '暂无问题', false, 'text/plain; charset=utf-8');
      try { return send(res, 200, await readFile(path.join(root, 'workspace', p.id, 'docs/questions.json'), 'utf8'), false, 'application/json; charset=utf-8'); }
      catch { return send(res, 404, '问题尚未生成', false, 'text/plain; charset=utf-8'); }
    }
    if (req.method === 'GET' && ['/app.css', '/app.js', '/presentation.mjs', '/teams.js', '/teams.css', '/team-board.mjs', '/team-ui.mjs', '/team-archive.mjs', '/role-portraits.mjs', '/team-entry.mjs', '/cyber.css'].includes(url.pathname)) {
      try { return send(res, 200, await readFile(path.join(assetsRoot, 'web', url.pathname.slice(1)), 'utf8'), false, url.pathname.endsWith('.css') ? 'text/css; charset=utf-8' : 'text/javascript; charset=utf-8'); }
      catch { return send(res, 404, '资源不存在', false, 'text/plain; charset=utf-8'); }
    }
    if (req.method === 'GET' && url.pathname === '/legacy') {
      try { return send(res, 200, await readFile(path.join(assetsRoot, 'web/index.html'), 'utf8')); }
      catch { return send(res, 404, '工作台尚未生成', false, 'text/plain; charset=utf-8'); }
    }
    if (req.method === 'GET' && ['/', '/teams'].includes(url.pathname)) {
      try { return send(res, 200, await readFile(path.join(assetsRoot, flow?.mode === 'packages' || (await listPackages(root)).length ? 'web/teams.html' : 'web/index.html'), 'utf8')); }
      catch { return send(res, 404, '团队工作台尚未生成', false, 'text/plain; charset=utf-8'); }
    }
    if (req.method === 'POST' && ['/api/demand', '/api/message', '/api/action', '/api/team/admin-identity'].includes(url.pathname) && flow) {
      const origin = req.headers.origin;
      if (origin && origin !== `http://${hostValue}`) return send(res, 403, 'Origin 不允许', false, 'text/plain; charset=utf-8');
      if (req.headers['x-workbench'] !== '1' || !/^application\/json(?:;|$)/i.test(req.headers['content-type'] ?? '')) return send(res, 415, '请求格式不正确', false, 'text/plain; charset=utf-8');
      let body = '';
      for await (const chunk of req) { body += chunk; if (Buffer.byteLength(body) > 16384) return send(res, 413, '请求过大', false, 'text/plain; charset=utf-8'); }
      try {
        const data = JSON.parse(body);
        if (!adminRequestAllowed(data.via, req.headers['x-admin-token'], process.env.ADMIN_WORKBENCH_TOKEN)) return send(res, 403, JSON.stringify({ error: '只有 AI 管理员助手能这样操作' }), false, 'application/json; charset=utf-8');
        if (url.pathname.startsWith('/api/team/')) {
          const manager = flow.packageProjects || flow.projects;
          if (!manager) throw Error('项目管理尚未启用');
          if (url.pathname === '/api/team/admin-identity') {
            if (data.via !== 'admin' || data.identity?.role !== 'admin' || data.identity?.openId !== process.env.FEISHU_ADMIN_OPEN_ID) throw Error('管理员身份不匹配');
            await manager.observe(data.identity, data.name);
            return send(res, 200, JSON.stringify({ ok: true }), false, 'application/json; charset=utf-8');
          }

        }
        if (url.pathname !== '/api/demand' && (typeof data.chatId !== 'string' || !data.chatId)) throw new Error('缺少项目会话');
        let result;
        // AI 管理员助手（另一个进程）替管理员说话、点按钮也走这里，群里写明是它代你
        const byAdmin = data.via === 'admin';
        const source = byAdmin ? 'AI 管理员助手' : '工作台';
        const identity = flow.projects ? byAdmin ? { role: 'admin', openId: process.env.FEISHU_ADMIN_OPEN_ID } : await flow.projects.localIdentity() : undefined;
        const actorContext = flow.projects ? { identity, source: byAdmin ? 'admin' : 'local' } : {};
        const localPerson = !byAdmin && flow.projects ? (await flow.projects.directory.get()).people.find(p => p.id === identity?.localPersonId) : null;
        const actor = byAdmin ? 'AI 管理员助手（代你）' : localPerson ? `${localPerson.name}（工作台）` : '你（工作台）';
        const packageProject = data.chatId && await flow.packages?.get(data.chatId);
        if (packageProject && ['/api/message', '/api/action'].includes(url.pathname)) {
          const manager = flow.packageProjects || flow.projects;
          const packageIdentity = byAdmin ? { role: 'admin', openId: process.env.FEISHU_ADMIN_OPEN_ID } : await manager?.localIdentity(packageProject.package.id);
          const packageActor = { identity: packageIdentity, source: byAdmin ? 'admin' : 'local' };
          if (url.pathname === '/api/action') {
            const result = await flow.packages.action({ chatId: data.chatId, value: { ...data.value, action: data.value?.action?.startsWith('package_') ? data.value.action : `package_${data.value?.action}` }, formValue: data.formValue, actor, ...packageActor });
            return send(res, 200, JSON.stringify({ ...result, toast: { type: 'info', content: '已收到操作' } }), false, 'application/json; charset=utf-8');
          }
          if (typeof data.text !== 'string' || !data.text.trim() || data.text.length > 4000 || !packageProject.roles.some(r => r.id === data.role)) throw Error('角色或消息无效');
          const auth = await manager?.authorize({ project: packageProject, ...packageActor, action: 'discuss' });
          if (auth && !auth.ok) throw Error(auth.reason);
          const messageId = !data.chatId.startsWith('web:') ? await feishu.sendText(data.chatId, `${byAdmin ? 'AI 管理员助手代你' : '来自工作台'}：${data.text}`, packageProject.botBindings[data.role], { record: false }) : undefined;
          await recorder?.add(data.chatId, { kind: 'user', role: data.role, text: data.text, actor, source, projectId: packageProject.id, messageId, identity: packageIdentity, authority: auth?.authority || 'member' });
          const result = await flow.packages.message({ chatId: data.chatId, role: data.role, text: data.text, senderType: 'user', actor, ...packageActor });
          return send(res, 200, JSON.stringify(result), false, 'application/json; charset=utf-8');
        }
        if (flow.legacyWritable === false) throw Error('旧网页项目已归档，请从团队工作台创建项目');
        if (url.pathname === '/api/demand' && flow.projects) {
          if (typeof data.text !== 'string' || !data.text.trim() || data.text.length > 4000) throw Error('消息为空或过长');
          const requestId = data.requestId || randomUUID();
          if (typeof requestId !== 'string' || !/^[a-zA-Z0-9-]{1,80}$/.test(requestId)) throw Error('建项请求编号无效');
          const options = { name: data.name, scope: data.scope, channel: data.channel, ownerId: data.ownerId, memberIds: data.memberIds, approvers: data.approvers };
          const result = await flow.handleMessage({ chatId: `web:entry-${requestId}`, text: data.text, role: 'product', intent: 'demand', options, requestId, ...actorContext });
          return send(res, 200, JSON.stringify({ ...result, source: result.chatId.startsWith('web:') ? '本机项目' : '飞书项目群' }), false, 'application/json; charset=utf-8');
        }
        if (url.pathname === '/api/action') {
          await recorder?.add(data.chatId, { kind: 'action', role: data.role ?? 'product', action: data.value?.action, value: data.value, actor, source });
          result = await flow.handleAction({ chatId: data.chatId, value: data.value, formValue: data.formValue, actor, ...actorContext });
        }
        else {
          if (typeof data.text !== 'string' || !data.text.trim() || data.text.length > 4000) throw new Error('消息为空或过长');
          const role = url.pathname === '/api/demand' ? 'product' : data.role;
          if (!['product', 'designer', 'developer'].includes(role)) throw new Error('角色无效');
          let targetChat = data.chatId;
          if (url.pathname === '/api/demand') {
            const snapshot = await flow.getState();
            const recent = snapshot.projects.filter(p => p.chatId && !p.chatId.startsWith('web:')).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0]?.chatId;
            targetChat = recent ?? (typeof data.chatId === 'string' && !data.chatId.startsWith('web:') ? data.chatId : (await feishu?.listChats?.('product'))?.[0]?.chat_id);
            if (!targetChat || (snapshot.groups[targetChat] && snapshot.groups[targetChat].stage !== 'done')) targetChat = `web:${randomUUID()}`;
          }
          if (!targetChat.startsWith('web:')) await feishu?.sendText(targetChat, byAdmin ? `AI 管理员助手代你：${data.text}` : url.pathname === '/api/demand' ? `来自工作台的需求：${data.text}` : `来自工作台：${data.text}`, role);
          await recorder?.add(targetChat, { kind: 'user', role, text: data.text, actor, source });
          result = await flow.handleMessage({ chatId: targetChat, role, text: data.text, senderType: 'user', user: actor, actor, ...actorContext, ...(url.pathname === '/api/demand' ? { intent: 'demand' } : {}) });
          result = { ...result, chatId: targetChat, source: targetChat.startsWith('web:') ? '工作台项目' : '飞书群项目' };
        }
        return send(res, 200, JSON.stringify(result), false, 'application/json; charset=utf-8');
      } catch (error) { return send(res, 400, JSON.stringify({ error: error.message }), false, 'application/json; charset=utf-8'); }
    }
    send(res, 404, '未找到', false, 'text/plain; charset=utf-8');
  });
  await Promise.all([[model, modelPort], [workbench, workbenchPort]].map(([server, port]) => new Promise((resolve, reject) => server.once('error', reject).listen(port, host, resolve))));
  return { modelPort: model.address().port, workbenchPort: workbench.address().port, close: async () => { await Promise.all([model, workbench].map(server => new Promise(resolve => server.close(resolve)))); flow?.changeFeed?.close(); } };
}
