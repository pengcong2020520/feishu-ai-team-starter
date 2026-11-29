import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createChangeFeed } from '../src/workbench/change-feed.mjs';
import { startPreview } from '../src/preview.mjs';
import { DatabaseSync } from 'node:sqlite';

test('SQLite 变更游标持久化，按顺序返回项目与消息增量', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'change-feed-'));
  try {
    const first = createChangeFeed(root);
    assert.equal(first.current(), 0);
    const seen = [];
    const unsubscribe = first.subscribe(change => seen.push(change.cursor));
    first.publish('project', 'p1');
    first.publish('message', 'p1');
    unsubscribe();
    first.publish('project', 'p2');
    const inspect = new DatabaseSync(path.join(root, 'data/workbench-changes.sqlite'));
    assert.equal(inspect.prepare('PRAGMA journal_mode').get().journal_mode, 'wal');
    inspect.close();
    assert.deepEqual(seen, [1, 2]);
    assert.deepEqual(first.changes(1).events.map(event => [event.seq, event.kind, event.projectId]), [[2, 'message', 'p1'], [3, 'project', 'p2']]);
    assert.equal(first.changes(0, 1).reset, true);
    first.close();
    const reopened = createChangeFeed(root);
    assert.equal(reopened.current(), 3);
    assert.equal(reopened.changes(3).events.length, 0);
    reopened.close();
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('工作台按游标只读取受影响项目，SSE 不触发全站快照', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'change-feed-http-'));
  const feed = createChangeFeed(root);
  const selected = [];
  let fullReads = 0;
  const flow = {
    changeFeed: feed,
    packages: {
      get: async id => id === 'p1' ? { id: 'p1' } : null,
      snapshot: async ids => { selected.push(ids); return ids.map(id => ({ id })); },
    },
    getState: async () => { fullReads++; return { projects: [] }; },
  };
  const server = await startPreview({ root, flow, workbenchPort: 0, modelPort: 0 });
  try {
    const base = `http://127.0.0.1:${server.workbenchPort}`;
    const stream = await fetch(base + '/api/events');
    const reader = stream.body.getReader();
    assert.match(new TextDecoder().decode((await reader.read()).value), /"cursor":0/);
    feed.publish('project', 'p1');
    assert.match(new TextDecoder().decode((await reader.read()).value), /"cursor":1/);
    const response = await fetch(base + '/api/packages/changes?after=0');
    const delta = await response.json();
    assert.deepEqual(delta.projects, [{ id: 'p1' }]);
    assert.deepEqual(selected, [['p1']]);
    assert.equal(fullReads, 0);
    await reader.cancel();
  } finally { await server.close(); await rm(root, { recursive: true, force: true }); }
});
