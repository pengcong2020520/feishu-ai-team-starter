import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, mkdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { acquireCapacity, capacityStatus, concurrencyLimit } from '../src/agents/capacity.mjs';
import { runAgent } from '../src/agents/run.mjs';

test('重型任务占满时，快车道与管理员保底通道独立可用', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'capacity-lanes-'));
  const leases = [];
  try {
    for (let i = 0; i < 3; i++) leases.push(await acquireCapacity({ root, lane: 'work', limit: 3, role: 'work' }));
    leases.push(await acquireCapacity({ root, lane: 'fast', limit: 16, role: 'route' }));
    leases.push(await acquireCapacity({ root, lane: 'admin', role: 'admin' }));
    assert.equal((await capacityStatus(root, 3)).active, 3);
    assert.equal((await capacityStatus(root, 16, 'fast')).active, 1);
    assert.equal((await capacityStatus(root, 1, 'admin')).active, 1);
  } finally { for (const release of leases) await release(); await rm(root, { recursive: true, force: true }); }
});

test('快车道满载不会挡住正式任务或管理员；第十七个快任务可取消', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'capacity-fast-'));
  const leases = [];
  try {
    for (let i = 0; i < 16; i++) leases.push(await acquireCapacity({ root, lane: 'fast', limit: 16, role: 'chat' }));
    const abort = new AbortController();
    let queued = false, notifyQueued;
    const queuedEvent = new Promise(resolve => { notifyQueued = resolve; });
    const waiting = acquireCapacity({ root, lane: 'fast', limit: 16, role: 'overflow', signal: abort.signal, intervalMs: 5, onQueued: value => { queued = value; if (value) notifyQueued(); } });
    let timeout;
    try { await Promise.race([queuedEvent, new Promise((_, reject) => { timeout = setTimeout(() => reject(Error('快车道未排队')), 2000); })]); }
    finally { clearTimeout(timeout); }
    assert.equal(queued, true);
    leases.push(await acquireCapacity({ root, lane: 'work', limit: 3, role: 'work' }));
    leases.push(await acquireCapacity({ root, lane: 'admin', role: 'admin' }));
    abort.abort();
    await assert.rejects(waiting, /abort/i);
  } finally { for (const release of leases) await release(); await rm(root, { recursive: true, force: true }); }
});

test('Pi 路由不等待被占满的重型名额', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'capacity-route-'));
  const leases = [], oldKey = process.env.MODEL_API_KEY;
  try {
    for (let i = 0; i < 3; i++) leases.push(await acquireCapacity({ root, lane: 'work', limit: 3, role: 'work' }));
    const projectDir = path.join(root, 'workspace/p');
    await mkdir(projectDir, { recursive: true });
    process.env.MODEL_API_KEY = '';
    const result = await runAgent({ root, runtimeRoot: root, projectDir, role: 'product', mode: 'route', prompt: '只路由', outputSchema: { properties: { kind: { enum: ['reply'] } } }, queueTimeoutMs: 25, timeoutMs: 50 });
    assert.notEqual(result.queueTimedOut, true);
    assert.match(result.error, /缺少 Pi 模型接口地址|缺少 Pi 模型密钥/);
  } finally {
    if (oldKey === undefined) delete process.env.MODEL_API_KEY; else process.env.MODEL_API_KEY = oldKey;
    for (const release of leases) await release();
    await rm(root, { recursive: true, force: true });
  }
});

test('管理员名额固定一个，快车道默认为十六', () => {
  assert.equal(concurrencyLimit('admin'), 1);
  if (!process.env.FAST_CONCURRENCY) assert.equal(concurrencyLimit('fast'), 16);
  assert.throws(() => concurrencyLimit('unknown'), /未知执行通道/);
});
