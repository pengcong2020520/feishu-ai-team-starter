import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { installPackage, listPackages } from '../src/packages/store.mjs';

test('工作台团队目录使用短 TTL，过期后重新校验不可变包', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'package-cache-'));
  try {
    const lock = await installPackage('examples/team-package', root);
    let time = 0;
    const options = { now: () => time, ttlMs: 3000 };
    const first = await listPackages(root, options);
    assert.equal(first.length, 1);
    first[0].name = '客户端修改';
    assert.notEqual((await listPackages(root, options))[0].name, '客户端修改');
    const manifest = JSON.parse(await readFile(path.join(lock.directory, 'manifest.json'), 'utf8'));
    const promptFile = path.join(lock.directory, manifest.roles[0].prompt);
    await writeFile(promptFile, (await readFile(promptFile, 'utf8')) + '\n篡改');
    time = 1000;
    assert.equal((await listPackages(root, options)).length, 1);
    time = 3001;
    await assert.rejects(() => listPackages(root, options), /被修改/);
  } finally { await rm(root, { recursive: true, force: true }); }
});
