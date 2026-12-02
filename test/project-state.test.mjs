import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createProjectState } from '../src/packages/project-state.mjs';
import { DatabaseSync } from 'node:sqlite';
import { transitionEvents } from '../src/packages/project-events.mjs';

test('旧 JSON 只导入一次；之后单项目与建项请求在 SQLite 保存', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'package-sqlite-'));
  try {
    await mkdir(path.join(root, 'data'));
    const legacy = path.join(root, 'data/package-projects.json');
    await writeFile(legacy, JSON.stringify({ projects: [{ id: 'p1', stage: 'scope' }], requests: { first: { projectId: 'p1' } } }));
    const store = createProjectState(root);
    assert.equal((await store.load()).projects[0].stage, 'scope');
    store.put({ id: 'p1', stage: 'accept' });
    store.put({ id: 'p2', stage: 'review' }, 'second', { projectId: 'p2' });
    await writeFile(legacy, JSON.stringify({ projects: [{ id: 'p1', stage: 'tampered' }], requests: {} }));
    const restored = await createProjectState(root).load();
    assert.deepEqual(restored.projects.map(p => [p.id, p.stage]), [['p1', 'accept'], ['p2', 'review']]);
    assert.deepEqual(Object.keys(restored.requests).sort(), ['first', 'second']);
    assert.equal((await stat(path.join(root, 'data/package-projects.sqlite'))).mode & 0o777, 0o600);
    const inspect = new DatabaseSync(path.join(root, 'data/package-projects.sqlite'));
    assert.equal(inspect.prepare('PRAGMA journal_mode').get().journal_mode, 'wal');
    inspect.close();
    assert.match(await readFile(legacy, 'utf8'), /tampered/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('项目事件与状态同库保存，按序读取并对重复入站去重', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'package-events-'));
  try {
    const store = createProjectState(root);
    await store.load();
    const initial = { id: 'p1', stage: 'specify', history: [], approvals: [] };
    const next = { ...initial, stage: 'confirm-spec',
      history: [{ task: 'specify', node: 'specify', role: 'product', outputs: ['spec'] }] };
    store.put(initial, null, null, transitionEvents(null, initial).map((event, index) => ({ ...event, key: `initial:${index}` })));
    store.put(next, null, null, transitionEvents(initial, next).map((event, index) => ({ ...event, key: `next:${index}` })));
    const incoming = { key: 'message:m1', type: 'message.received', ref: 'm1', data: { preview: '补充需求' } };
    assert.equal(store.appendEvent('p1', incoming), true);
    assert.equal(store.appendEvent('p1', incoming), false);
    assert.deepEqual(store.events('p1').map(event => event.type),
      ['project.created', 'stage.changed', 'task.completed', 'message.received']);
    const first = store.events('p1', { limit: 2 });
    assert.deepEqual(store.events('p1', { after: first.at(-1).seq }).map(event => event.type),
      ['task.completed', 'message.received']);
    assert.deepEqual((await createProjectState(root).load()).projects[0].stage, 'confirm-spec');
    store.close();
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('同一任务重做和重复失败都会形成独立事件', () => {
  const first = { id: 'p1', stage: 'build', history: [], attempts: [] };
  const failed = { ...first, attempts: [{ task: 'build:code', node: 'build', role: 'developer',
    status: 'failed', summary: '首次未通过' }] };
  const failedAgain = { ...failed, attempts: [...failed.attempts, { task: 'build:code',
    node: 'build', role: 'developer', status: 'failed', summary: '再次未通过' }] };
  const completed = { ...failedAgain, history: [{ task: 'build:code', node: 'build', role: 'developer' }] };
  const redone = { ...completed, history: [...completed.history, { task: 'build:code',
    node: 'build', role: 'developer' }] };
  assert.deepEqual(transitionEvents(failed, failedAgain).map(event => event.type), ['task.failed']);
  assert.deepEqual(transitionEvents(completed, redone).map(event => event.type), ['task.completed']);
});
