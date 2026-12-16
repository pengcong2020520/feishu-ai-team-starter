import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { piRouteModel, piGatewayConfig } from '../src/agents/pi-route.mjs';
import { parsePiReview, runPiReview, runPiReadOnly } from '../src/agents/pi-review.mjs';
import { runAgent } from '../src/agents/run.mjs';
import { acquireCapacity } from '../src/agents/capacity.mjs';

test('Pi model supports explicit OpenAI-compatible protocol without SDK configuration', () => {
  const common = { MODEL_PI_BASE_URL: 'https://example.com/v1', MODEL_PI_API_KEY: 'test-key', MODEL_FAST_NAME: 'quick-model' };
  for (const api of ['anthropic-messages', 'openai-completions', 'openai-responses']) {
    const { model } = piRouteModel({ ...common, MODEL_PI_API: api });
    assert.equal(model.api, api);
    assert.equal(model.baseUrl, common.MODEL_PI_BASE_URL);
  }
  assert.throws(() => piRouteModel({ ...common, MODEL_PI_API: 'wrong' }), /MODEL_PI_API/);
  const { model: qwen } = piRouteModel({ ...common, MODEL_PI_API: 'openai-completions', MODEL_PI_REASONING_EFFORT: 'none' });
  assert.equal(qwen.reasoning, true);
  assert.equal(qwen.thinkingLevelMap.off, 'none');
  assert.equal(qwen.compat.supportsReasoningEffort, true);
  assert.throws(() => piRouteModel({ ...common, MODEL_PI_API: 'anthropic-messages', MODEL_PI_REASONING_EFFORT: 'none' }), /MODEL_PI_REASONING_EFFORT/);
  assert.throws(() => piRouteModel({ ...common, MODEL_PI_API: 'openai-completions', MODEL_PI_REASONING_EFFORT: 'high' }), /MODEL_PI_REASONING_EFFORT/);
});

test('a different Pi gateway cannot inherit the main gateway key or stored credentials', async () => {
  const main = { MODEL_BASE_URL: 'https://main.example/v1', MODEL_API_KEY: 'main-secret', MODEL_FAST_NAME: 'quick' };
  assert.throws(() => piGatewayConfig({ ...main, MODEL_PI_BASE_URL: 'https://other.example/v1' }), /MODEL_PI_API_KEY/);
  assert.throws(() => piGatewayConfig({ ...main, MODEL_PI_BASE_URL: 'https://main.example/v2' }), /MODEL_PI_API_KEY/);
  assert.equal(piGatewayConfig({ ...main, MODEL_PI_BASE_URL: 'https://main.example/v1/' }).apiKey, 'main-secret');
  const { models } = piRouteModel({ ...main, MODEL_PI_BASE_URL: 'https://other.example/v1', MODEL_PI_API_KEY: 'pi-secret' });
  const resolved = await models.getProvider('team-gateway').auth.apiKey.resolve({ credential: { key: 'stored-wrong-secret' }, signal: new AbortController().signal });
  assert.equal(resolved.auth.apiKey, 'pi-secret');
});

test('Pi review requires real project reads and returns structured evidence', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'pi-review-'));
  const projectDir = path.join(root, 'workspace', 'project');
  await mkdir(path.join(projectDir, 'report'), { recursive: true });
  await writeFile(path.join(projectDir, 'report/result.md'), '具体报告正文');
  const reads = [];
  try {
    const result = await runPiReview({ runtimeRoot: root, projectDir, prompt: '检查报告', outputSchema: { type: 'object' }, definition: { sharedPrompt: '团队规则', promptText: '审核员', read: ['report/'], knowledgePages: [] },
      env: { MODEL_PI_BASE_URL: 'https://example.com/v1', MODEL_PI_API_KEY: 'test', MODEL_NAME: 'quick' },
      onProgress: value => reads.push(value),
      makeAgent: ({ tools }) => ({
        prompt: async () => { const read = tools.find(t => t.name === 'read_project'); const value = await read.execute('call', { file: 'report/result.md' }); assert.match(value.content[0].text, /具体报告正文/); },
        state: { messages: [{ role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: JSON.stringify({ passed: true, summary: '报告结构完整', blockers: [], evidence: [{ artifact: 'report', reason: '已读取正文并检查' }] }) }] }] },
      }),
    });
    assert.equal(result.ok, true);
    assert.deepEqual(reads, [{ tool: 'Read', file: 'report/result.md', status: 'succeeded' }]);
    assert.equal(result.structured.evidence[0].artifact, 'report');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('Pi review rejects incomplete evidence', () => {
  assert.throws(() => parsePiReview('{"passed":true,"summary":"好","blockers":[],"evidence":[{"artifact":"x","reason":""}]}'), /依据无效/);
});

test('archive uses Pi read-only JSON path', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'pi-archive-'));
  const projectDir = path.join(root, 'workspace/project');
  await mkdir(path.join(projectDir, 'context'), { recursive: true });
  try {
    const result = await runPiReadOnly({ runtimeRoot: root, projectDir, mode: 'archive', prompt: '归档证据', outputSchema: { type: 'object' }, definition: { sharedPrompt: '规则', promptText: '归档员', read: ['context/'], knowledgePages: [] }, env: { MODEL_PI_BASE_URL: 'https://example.com/v1', MODEL_PI_API_KEY: 'test', MODEL_NAME: 'quick' },
      makeAgent: () => ({ prompt: async () => {}, state: { messages: [{ role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: '{"summary":"真实归档","outcome":"成果","tags":["研究"],"milestones":[]}' }] }] } }),
    });
    assert.equal(result.ok, true);
    assert.equal(result.structured.summary, '真实归档');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('read-only review does not wait for three occupied SDK slots', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'pi-review-lane-'));
  const leases = [], projectDir = path.join(root, 'workspace/project');
  await mkdir(path.join(projectDir, 'report'), { recursive: true });
  await writeFile(path.join(projectDir, 'report/result.md'), '已完成报告');
  const before = Object.fromEntries(['MODEL_PI_BASE_URL', 'MODEL_PI_API_KEY', 'MODEL_NAME', 'PI_REVIEW_RUNTIME'].map(k => [k, process.env[k]]));
  try {
    process.env.MODEL_PI_BASE_URL = 'https://example.com/v1'; process.env.MODEL_PI_API_KEY = 'test'; process.env.MODEL_NAME = 'quick'; process.env.PI_REVIEW_RUNTIME = 'pi';
    for (let i = 0; i < 3; i++) leases.push(await acquireCapacity({ root, lane: 'work', limit: 3 }));
    const result = await runAgent({ runtimeRoot: root, projectDir, role: 'chief', mode: 'review', prompt: '只读审核', outputSchema: { type: 'object' }, definition: { sharedPrompt: '规则', promptText: '审核员', read: ['report/'], knowledgePages: [] }, queueTimeoutMs: 200,
      makeAgent: ({ tools }) => ({ prompt: async () => { await tools.find(t => t.name === 'read_project').execute('call', { file: 'report/result.md' }); }, state: { messages: [{ role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: JSON.stringify({ passed: true, summary: '通过', blockers: [], evidence: [{ artifact: 'report', reason: '正文已读' }] }) }] }] } }),
    });
    assert.equal(result.ok, true, result.error);
    assert.notEqual(result.queueTimedOut, true);
  } finally {
    for (const [key, value] of Object.entries(before)) if (value === undefined) delete process.env[key]; else process.env[key] = value;
    for (const release of leases) await release();
    await rm(root, { recursive: true, force: true });
  }
});

test('成品检查通过真实 Pi 读取工具和回执解析，分页漏读不能放行', async t => {
  const { inspectDelivery } = await import('../src/packages/delivery-quality.mjs');
  const { loadPackage } = await import('../src/packages/store.mjs');
  const root = await mkdtemp(path.join(os.tmpdir(), 'pi-delivery-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const pack = await loadPackage('examples/team-package');
  const task = pack.workflow.nodes.find(node => node.id === 'review');
  const p = { id: 'demo', demand: '写简报' };
  const file = 'review/brief.md';
  await mkdir(path.join(root, 'workspace/demo/review'), { recursive: true });
  await writeFile(path.join(root, 'workspace/demo', file), '# 简报\n' + '摘要'.repeat(8100));
  const result = {
    passed: true, summary: '简报符合要求', blockers: [],
    artifacts: [{ id: task.outputs[0], reason: '正文完整' }],
  };
  const env = { MODEL_PI_BASE_URL: 'https://example.com/v1', MODEL_PI_API_KEY: 'test', MODEL_NAME: 'quick' };
  const check = (offsets, receipt = result, onProgress) => inspectDelivery({
    root, pack, task, p,
    agent: args => runPiReview({
      ...args, env, onProgress: onProgress || args.onProgress,
      makeAgent: ({ tools }) => ({
        async prompt(prompt) {
          assert.match(prompt, /"artifacts"/);
          assert.match(prompt, /三句项目简报校对稿/);
          assert.doesNotMatch(prompt, /三句项目简报初稿/);
          const read = tools.find(t => t.name === 'read_project');
          for (const offset of offsets) await read.execute('call', { file, offset });
        },
        state: { messages: [{ role: 'assistant', stopReason: 'stop', content: [
          { type: 'text', text: JSON.stringify(receipt) },
        ] }] },
      }),
    }),
  });
  await assert.rejects(check([0, 0, 16000]), /未实际读取/);
  assert.equal((await check([16000, 0, 8000])).passed, true);
  const leaked = [];
  await assert.rejects(check([0, 8000, 16000], { ...result, evidence: [] }, e => leaked.push(e)), /依据无效/);
  assert.deepEqual(leaked, []);
  await assert.rejects(check([0], { ...result, artifacts: [...result.artifacts, ...result.artifacts] }), /依据无效/);
  await assert.rejects(check([0], { ...result, artifacts: [{ id: 'wrong', reason: '错件' }] }), /完整依据/);
  assert.throws(() => parsePiReview(JSON.stringify(result)), /依据无效/);
});
