import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { loadPackage } from '../src/packages/store.mjs';
import { validateOutputs } from '../src/packages/runtime.mjs';
import { validateDefinition } from '../src/packages/schema.mjs';
import { runPlatformHook } from '../src/packages/hooks.mjs';

test('完整应用团队可分发，但伪造的测试和部署报告不能推进流程', async () => {
  const pack = await loadPackage('team-packages/app-studio');
  assert.deepEqual(pack.manifest.roles.map(role => role.id), ['product', 'designer', 'architect', 'developer', 'qa']);
  const unsafe = structuredClone(pack.workflow);
  unsafe.nodes.find(node => node.id === 'confirm-deploy').release = false;
  assert.throws(() => validateDefinition(pack.manifest, unsafe), /人工发布关口/);
  const missingReceipt = structuredClone(pack.workflow);
  missingReceipt.nodes.find(node => node.id === 'deploy').outputs = [];
  assert.throws(() => validateDefinition(pack.manifest, missingReceipt), /release\/deployment.json 回执/);
  const missingRecovery = structuredClone(pack.workflow);
  delete missingRecovery.nodes.find(node => node.id === 'deploy').route;
  assert.throws(() => validateDefinition(pack.manifest, missingRecovery), /发布节点必须按平台回执/);
  const directory = await mkdtemp(path.join(os.tmpdir(), 'app-studio-'));
  try {
    await mkdir(path.join(directory, 'qa'));
    await mkdir(path.join(directory, 'release'));
    for (const id of ['verification', 'deploy']) {
      const node = pack.workflow.nodes.find(item => item.id === id);
      assert.equal(await validateOutputs(pack, node, directory, 1, { skipPlatform: true }), 'next');
      await assert.rejects(() => validateOutputs(pack, node, directory), /ENOENT/);
    }
    await writeFile(path.join(directory, 'qa/verification.json'), '{"status":"pass"}');
    await writeFile(path.join(directory, 'release/deployment.json'), '{"status":"pass"}');
    for (const id of ['verification', 'deploy']) {
      const node = pack.workflow.nodes.find(item => item.id === id);
      assert.equal(await validateOutputs(pack, node, directory), 'next');
    }
    const project = { visits: { verification: 1, deploy: 1 } };
    await assert.rejects(() => runPlatformHook({ project, node: pack.workflow.nodes.find(n => n.id === 'verification'), pack, directory, save: async () => {} }), /ENOENT|文件/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('平台 Hook 按节点访问只记录一次，并复用真实测试回执部署', async () => {
  const pack = await loadPackage('team-packages/app-studio');
  const project = { visits: { verification: 1, deploy: 1 } };
  const nodes = Object.fromEntries(pack.workflow.nodes.map(node => [node.id, node]));
  let tests = 0, deploys = 0, saves = 0;
  const runners = {
    'app-verification': async () => { tests++; return { status: 'pass', source: 'platform-docker', sourceHash: 'fixed' }; },
    'app-deployment': async (_pack, _directory, options) => { deploys++; assert.equal(options.verification.sourceHash, 'fixed'); return { status: 'pass', source: 'platform-docker' }; },
  };
  const run = node => runPlatformHook({ project, node: nodes[node], pack, directory: '/unused', save: async () => { saves++; }, runners });
  await assert.rejects(() => run('deploy'), /缺少平台实际测试/);
  await run('verification'); await run('verification');
  await run('deploy'); await run('deploy');
  assert.deepEqual([tests, deploys, saves], [1, 1, 2]);
});

test('发布修复回执只记录一次，供工作流按 revise 回到修复', async () => {
  const pack = await loadPackage('team-packages/app-studio');
  const project = { visits: { deploy: 1 }, hooks: { 'verification:1': { hook: 'app-verification', status: 'pass', sourceHash: 'hash' } } };
  const node = pack.workflow.nodes.find(item => item.id === 'deploy');
  let runs = 0;
  const run = () => runPlatformHook({ project, node, pack, directory: '/unused', save: async () => {}, runners: {
    'app-deployment': async () => { runs++; return { status: 'revise', source: 'platform-docker', error: '迁移失败' }; },
  } });
  assert.equal((await run()).status, 'revise');
  assert.equal((await run()).status, 'revise');
  assert.equal(runs, 1);
  assert.equal(node.route.cases.revise, 'repair');
});
