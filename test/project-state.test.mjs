import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createProjectState } from '../src/packages/project-state.mjs';
import { DatabaseSync } from 'node:sqlite';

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
