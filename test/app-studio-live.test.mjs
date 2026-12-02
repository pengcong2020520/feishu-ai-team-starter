import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, cp, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { installPackage } from '../src/packages/store.mjs';
import { createPackageEngine } from '../src/packages/engine.mjs';
import { createRecorder } from '../src/workbench/recorder.mjs';
import { applicationView, containerUser, deployApplication, docker, reconfigureApplication, verifyApplication } from '../src/packages/app-runner.mjs';
import { changeApplicationConfig } from '../src/packages/app-config.mjs';
import { loadPackage } from '../src/packages/store.mjs';
import { createTeamLab } from '../src/admin/team-lab.mjs';
import { runTeamTrial } from '../src/admin/team-trial-worker.mjs';

const live = process.env.RUN_APP_LIVE === '1';
const put = async (root, file, value) => { const dest = path.join(root, file); await mkdir(path.dirname(dest), { recursive: true }); await writeFile(dest, value); };

test('容器固定映射非 root 本机用户，拒绝无效 UID', () => {
  assert.equal(containerUser(501, 20), '501:20');
  assert.throws(() => containerUser(0, 0), /非 root/);
  assert.throws(() => containerUser(-1, -1), /UID/);
});

test('应用状态短时复用 Docker 检查，版本变化立即重新检查', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'app-view-cache-'));
  let time = 1000, checks = 0, running = true;
  const inspect = async () => { checks++; return running; };
  const view = () => applicationView(directory, { inspect, now: () => time });
  try {
    await mkdir(path.join(directory, '.app-releases'));
    const current = { status: 'pass', container: 'first', url: 'http://127.0.0.1:12345', checkedAt: 'first' };
    await writeFile(path.join(directory, '.app-releases/current.json'), JSON.stringify(current));
    assert.equal((await view()).status, 'running');
    running = false;
    assert.equal((await view()).status, 'running');
    assert.equal(checks, 1);
    time += 7001;
    assert.equal((await view()).status, 'stopped');
    assert.equal(checks, 2);
    current.container = 'second'; current.checkedAt = 'second'; running = true;
    await writeFile(path.join(directory, '.app-releases/current.json'), JSON.stringify(current));
    assert.equal((await view()).status, 'running');
    assert.equal(checks, 3);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('平台在发布确认前发现应用重复迁移', { skip: !live, timeout: 120_000 }, async () => {
  const root = await mkdtemp(path.join(process.cwd(), 'data/app-migration-smoke-'));
  try {
    await cp('examples/app-studio-demo/app', path.join(root, 'app'), { recursive: true });
    const file = path.join(root, 'app/server.mjs');
    const original = await readFile(file, 'utf8');
    await writeFile(file, original.replace(
      '  createApp(process.env.APP_DB_PATH).listen',
      "  const db = new DatabaseSync(process.env.APP_DB_PATH); db.exec('CREATE TABLE registrations (id INTEGER)'); db.close();\n  createApp(process.env.APP_DB_PATH).listen",
    ));
    const pack = await loadPackage('team-packages/app-studio');
    const result = await verifyApplication(pack, root);
    assert.equal(result.migration.ok, true);
    assert.equal(result.tests.ok, true);
    assert.equal(result.smoke.ok, false);
    assert.match(result.smoke.output, /already exists/);
    assert.equal(result.status, 'revise');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('发布库特有的迁移冲突返回修复回执并恢复旧版', { skip: !live, timeout: 120_000 }, async () => {
  const root = await mkdtemp(path.join(process.cwd(), 'data/app-deploy-repair-'));
  let container;
  try {
    await cp('examples/app-studio-demo/app', path.join(root, 'app'), { recursive: true });
    const pack = await loadPackage('team-packages/app-studio');
    const first = await deployApplication(pack, root);
    container = first.container;
    const db = new DatabaseSync(path.join(first.data, 'app.sqlite'));
    try { db.exec('CREATE TABLE release_conflict (id INTEGER)'); } finally { db.close(); }
    await writeFile(path.join(root, 'app/migrations/002.sql'), 'CREATE TABLE release_conflict (id INTEGER);\n');
    const verification = await verifyApplication(pack, root);
    assert.equal(verification.status, 'pass');
    const failed = await deployApplication(pack, root, { verification });
    assert.equal(failed.status, 'revise');
    assert.match(failed.error, /already exists/);
    const restored = await applicationView(root);
    assert.equal(restored.status, 'running');
    assert.equal(JSON.parse(await readFile(path.join(root, '.app-releases/current.json'), 'utf8')).container, first.container);
    assert.equal((await fetch(restored.url + '/health')).status, 200);
  } finally {
    if (container) await docker(['rm', '-f', container], 15_000);
    await rm(root, { recursive: true, force: true });
  }
});

test('项目密钥从配置文件进入应用，变更后重测并切换容器', { skip: !live, timeout: 120_000 }, async () => {
  const root = await mkdtemp(path.join(process.cwd(), 'data/app-secret-'));
  const projectId = '12345678-1234-1234-1234-123456789abc';
  const directory = path.join(root, 'workspace', projectId);
  let container;
  try {
    await mkdir(directory, { recursive: true });
    await cp('examples/app-studio-demo/app', path.join(directory, 'app'), { recursive: true });
    const file = path.join(directory, 'app/server.mjs');
    const original = await readFile(file, 'utf8');
    await writeFile(file, original.replace(
      "if (req.method === 'GET' && req.url === '/health')",
      "if (req.method === 'GET' && req.url === '/config-check') return send(200, { rotated: process.env.APPROVER_SECRET === 'rotated-value' });\n      if (req.method === 'GET' && req.url === '/health')",
    ));
    const pack = await loadPackage('team-packages/app-studio');
    await changeApplicationConfig(root, projectId, 'APPROVER_SECRET', 'initial-value');
    const verified = await verifyApplication(pack, directory);
    assert.equal(verified.status, 'pass');
    const first = await deployApplication(pack, directory, { verification: verified });
    container = first.container;
    assert.equal((await (await fetch(first.url + '/config-check')).json()).rotated, false);
    await changeApplicationConfig(root, projectId, 'APPROVER_SECRET', 'rotated-value');
    const stale = await deployApplication(pack, directory, { verification: verified, retestSupported: true });
    assert.equal(stale.status, 'retest');
    assert.equal(JSON.parse(await readFile(path.join(directory, '.app-releases/current.json'), 'utf8')).container, first.container);
    const applied = await reconfigureApplication(pack, directory);
    assert.equal(applied.applied, true);
    const current = JSON.parse(await readFile(path.join(directory, '.app-releases/current.json'), 'utf8'));
    container = current.container;
    assert.notEqual(current.container, first.container);
    assert.equal((await (await fetch(current.url + '/config-check')).json()).rotated, true);
    assert.ok(!(await readFile(path.join(directory, 'qa/verification.json'), 'utf8')).includes('rotated-value'));
    assert.ok(!(await readFile(path.join(directory, 'release/deployment.json'), 'utf8')).includes('rotated-value'));
  } finally {
    if (container) await docker(['rm', '-f', container], 15_000);
    await rm(root, { recursive: true, force: true });
  }
});

test('筑域 Team Lab 试跑在发布关口通过，部署回执留待真人发布', { skip: !live, timeout: 300_000 }, async () => {
  const root = await mkdtemp(path.join(process.cwd(), 'data/app-trial-live-'));
  try {
    const lock = await installPackage('team-packages/app-studio', root);
    const lab = createTeamLab({ root, launch: async () => {} });
    const draft = await lab.open({ source: lock, targetId: 'trial-app', name: '试跑应用' });
    const demand = (await loadPackage('team-packages/app-studio')).manifest.examples[0].demand;
    const started = await lab.trial({ draftId: draft.id, expectedHash: draft.hash, demand });
    const agent = async args => {
      for (const skill of args.definition.skills) args.onProgress?.({ tool: 'Skill', file: skill, status: 'succeeded' });
      const dir = args.projectDir;
      if (args.role === 'product') await put(dir, 'spec/spec.md', '# 读书会报名规格\n用户填写姓名并提交，系统持久保存报名。上限 10 人。');
      if (args.role === 'designer') await put(dir, 'design/interaction.md', '# 报名交互\n输入姓名并提交，显示报名结果。');
      if (args.role === 'architect') {
        if (args.prompt.includes('review/review.json')) await put(dir, 'review/review.json', JSON.stringify({ status: 'pass', summary: '架构与实现一致' }));
        else if (args.prompt.includes('architecture/tasks.md')) await put(dir, 'architecture/tasks.md', '# 任务\n实现数据库、接口、表单和测试。');
        else await put(dir, 'architecture/plan.md', '# 架构\nNode HTTP 服务和 SQLite 数据库。');
      }
      if (args.role === 'developer') await cp('examples/app-studio-demo/app', path.join(dir, 'app'), { recursive: true, force: true });
      return { ok: true, text: '完成', sessionId: args.role + '-trial', stats: { turns: 1 } };
    };
    const result = await runTeamTrial(root, started.runId, { agent });
    assert.equal(result.stage, 'confirm-deploy');
    assert.equal(result.status, 'passed', result.error);
    assert.equal(result.releasePending, true);
    assert.ok(result.artifacts.some(a => a.id === 'verification'));
    assert.ok(!result.artifacts.some(a => a.id === 'deployment'));
    const verification = JSON.parse(await readFile(path.join(root, 'data/admin/team-lab/runs', started.runId, 'workspace', result.projectId, 'qa/verification.json'), 'utf8'));
    assert.equal(verification.source, 'platform-docker');
    assert.equal(verification.status, 'pass');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('五角色完整应用流程、HTTP、持久化与故障版发布前拦截', { skip: !live, timeout: 300_000 }, async () => {
  const root = await mkdtemp(path.join(process.cwd(), 'data/app-live-'));
  let container;
  try {
    const lock = await installPackage('team-packages/app-studio', root);
    const source = await loadPackage('team-packages/app-studio');
    let reviews = 0, repairs = 0;
    const agent = async args => {
      if (args.mode === 'chat') return { ok: true, structured: { reply: '收到', proposal: { action: 'none', detail: '' } }, text: '收到', stats: {} };
      for (const skill of args.definition.skills) args.onProgress?.({ tool: 'Skill', file: skill, status: 'succeeded' });
      const dir = args.projectDir;
      if (args.role === 'product') await put(dir, 'spec/spec.md', '# 读书会报名规格\n用户填写姓名并提交；系统持久保存报名。上限 10 人，非法输入给明确错误。');
      if (args.role === 'designer') await put(dir, 'design/interaction.md', '# 报名交互\n输入姓名，提交后显示结果和当前报名名单。失败时保留输入。');
      if (args.role === 'architect') {
        if (args.prompt.includes('review/review.json')) await put(dir, 'review/review.json', JSON.stringify({ status: ++reviews === 1 ? 'revise' : 'pass', summary: 'API、迁移和规格核对' }));
        else if (args.prompt.includes('architecture/tasks.md')) await put(dir, 'architecture/tasks.md', '# 任务\n1. 建表；2. 后端接口；3. 表单；4. 集成测试。');
        else await put(dir, 'architecture/plan.md', '# 架构\nNode HTTP 服务提供 GET/POST 接口，SQLite 持久保存，迁移单独执行。');
      }
      if (args.role === 'developer') { if (args.prompt.includes('读取最新架构复核、测试或发布回执')) repairs++; await cp('examples/app-studio-demo/app', path.join(dir, 'app'), { recursive: true, force: true }); }
      if (args.role === 'qa') {
        assert.deepEqual(args.definition.write, []);
        assert.ok(!args.definition.tools.includes('Write'));
        assert.match(args.prompt, /不能自行写占位文件/);
      }
      return { ok: true, text: '完成', sessionId: args.role + '-session', stats: { turns: 1, durationMs: 1, inputTokens: 1, outputTokens: 1 } };
    };
    const engine = createPackageEngine({ root, recorder: createRecorder(root), agent });
    const created = await engine.create({ package: lock, text: '读书会报名：表单、API、SQLite 持久化与容量限制', options: { channel: 'local', reviewMode: 'workflow' } });
    let p = await engine.waitForIdle(created.id);
    for (let i = 0; i < 6 && p.stage !== 'accept'; i++) {
      assert.equal(p.error, null, `阶段 ${p.stage}：${p.error}`);
      assert.ok(['confirm-spec', 'confirm-plan', 'confirm-deploy'].includes(p.stage), p.stage);
      await engine.action({ chatId: p.chatId, value: { action: 'package_confirm', projectId: p.id, stage: p.stage, cardId: p.cardId } });
      p = await engine.waitForIdle(p.id);
    }
    assert.equal(p.stage, 'accept');
    assert.equal(reviews, 2); assert.equal(repairs, 1);
    const directory = path.join(root, 'workspace', p.id);
    const app = await applicationView(directory); assert.equal(app?.status, 'running');
    container = JSON.parse(await readFile(path.join(directory, '.app-releases/current.json'), 'utf8')).container;
    const firstData = JSON.parse(await readFile(path.join(directory, '.app-releases/current.json'), 'utf8')).data;
    assert.equal((await stat(firstData)).mode & 0o777, 0o700);
    const invalid = await fetch(app.url + '/api/registrations', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"name":""}' });
    assert.equal(invalid.status, 400);
    const submitted = await fetch(app.url + '/api/registrations', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"name":"验收用户"}' });
    assert.equal(submitted.status, 201);
    assert.deepEqual((await (await fetch(app.url + '/api/registrations')).json()).items, [{ name: '验收用户' }]);
    const serverFile = path.join(directory, 'app/server.mjs'), original = await readFile(serverFile, 'utf8');
    await writeFile(serverFile, original + '\n// new release\n');
    await deployApplication(source, directory);
    container = JSON.parse(await readFile(path.join(directory, '.app-releases/current.json'), 'utf8')).container;
    const secondData = JSON.parse(await readFile(path.join(directory, '.app-releases/current.json'), 'utf8')).data;
    assert.equal((await stat(path.join(secondData, 'app.sqlite'))).mode & 0o777, 0o600);
    assert.deepEqual((await (await fetch(app.url + '/api/registrations')).json()).items, [{ name: '验收用户' }]);
    await writeFile(serverFile, original.replace("return send(200, { ok: true });", "return send(process.env.NODE_ENV === 'production' ? 503 : 200, { ok: true });") + '\n// failed release\n');
    const unhealthy = await verifyApplication(source, directory);
    assert.equal(unhealthy.status, 'revise');
    assert.equal(unhealthy.smoke.ok, false);
    assert.match(unhealthy.smoke.output, /HTTP 503/);
    await assert.rejects(deployApplication(source, directory), /源码与已通过的迁移和测试回执不一致/);
    assert.deepEqual((await (await fetch(app.url + '/api/registrations')).json()).items, [{ name: '验收用户' }]);
    const snapshot = (await engine.snapshot())[0]; assert.equal(snapshot.application.status, 'running');
    assert.equal(snapshot.application.url, app.url);
    assert.equal(snapshot.stage, 'accept');
    const badMigration = path.join(directory, 'app/migrations/002.sql');
    await writeFile(badMigration, 'THIS IS NOT SQL;');
    assert.equal((await verifyApplication(source, directory)).status, 'revise');
    await rm(badMigration);
    const testFile = path.join(directory, 'app/test/app.test.mjs'), goodTest = await readFile(testFile, 'utf8');
    await writeFile(testFile, "throw Error('forced test failure')\n");
    assert.equal((await verifyApplication(source, directory)).status, 'revise');
    await writeFile(testFile, goodTest);
    container = JSON.parse(await readFile(path.join(directory, '.app-releases/current.json'), 'utf8')).container;
  } finally {
    if (container) await docker(['rm', '-f', container], 15_000);
    await rm(root, { recursive: true, force: true });
  }
});
