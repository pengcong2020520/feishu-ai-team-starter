import test from 'node:test';
import assert from 'node:assert/strict';
import { cp, mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { workflowSchema, validateDefinition } from '../src/packages/schema.mjs';
import { installPackage } from '../src/packages/store.mjs';
import { createPackageEngine } from '../src/packages/engine.mjs';
import { createProjectState } from '../src/packages/project-state.mjs';
import { createRecorder } from '../src/workbench/recorder.mjs';
import { startPreview } from '../src/preview.mjs';
import { fakeDelivery } from './helpers/delivery.mjs';

const repo = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const stats = { turns: 1, durationMs: 1, inputTokens: 1, outputTokens: 1 };
const evidence = {
  title: '扩预算审批',
  triggerEvidence: ['24 小时 CPL 低于阈值', '<img src=x onerror=alert(1)>'],
  paramDiff: { field: 'daily_budget', label: '日预算', before: 100, after: 1000, min: 100, max: 1500, unit: '元' },
  impactScope: '10 家试点门店',
  stopLossRule: 'CPL 超过 35 元暂停',
  rollbackPlan: '恢复 100 元测试基线',
};

async function fixture(fn) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'engine-l3-approval-'));
  try { return await fn(root); }
  finally { await rm(root, { recursive: true, force: true }); }
}
async function sourcePackage(root) {
  const source = path.join(root, 'source');
  await cp(path.join(repo, 'examples/team-package'), source, { recursive: true });
  const manifestPath = path.join(source, 'manifest.json');
  const workflowPath = path.join(source, 'collaboration/workflow.json');
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  const workflow = JSON.parse(await readFile(workflowPath, 'utf8'));
  manifest.artifacts.push(
    { id: 'decision', name: '审批依据', path: 'drafts/decision.json', format: 'json' },
    { id: 'page', name: '方案页面', path: 'drafts/page.html', format: 'html' },
  );
  Object.assign(workflow.nodes.find(node => node.id === 'scope'), {
    approvalArtifact: 'decision', riskLevel: 'L3', release: true,
  });
  await writeFile(manifestPath, JSON.stringify(manifest));
  await writeFile(workflowPath, JSON.stringify(workflow));
  return { source, manifest, workflow };
}
async function setup(root, {
  reviewMode = 'workflow', previewBase, gateMode = 'structured',
  approvalEvidence = evidence, failActionRecord = false,
} = {}) {
  const { source, workflow } = await sourcePackage(root);
  if (gateMode !== 'structured') {
    const gate = workflow.nodes.find(node => node.id === 'scope');
    delete gate.approvalArtifact;
    delete gate.riskLevel;
    delete gate.release;
    if (gateMode === 'questions') gate.questions = true;
    await writeFile(path.join(source, 'collaboration/workflow.json'), JSON.stringify(workflow));
  }
  const lock = await installPackage(source, root);
  const baseRecorder = createRecorder(root);
  const recorder = failActionRecord ? {
    ...baseRecorder,
    add: (chatId, row) => row.kind === 'action_result' && row.approvalId
      ? Promise.reject(Error('simulated recorder failure'))
      : baseRecorder.add(chatId, row),
  } : baseRecorder;
  const agent = async args => {
    if (args.outputSchema?.properties?.artifacts) return fakeDelivery(args);
    for (const skill of args.definition.skills)
      args.onProgress?.({ tool: 'Skill', file: skill, status: 'succeeded' });
    const file = path.join(args.projectDir, args.role === 'writer' ? 'drafts/brief.md' : 'review/brief.md');
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, '# 简报\n目标、事实、待确认事项。');
    if (args.role === 'writer') {
      await writeFile(path.join(args.projectDir, 'drafts/decision.json'), JSON.stringify(approvalEvidence));
      await writeFile(path.join(args.projectDir, 'drafts/page.html'), '<!doctype html><title>方案预览</title>');
      if (gateMode === 'questions') {
        await mkdir(path.join(args.projectDir, 'docs'), { recursive: true });
        await writeFile(path.join(args.projectDir, 'docs/questions.json'), JSON.stringify({
          why: '请确认范围', questions: [{ id: 'target', question: '目标是什么？', matters: '用于明确边界', options: ['试点', '全部'], recommended: 0 }],
        }));
      }
    }
    return { ok: true, text: '完成', stats };
  };
  const make = () => createPackageEngine({ root, recorder, agent, ...(previewBase ? { previewBase } : {}) });
  const engine = make();
  const created = await engine.create({ package: lock, text: '扩大试点预算', options: { reviewMode } });
  const project = await engine.waitForIdle(created.id);
  assert.equal(project.stage, 'scope');
  return { engine, project, make, recorder, lock };
}
const actionValue = (p, action) => ({
  action: `package_${action}`, projectId: p.id, stage: p.stage, cardId: p.cardId,
  packageId: p.approvalCard.packageId, nodeId: p.approvalCard.nodeId,
  approvalId: p.approvalCard.approvalId, checkpointId: p.approvalCard.checkpointId,
  riskLevel: p.approvalCard.riskLevel, expiresAt: p.approvalCard.expiresAt,
});
const press = (engine, p, action, formValue = {}, actor = '试点负责人') => engine.action({
  chatId: p.chatId, value: actionValue(p, action), formValue,
  actor, source: 'local',
});
const feedback = async root => (await readFile(path.join(root, 'data/eval-feedback.jsonl'), 'utf8'))
  .trim().split('\n').map(line => JSON.parse(line));

test('gate schema enforces JSON artifact, L3 release and bounded expiry while preserving growth validators', async () => fixture(async root => {
  const { manifest, workflow } = await sourcePackage(root);
  assert.equal(validateDefinition(manifest, workflow).workflow.nodes.find(n => n.id === 'scope').riskLevel, 'L3');
  const gate = workflow.nodes.find(n => n.id === 'scope');
  gate.release = false;
  assert.throws(() => workflowSchema.parse(workflow), /L3 审批关口必须声明 release/);
  gate.release = true;
  for (const expiresHours of [0, -1, 169]) {
    gate.expiresHours = expiresHours;
    assert.throws(() => workflowSchema.parse(workflow));
  }
  gate.expiresHours = 24;
  assert.equal(workflowSchema.parse(workflow).nodes.find(n => n.id === 'scope').expiresHours, 24);
  gate.approvalArtifact = 'missing';
  assert.throws(() => validateDefinition(manifest, workflow), /已声明的 JSON/);
  gate.approvalArtifact = 'page';
  assert.throws(() => validateDefinition(manifest, workflow), /已声明的 JSON/);
  gate.approvalArtifact = 'decision';
  gate.questions = true;
  assert.throws(() => validateDefinition(manifest, workflow), /不能同时使用问题表单/);
  gate.questions = false;
  for (const validator of ['growth-blueprint', 'growth-qc', 'growth-variants', 'growth-diagnosis']) {
    workflow.nodes.find(n => n.id === 'draft').validator = validator;
    assert.equal(workflowSchema.parse(workflow).nodes.find(n => n.id === 'draft').validator, validator);
  }
}));

test('auto review cannot skip L3; checkpoint survives restart and exposes isolated 4871 preview', async () => fixture(async root => {
  const { engine, project, make, recorder } = await setup(root, { reviewMode: 'auto' });
  assert.equal(project.approvals?.length || 0, 0);
  const first = (await engine.snapshot([project.id]))[0];
  assert.deepEqual(first.currentActions, ['confirm', 'modify', 'reject']);
  assert.equal(first.approvalCard.status, 'waiting');
  assert.equal(first.approvalCard.riskLevel, 'L3');
  assert.equal(first.approvalCard.paramDiff.after, 1000);
  const url = `http://127.0.0.1:4871/p/${project.id}/artifact/page`;
  assert.equal(first.approvalCard.previewUrl, url);
  assert.deepEqual(first.artifactPreviews, [{ id: 'page', name: '方案页面', url }]);
  assert.ok(Date.parse(first.approvalCard.expiresAt) - Date.now() > 11 * 3600_000);
  const card = (await recorder.list(project.chatId)).findLast(row => row.kind === 'card');
  assert.equal(card.card.buttons.length, 3);
  assert.equal(card.card.buttons[0].value.cardId, project.cardId);
  assert.ok(card.card.text.join('\n').includes('风险与止损线'));
  const restarted = make();
  const resumed = (await restarted.snapshot([project.id]))[0];
  assert.equal(resumed.approvalCard.checkpointId, first.approvalCard.checkpointId);
  assert.equal(resumed.approvalCard.expiresAt, first.approvalCard.expiresAt);
}));

test('ordinary and question gates retain their actions and include generated HTML preview links', async () => {
  for (const gateMode of ['regular', 'questions']) await fixture(async root => {
    const { engine, project, recorder } = await setup(root, { gateMode });
    const snapshot = (await engine.snapshot([project.id]))[0];
    const url = `http://127.0.0.1:4871/p/${project.id}/artifact/page`;
    assert.equal(snapshot.approvalCard, null);
    assert.equal(snapshot.artifactPreviews[0].url, url);
    assert.deepEqual(snapshot.currentActions, gateMode === 'questions' ? ['answer'] : ['confirm', 'reject']);
    const card = (await recorder.list(project.chatId)).findLast(row => row.kind === 'card');
    assert.ok(JSON.stringify(card.card).includes(url));
  });
});

test('confirm settles card, records approval and feedback once, then advances', async () => fixture(async root => {
  const { engine, project, recorder } = await setup(root);
  await press(engine, project, 'confirm');
  const next = await engine.waitForIdle(project.id);
  assert.equal(next.stage, 'accept');
  assert.equal(next.approvals.length, 1);
  assert.equal(next.approvals[0].riskLevel, 'L3');
  assert.equal(next.approvals[0].action, 'confirm');
  assert.equal(JSON.parse(await readFile(path.join(root, 'workspace', project.id, 'context/approvals.json'))).length, 1);
  assert.deepEqual((await feedback(root)).map(row => row.kind), ['approval-approve']);
  const settled = (await recorder.list(project.chatId)).findLast(row => row.kind === 'card_update');
  assert.match(settled.card.title, /已批准执行/);
  assert.equal(settled.card.buttons.length, 0);
  await assert.rejects(press(engine, project, 'confirm'), /过期|已处理/);
  assert.equal((await feedback(root)).length, 1);
}));

test('failed state commit writes no feedback; a different approver and action can retry', async () => fixture(async root => {
  const { engine, project, make } = await setup(root);
  const db = new DatabaseSync(path.join(root, 'data/package-projects.sqlite'));
  try {
    db.exec("CREATE TRIGGER fail_approval_save BEFORE UPDATE ON projects BEGIN SELECT RAISE(ABORT, 'simulated save failure'); END");
    await assert.rejects(press(engine, project, 'confirm', {}, '审批人 A'), /simulated save failure/);
    const unchanged = await engine.get(project.id);
    assert.equal(unchanged.stage, 'scope');
    assert.equal(unchanged.approvalCard.status, 'waiting');
    assert.equal(unchanged.approvals?.length || 0, 0);
    await assert.rejects(readFile(path.join(root, 'data/eval-feedback.jsonl'), 'utf8'), { code: 'ENOENT' });
    db.exec('DROP TRIGGER fail_approval_save');
    const restarted = make();
    const recovered = await restarted.get(project.id);
    assert.equal(recovered.approvalCard.checkpointId, project.approvalCard.checkpointId);
    assert.equal(recovered.approvalCard.status, 'waiting');
    await press(restarted, recovered, 'modify', { modified_value: '500', feedback_note: '先试点' }, '审批人 B');
    const next = await restarted.waitForIdle(project.id);
    assert.equal(next.stage, 'accept');
    assert.equal(next.approvals.length, 1);
    const approvals = JSON.parse(await readFile(path.join(root, 'workspace', project.id, 'context/approvals.json'), 'utf8'));
    const rows = await feedback(root);
    assert.equal(approvals.length, 1);
    assert.equal(rows.length, 1);
    assert.equal(approvals[0].actor, '审批人 B');
    assert.equal(rows[0].actor, approvals[0].actor);
    assert.equal(approvals[0].action, 'modify');
    assert.equal(rows[0].action, approvals[0].action);
    assert.deepEqual(rows[0].after, approvals[0].after);
  } finally {
    try { db.exec('DROP TRIGGER IF EXISTS fail_approval_save'); } finally { db.close(); }
  }
}));

test('feedback outbox survives post-commit JSONL failure and flushes once on restart', async () => fixture(async root => {
  const { engine, project, make } = await setup(root);
  const logPath = path.join(root, 'data/eval-feedback.jsonl');
  await mkdir(logPath);
  await press(engine, project, 'modify', { modified_value: '500', feedback_note: '恢复后记录' }, '审批人 A');
  const committed = await engine.waitForIdle(project.id);
  assert.equal(committed.stage, 'accept');
  assert.equal(committed.approvalCard.status, 'modified');
  assert.equal(committed.pendingEvalFeedback.length, 1);
  const canonical = committed.pendingEvalFeedback[0];
  assert.equal(canonical.actor, '审批人 A');
  assert.equal(canonical.checkpointId, project.approvalCard.checkpointId);
  await rm(logPath, { recursive: true });
  const restarted = make();
  const recovered = await restarted.get(project.id);
  assert.deepEqual(recovered.pendingEvalFeedback, []);
  const rows = await feedback(root);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].checkpointId, canonical.checkpointId);
  assert.equal(rows[0].actor, canonical.actor);
  assert.equal(rows[0].action, canonical.action);
  assert.deepEqual(rows[0].after, canonical.after);
  const again = make();
  await again.get(project.id);
  assert.equal((await feedback(root)).length, 1);
}));

test('recorder failure after durable approval commit cannot strand a settled gate', async () => fixture(async root => {
  const { engine, project } = await setup(root, { failActionRecord: true });
  await press(engine, project, 'confirm');
  const next = await engine.waitForIdle(project.id);
  assert.equal(next.stage, 'accept');
  assert.equal(next.approvalCard.status, 'approved');
  assert.equal(next.approvalContextPending, false);
  assert.equal(JSON.parse(await readFile(path.join(root, 'workspace', project.id, 'context/approvals.json'))).length, 1);
  assert.equal((await feedback(root)).length, 1);
}));

test('context write failure after approval commit resumes from new stage on retry', async () => fixture(async root => {
  const { engine, project } = await setup(root);
  const approvalsPath = path.join(root, 'workspace', project.id, 'context/approvals.json');
  await rm(approvalsPath);
  await mkdir(approvalsPath);
  await press(engine, project, 'confirm');
  const interrupted = await engine.waitForIdle(project.id);
  assert.equal(interrupted.stage, 'review');
  assert.equal(interrupted.approvalCard.status, 'approved');
  assert.equal(interrupted.approvalContextPending, true);
  assert.equal(interrupted.approvals.length, 1);
  await rm(approvalsPath, { recursive: true });
  await engine.action({
    chatId: project.chatId,
    value: { action: 'package_retry', projectId: project.id, stage: interrupted.stage, cardId: interrupted.cardId },
    actor: '试点负责人', source: 'local',
  });
  const resumed = await engine.waitForIdle(project.id);
  assert.equal(resumed.stage, 'accept');
  assert.equal(resumed.approvalContextPending, false);
  assert.equal(JSON.parse(await readFile(approvalsPath, 'utf8')).length, 1);
  assert.equal((await feedback(root)).length, 1);
}));

test('malformed approval diffs fail before issue and leave no actionable card', async () => {
  const invalidDiffs = [
    [{ before: 100, after: 1000 }, { field: 'store_count', before: 1, after: 10, editable: true }],
    [{ field: 'daily_budget', before: 100, after: 1000, editable: true }, { field: 'store_count', before: 1, after: 10, editable: true }],
    [{ before: 100, after: 1000 }],
    { field: 'daily_budget', before: 100, after: 1000, min: '500' },
    { field: 'daily_budget', before: 100, after: 1000, min: NaN },
    { field: 'daily_budget', before: 100, after: 1000, max: Infinity },
    { field: 'daily_budget', before: 100, after: 1000, min: 900, max: 500 },
    { field: 'daily_budget', before: 100, after: { wrong_field: 1000 } },
  ];
  for (const paramDiff of invalidDiffs) await fixture(async root => {
    const { engine, project, recorder } = await setup(root, {
      approvalEvidence: { ...evidence, paramDiff },
    });
    assert.match(project.error, /审批参数/);
    assert.equal(project.approvalCard ?? null, null);
    const card = (await recorder.list(project.chatId)).findLast(row => row.kind === 'card');
    assert.equal(card.card.buttons.some(button => button.value?.action === 'package_modify'), false);
    assert.equal((await engine.get(project.id)).stage, 'scope');
  });
});

test('modify validates bounds, persists exact decision for downstream work and rejects duplicate click', async () => fixture(async root => {
  const { engine, project, recorder } = await setup(root);
  await assert.rejects(press(engine, project, 'modify', { modified_value: '1800' }), /硬上限/);
  assert.equal((await engine.get(project.id)).stage, 'scope');
  await assert.rejects(press(engine, project, 'modify'), /填写改参执行值/);
  await press(engine, project, 'modify', { modified_value: '500', feedback_note: '先小范围验证' });
  const next = await engine.waitForIdle(project.id);
  assert.equal(next.stage, 'accept');
  const decision = JSON.parse(await readFile(path.join(root, 'workspace', project.id, 'context/last-approval-decision.json')));
  assert.deepEqual(decision.before, 100);
  assert.deepEqual(decision.after, { daily_budget: 500 });
  assert.equal(decision.reason, '先小范围验证');
  assert.equal(decision.approvalId, project.approvalCard.approvalId);
  assert.equal(decision.riskLevel, 'L3');
  assert.deepEqual((await feedback(root)).map(row => row.kind), ['approval-modify']);
  const settled = (await recorder.list(project.chatId)).findLast(row => row.kind === 'card_update');
  assert.match(settled.card.title, /已改参执行/);
  assert.equal(settled.card.buttons.length, 0);
  await assert.rejects(press(engine, project, 'modify', { modified_value: '500' }), /过期|已处理/);
  assert.equal((await feedback(root)).length, 1);
}));

test('reject requires a reason, records it, and follows the reject edge', async () => fixture(async root => {
  const { engine, project, recorder } = await setup(root);
  await assert.rejects(press(engine, project, 'reject'), /驳回原因/);
  await press(engine, project, 'reject', { reject_reason: '预算偏高', feedback_note: '先降到 500' });
  const next = await engine.waitForIdle(project.id);
  assert.equal(next.stage, 'scope');
  assert.equal(next.approvals.length, 1);
  assert.equal(next.approvals[0].action, 'reject');
  assert.equal(next.approvals[0].reason, '预算偏高：先降到 500');
  assert.deepEqual((await feedback(root)).map(row => row.kind), ['approval-reject']);
  assert.notEqual(next.approvalCard.checkpointId, project.approvalCard.checkpointId);
  const settled = (await recorder.list(project.chatId)).find(row => row.kind === 'card_update');
  assert.match(settled.card.title, /已驳回/);
  assert.equal(settled.card.buttons.length, 0);
}));

test('expired checkpoint is read-only, cannot advance, logs once, and retry creates a new checkpoint', async () => fixture(async root => {
  const { project, make, recorder } = await setup(root);
  const store = createProjectState(root);
  const persisted = (await store.load()).projects.find(p => p.id === project.id);
  persisted.approvalCard.expiresAt = new Date(Date.now() - 1000).toISOString();
  store.put(persisted);
  const engine = make();
  const expiredProject = (await engine.snapshot([project.id]))[0];
  await assert.rejects(press(engine, expiredProject, 'confirm'), /已过期/);
  const after = (await engine.snapshot([project.id]))[0];
  assert.equal(after.stage, 'scope');
  assert.equal(after.approvalCard.status, 'expired');
  assert.deepEqual((await feedback(root)).map(row => row.kind), ['approval-expired']);
  const settled = (await recorder.list(project.chatId)).findLast(row => row.kind === 'card_update');
  assert.match(settled.card.title, /已过期/);
  assert.equal(settled.card.buttons.length, 0);
  await assert.rejects(press(engine, expiredProject, 'confirm'), /已处理/);
  assert.equal((await feedback(root)).length, 1);
  await engine.action({ chatId: project.chatId, value: { action: 'package_retry', projectId: project.id, stage: 'scope', cardId: after.cardId }, actor: '试点负责人', source: 'local' });
  const renewed = (await engine.snapshot([project.id]))[0];
  assert.equal(renewed.approvalCard.status, 'waiting');
  assert.notEqual(renewed.approvalCard.checkpointId, expiredProject.approvalCard.checkpointId);
}));

test('HTTP action forwards modify/reject form values and keeps origin, workbench and size checks', async () => fixture(async root => {
  const { engine, project } = await setup(root);
  const server = await startPreview({ root, assetsRoot: repo, flow: { packages: engine }, modelPort: 0, workbenchPort: 0 });
  try {
    const url = `http://127.0.0.1:${server.workbenchPort}/api/packages/action`;
    const body = (p, kind, formValue) => JSON.stringify({ chatId: p.chatId, value: actionValue(p, kind), formValue });
    const send = (payload, headers = {}) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Workbench': '1', Origin: `http://127.0.0.1:${server.workbenchPort}`, ...headers }, body: payload });
    assert.equal((await send(body(project, 'modify', { modified_value: '500' }), { Origin: 'https://evil.example' })).status, 403);
    assert.equal((await send(body(project, 'modify', { modified_value: '500' }), { 'X-Workbench': '0' })).status, 415);
    const bad = await send(body(project, 'modify', { modified_value: { amount: 500 } }));
    assert.equal(bad.status, 400);
    assert.match((await bad.json()).error, /表单格式/);
    const modified = await send(body(project, 'modify', { modified_value: '500', feedback_note: 'HTTP 改参' }));
    assert.equal(modified.status, 200);
    assert.equal((await modified.json()).ok, true);
    await engine.waitForIdle(project.id);
    const second = await engine.create({ package: (await engine.get(project.id)).package, text: '第二个项目' });
    const rejectProject = await engine.waitForIdle(second.id);
    const rejected = await send(body(rejectProject, 'reject', { reject_reason: '暂不放量', feedback_note: 'HTTP 驳回' }));
    assert.equal(rejected.status, 200);
    await engine.waitForIdle(rejectProject.id);
    assert.equal((await engine.get(rejectProject.id)).approvals[0].reason, '暂不放量：HTTP 驳回');
    assert.deepEqual((await feedback(root)).map(row => row.kind), ['approval-modify', 'approval-reject']);
  } finally { await server.close(); }
}));
