import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, realpath, rm, symlink } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { piWorkTools, runPiWork } from '../src/agents/pi-work.mjs';
import { loadPackage } from '../src/packages/store.mjs';
import { validateDefinition } from '../src/packages/schema.mjs';
import { runAgent } from '../src/agents/run.mjs';
import { acquireCapacity } from '../src/agents/capacity.mjs';

async function fixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'pi-text-'));
  const projectDir = path.join(root, 'workspace/p');
  const pluginPath = path.join(root, 'plugin');
  await mkdir(path.join(projectDir, 'report'), { recursive: true });
  await mkdir(path.join(pluginPath, 'skills/proof/references'), { recursive: true });
  const skill = path.join(pluginPath, 'skills/proof/SKILL.md');
  const profile = path.join(pluginPath, 'skills/proof/references/document-profile.md');
  await writeFile(skill, '---\nname: proof\ndescription: 校对\n---\n检查文字。');
  await writeFile(profile, '# 校对报告参考\n逐条给出原句、问题和建议改写。');
  const definition = { sharedPrompt: '团队规则', promptText: '校对员', read: ['report/'], write: ['report/'], skills: ['team:proof'], pluginPath, skillFiles: [await realpath(skill), await realpath(profile)], skillOutputs: { proof: ['report/result.md'] }, skillResources: { proof: [{ name: 'skills/proof/references/document-profile.md', path: await realpath(profile) }] }, knowledgePages: [] };
  return { root, projectDir, definition };
}

test('Pi text task loads real Skill and writes only declared output', async () => {
  const { root, projectDir, definition } = await fixture();
  const progress = [];
  try {
    const result = await runPiWork({ runtimeRoot: root, projectDir, definition, taskSkills: ['proof'], taskOutputs: ['report/result.md'], prompt: '校对报告', onProgress: p => progress.push(p), env: { MODEL_PI_BASE_URL: 'https://example.com/v1', MODEL_PI_API_KEY: 'test', MODEL_NAME: 'quick' },
      makeAgent: ({ tools }) => ({
        prompt: async () => {
          const load = tools.find(t => t.name === 'load_skill');
          const write = tools.find(t => t.name === 'write_project');
          assert.match((await load.execute('1', { skill: 'proof' })).content[0].text, /检查文字/);
          await assert.rejects(write.execute('2', { file: 'report/other.md', content: 'no' }), /未声明/);
          await write.execute('3', { file: 'report/result.md', content: '已校对的报告' });
        },
        state: { messages: [{ role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: '报告已校对' }] }] },
      }),
    });
    assert.equal(result.ok, true, result.error);
    assert.equal(await readFile(path.join(projectDir, 'report/result.md'), 'utf8'), '已校对的报告');
    assert.ok(progress.some(p => p.tool === 'Skill' && p.file === 'team:proof' && p.status === 'succeeded'));
    assert.ok(progress.some(p => p.tool === 'Write' && p.file === 'report/result.md'));
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('Pi Markdown 任务只加载当前 Skill 的文档参考，JSON 任务不增加写作提示', async () => {
  const { root, projectDir, definition } = await fixture();
  const prompts = [];
  const common = { runtimeRoot: root, projectDir, definition, taskSkills: ['proof'],
    prompt: '整理本任务交付', env: { MODEL_PI_BASE_URL: 'https://example.com/v1', MODEL_PI_API_KEY: 'test', MODEL_NAME: 'quick' },
    makeAgent: ({ systemPrompt }) => {
      prompts.push(systemPrompt);
      return { prompt: async () => {}, state: { messages: [{ role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: '完成' }] }] } };
    } };
  try {
    assert.equal((await runPiWork({ ...common, taskOutputs: ['report/result.md'] })).ok, true);
    assert.equal((await runPiWork({ ...common, taskOutputs: ['report/result.json'] })).ok, true);
    assert.match(prompts[0], /飞书文档发布补充要求/);
    assert.match(prompts[0], /校对报告参考/);
    assert.doesNotMatch(prompts[1], /飞书文档发布补充要求|校对报告参考/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('Pi 条件 Markdown 可加载提示的 Skill 并写提示产物', async () => {
  const { root, projectDir, definition } = await fixture();
  try {
    const skill = path.join(definition.pluginPath, 'skills/optional/SKILL.md');
    const profile = path.join(definition.pluginPath, 'skills/optional/references/document-profile.md');
    await mkdir(path.dirname(profile), { recursive: true });
    await writeFile(skill, '---\nname: optional\ndescription: 可选附录\n---\n写可选附录。');
    await writeFile(profile, '# 附录参考\n适用产物：report/optional.md。');
    definition.skills.push('team:optional');
    definition.skillFiles.push(await realpath(skill), await realpath(profile));
    definition.skillOutputs.optional = ['report/optional.md'];
    definition.skillResources.optional = [{ name: 'skills/optional/references/document-profile.md', path: await realpath(profile) }];
    const result = await runPiWork({ runtimeRoot: root, projectDir, definition, taskSkills: ['proof'], taskOutputs: ['report/result.md'], documentSkills: ['proof', 'optional'], documentOutputs: ['report/result.md', 'report/optional.md'], prompt: '写校对报告和可选附录', env: { MODEL_PI_BASE_URL: 'https://example.com/v1', MODEL_PI_API_KEY: 'test', MODEL_NAME: 'quick' },
      makeAgent: ({ tools, systemPrompt }) => ({
        prompt: async () => {
          assert.match(systemPrompt, /附录参考/);
          await tools.find(t => t.name === 'load_skill').execute('1', { skill: 'optional' });
          await tools.find(t => t.name === 'write_project').execute('2', { file: 'report/optional.md', content: '# 可选附录\n已完成' });
          await assert.rejects(tools.find(t => t.name === 'write_project').execute('3', { file: 'report/other.md', content: '越权' }), /未声明/);
        },
        state: { messages: [{ role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: '完成' }] }] },
      }),
    });
    assert.equal(result.ok, true, result.error);
    assert.match(await readFile(path.join(projectDir, 'report/optional.md'), 'utf8'), /已完成/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('Pi text tools reject symlink writes outside the project', async () => {
  const { root, projectDir, definition } = await fixture();
  const outside = path.join(root, 'outside');
  await mkdir(outside);
  await symlink(outside, path.join(projectDir, 'report/link'));
  try {
    const tools = await piWorkTools({ root, projectDir, definition, allowedSkills: ['proof'], allowedFiles: ['report/link/escape.md'] });
    await assert.rejects(tools.find(t => t.name === 'write_project').execute('1', { file: 'report/link/escape.md', content: 'escape' }), /软链接/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('user stop and timeout do not become SDK fallback candidates', async () => {
  const { root, projectDir, definition } = await fixture();
  const common = { runtimeRoot: root, projectDir, definition, taskSkills: ['proof'], taskOutputs: ['report/result.md'], prompt: '校对报告', env: { MODEL_PI_BASE_URL: 'https://example.com/v1', MODEL_PI_API_KEY: 'test', MODEL_NAME: 'quick' } };
  try {
    const control = {};
    const stopped = await runPiWork({ ...common, control, makeAgent: () => ({
      abort() { this.reject?.(Error('aborted')); },
      prompt() { return new Promise((_, reject) => { this.reject = reject; setImmediate(() => control.stop()); }); },
    }) });
    assert.equal(stopped.stopped, true);
    assert.equal(stopped.ok, false);
    const timedOut = await runPiWork({ ...common, timeoutMs: 5, makeAgent: () => ({ abort() {}, prompt: async () => new Promise(() => {}) }) });
    assert.equal(timedOut.timedOut, true);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('app studio declares Pi only for text task breakdown and architecture review', async () => {
  const pack = await loadPackage(path.join(process.cwd(), 'team-packages/app-studio'));
  const pi = pack.workflow.nodes.filter(n => n.execution === 'pi').map(n => n.id);
  assert.deepEqual(pi, ['tasks', 'review']);
  assert.equal(pack.workflow.nodes.find(n => n.id === 'implement').execution, 'sdk');
  const wrong = structuredClone(pack.workflow);
  wrong.nodes.find(n => n.id === 'implement').execution = 'pi';
  assert.throws(() => validateDefinition(pack.manifest, wrong), /Pi 文本任务/);
  const hinted = structuredClone(pack.workflow), manifest = structuredClone(pack.manifest);
  hinted.nodes.find(n => n.id === 'tasks').documentHints = { skills: ['architecture'], outputs: ['architecture'] };
  manifest.skills.find(s => s.id === 'architecture').tools.push('WebSearch');
  manifest.roles.find(r => r.id === 'architect').tools.push('WebSearch');
  assert.throws(() => validateDefinition(manifest, hinted), /Pi 文本任务的技能不能要求网络/);
});

test('stopping a Pi text task never enters the occupied SDK queue', async () => {
  const { root, projectDir, definition } = await fixture();
  const leases = [], control = {};
  try {
    for (let i = 0; i < 3; i++) leases.push(await acquireCapacity({ root, lane: 'work', limit: 3 }));
    const result = await runAgent({ runtimeRoot: root, projectDir, role: 'author', definition, mode: 'work', execution: 'pi', control, queueTimeoutMs: 30, timeoutMs: 1000, prompt: '校对', taskSkills: ['proof'], taskOutputs: ['report/result.md'], env: { MODEL_PI_BASE_URL: 'https://example.com/v1', MODEL_PI_API_KEY: 'test', MODEL_NAME: 'quick' },
      makeAgent: () => ({ abort() { this.reject?.(Error('aborted')); }, prompt() { return new Promise((_, reject) => { this.reject = reject; setImmediate(() => control.stop()); }); } }),
    });
    assert.equal(result.stopped, true);
    assert.notEqual(result.queueTimedOut, true);
  } finally { for (const release of leases) await release(); await rm(root, { recursive: true, force: true }); }
});

test('Pi 写入后失败保留产物且不进入 SDK 回退队列', async () => {
  const { root, projectDir, definition } = await fixture();
  const leases = [];
  try {
    for (let i = 0; i < 3; i++) leases.push(await acquireCapacity({ root, lane: 'work', limit: 3 }));
    const result = await runAgent({ runtimeRoot: root, projectDir, role: 'author', definition, mode: 'work', execution: 'pi',
      queueTimeoutMs: 20, timeoutMs: 1000, prompt: '校对', taskSkills: ['proof'], taskOutputs: ['report/result.md'],
      env: { MODEL_PI_BASE_URL: 'https://example.com/v1', MODEL_PI_API_KEY: 'test', MODEL_NAME: 'quick' },
      makeAgent: ({ model, tools }) => ({ state: { messages: [] }, abort() {}, async prompt() {
        assert.equal(model.maxTokens, 12000);
        await tools.find(t => t.name === 'write_project').execute('1', { file: 'report/result.md', content: '第一轮已写入' });
        throw Error('模型中断');
      } }),
    });
    assert.equal(result.ok, false);
    assert.equal(result.sideEffects, true);
    assert.match(result.error, /未自动重跑/);
    assert.notEqual(result.queueTimedOut, true);
    assert.equal(await readFile(path.join(projectDir, 'report/result.md'), 'utf8'), '第一轮已写入');
  } finally { for (const release of leases) await release(); await rm(root, { recursive: true, force: true }); }
});

test('Pi 文本输出上限可配置且范围受限', async () => {
  const { root, projectDir, definition } = await fixture();
  try {
    const bad = await runPiWork({ runtimeRoot: root, projectDir, definition, taskSkills: ['proof'], taskOutputs: ['report/result.md'], prompt: '校对',
      env: { PI_WORK_MAX_OUTPUT_TOKENS: '90000' } });
    assert.match(bad.error, /4096～32768/);
  } finally { await rm(root, { recursive: true, force: true }); }
});
