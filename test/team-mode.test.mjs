import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { resolveTeamMode } from '../src/team-mode.mjs';
import { createTeam } from '../src/team.mjs';
import { startPreview } from '../src/preview.mjs';
import { runSetup } from '../src/setup/run.mjs';
import { readEnv } from '../src/setup/env-file.mjs';
import { nextStage } from '../src/setup/state.mjs';
import { installPackage } from '../src/packages/store.mjs';
import { bindRole } from '../src/packages/bindings.mjs';
import { READY_TEXT } from '../src/admin/supervisor.mjs';

async function fixture(fn) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'team-mode-'));
  try { await mkdir(path.join(root, 'data')); await fn(root); }
  finally { await rm(root, { recursive: true, force: true }); }
}

test('新安装默认团队包；旧安装按历史状态保留模式，不能降级绕过权限', () => fixture(async root => {
  assert.equal(resolveTeamMode({ root, env: {} }), 'packages');
  assert.throws(() => resolveTeamMode({ root, env: { TEAM_MODE: 'unknown' } }), /TEAM_MODE/);
  for (const state of [{ groups: { g: { dedicated: true, stage: 'confirm_prd' } } }, { archived: [{ dedicated: true, stage: 'done' }] }]) {
    await writeFile(path.join(root, 'data/state.json'), JSON.stringify(state));
    assert.equal(resolveTeamMode({ root, env: {} }), 'projects');
    assert.throws(() => resolveTeamMode({ root, env: { TEAM_MODE: 'basic' } }), /已有独立项目/);
  }
  await writeFile(path.join(root, 'data/state.json'), '{}');
  await writeFile(path.join(root, 'data/project-registry.json'), JSON.stringify({ requests: { retry: { chatId: 'group' } } }));
  assert.equal(resolveTeamMode({ root, env: {} }), 'projects');
  await writeFile(path.join(root, 'data/state.json'), 'corrupt');
  assert.throws(() => resolveTeamMode({ root, env: { TEAM_MODE: 'basic' } }));
}));

test('setup 选择版本不创建机器人；服务运行时不能悄悄切换模式', () => fixture(async root => {
  const output = [], deps = { depsReady: () => true, installStatus: () => ({ status: 'ok' }), serviceStatus: () => ({ running: false }) };
  assert.equal(await runSetup({ root, argv: ['mode', 'projects'], deps, log: text => output.push(text) }), 0);
  assert.equal(readEnv(path.join(root, '.env')).TEAM_MODE, 'projects');
  assert.match(output.join('\n'), /领航版/);
  assert.equal(await runSetup({ root, argv: ['mode', 'basic'], deps: { ...deps, serviceStatus: () => ({ running: true }) }, log() {} }), 1);
  assert.equal(readEnv(path.join(root, '.env')).TEAM_MODE, 'projects');
  assert.equal(await runSetup({ root, argv: ['mode', 'basic'], deps, log() {} }), 0);
  assert.equal(readEnv(path.join(root, '.env')).TEAM_MODE, 'basic');
}));

test('开放团队包独立模式跳过旧三机器人和旧入口群，并拦住旧网页写入', () => fixture(async root => {
  assert.equal(resolveTeamMode({ root, env: { TEAM_MODE: 'packages' } }), 'packages');
  assert.equal(nextStage({ env: { TEAM_MODE: 'packages', MODEL_BASE_URL: 'https://example.test', MODEL_API_KEY: 'key', MODEL_NAME: 'model' }, progress: { modelOk: true }, depsReady: true, serviceRunning: false }), 'service');
  const output = [];
  const deps = { depsReady: () => true, installStatus: () => ({ status: 'ok' }), serviceStatus: () => ({ running: false }) };
  assert.equal(await runSetup({ root, argv: ['mode', 'packages'], deps, log: value => output.push(value) }), 0);
  assert.equal(readEnv(path.join(root, '.env')).TEAM_MODE, 'packages');
  const feishu = { sendText: async () => {}, sendCard: async () => 'card', patchCard: async () => {}, listChats: async () => [] };
  const team = createTeam({ root, env: { TEAM_MODE: 'packages' }, credentials: {}, transport: () => feishu });
  assert.equal(team.flow.legacyWritable, false);
  const server = await startPreview({ root, assetsRoot: process.cwd(), flow: team.flow, feishu, recorder: team.recorder, workbenchPort: 0, modelPort: 0 });
  try {
    const response = await fetch(`http://127.0.0.1:${server.workbenchPort}/api/demand`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Workbench': '1' }, body: JSON.stringify({ text: '旧网页需求' }) });
    assert.equal(response.status, 400);
    assert.match((await response.json()).error, /旧网页项目已归档/);
  } finally { await server.close(); }
  await writeFile(path.join(root, 'data/state.json'), JSON.stringify({ groups: { legacy: { stage: 'done' } } }));
  assert.equal(resolveTeamMode({ root, env: { TEAM_MODE: 'packages' } }), 'packages');
}));

test('团队服务可在未配置旧三机器人时启动独立团队包模式', () => fixture(async root => {
  let port;
  for (let attempt = 0; attempt < 20 && !port; attempt++) {
    const candidate = 20000 + Math.floor(Math.random() * 10000);
    const probes = [createServer(), createServer()];
    try {
      await Promise.all(probes.map((probe, index) => new Promise((resolve, reject) => { probe.once('error', reject); probe.listen(candidate + index, '127.0.0.1', resolve); })));
      port = candidate;
    } catch {}
    await Promise.all(probes.map(probe => probe.listening ? new Promise(resolve => probe.close(resolve)) : Promise.resolve()));
  }
  assert.ok(port, '没有找到可用的连续端口');
  await writeFile(path.join(root, '.env'), `TEAM_MODE=packages\nPREVIEW_PORT=${port}\n`);
  const child = spawn(process.execPath, [path.join(process.cwd(), 'src/main.mjs')], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
  try {
    const output = await new Promise((resolve, reject) => {
      let text = '';
      const timer = setTimeout(() => reject(Error(`启动超时：${text}`)), 5000);
      const append = chunk => { text += chunk.toString(); if (text.includes(`0 ${READY_TEXT}`) && text.includes('开放团队包独立版')) { clearTimeout(timer); resolve(text); } };
      child.stdout.on('data', append); child.stderr.on('data', append);
      child.on('exit', code => { clearTimeout(timer); reject(Error(`服务退出 ${code}：${text}`)); });
    });
    assert.match(output, /开放团队包独立版/);
  } finally { if (child.exitCode === null) { child.kill('SIGTERM'); await new Promise(resolve => child.once('exit', resolve)); } }
}));

for (const mode of ['basic', 'projects']) test(`${mode} 保留旧项目只读，原机器人新需求进入团队包开工卡`, () => fixture(async root => {
  await installPackage(path.join(process.cwd(), 'team-packages/web-studio'), root);
  const env = Object.fromEntries(['PRODUCT', 'DESIGNER', 'DEVELOPER'].flatMap(name => [[`FEISHU_${name}_APP_ID`, `app-${name}`], [`FEISHU_${name}_APP_SECRET`, 'fake']]));
  for (const role of ['product', 'designer', 'developer']) await bindRole(root, 'web-studio', role, role, env);
  const legacy = { groups: { old: { id: 'old-project', chatId: 'old', name: '旧项目', stage: 'done', createdAt: '2026-01-01T00:00:00Z' } }, archived: [], proposals: {} };
  await writeFile(path.join(root, 'data/state.json'), JSON.stringify(legacy));
  const cards = [], texts = [];
  let callbacks;
  const feishu = { listChats: async () => [], sendText: async (_chat, text) => { texts.push(text); }, sendCard: async (_chat, card) => { cards.push(card); return 'card-message'; }, patchCard: async () => {} };
  const team = createTeam({ root, env: { TEAM_MODE: mode }, transport: options => { callbacks = options; return feishu; } });
  const server = await startPreview({ root, assetsRoot: process.cwd(), flow: team.flow, feishu, recorder: team.recorder, workbenchPort: 0, modelPort: 0 });
  try {
    const base = `http://127.0.0.1:${server.workbenchPort}`;
    assert.equal((await (await fetch(base + '/api/config')).json()).legacyWritable, false);
    const response = await fetch(base + '/api/demand', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Workbench': '1' }, body: JSON.stringify({ text: '新网页' }) });
    assert.equal(response.status, 400);
    await callbacks.onMessage({ chatId: 'old', role: 'product', chatType: 'group', senderType: 'user', text: '继续做' });
    assert.match(texts.at(-1), /已归档/);
    await callbacks.onMessage({ chatId: 'entry', role: 'product', chatType: 'p2p', senderType: 'user', text: '做一个新网页' });
    assert.equal(cards.length, 1);
    assert.equal((await readFile(path.join(root, 'data/state.json'), 'utf8')), JSON.stringify(legacy));
  } finally { await server.close(); }
}));
