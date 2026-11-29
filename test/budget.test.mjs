import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { budgetRates, estimatedCost, createProjectBudget } from '../src/agents/budget.mjs';
import { runPiRoute } from '../src/agents/pi-route.mjs';

const env = { AGENT_PROJECT_BUDGET_USD: '0.05', MODEL_INPUT_USD_PER_MTOK: '1', MODEL_OUTPUT_USD_PER_MTOK: '2' };

test('项目预算按工作区隔离，记录实际 token 并在重启后保留', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'team-budget-'));
  try {
    const first = createProjectBudget(root, env);
    assert.equal((await stat(path.join(root, 'data/agent-budget'))).mode & 0o777, 0o700);
    assert.equal((await stat(path.join(root, 'data/agent-budget/usage.sqlite'))).mode & 0o777, 0o600);
    assert.equal(first.remaining('/project/a'), 0.05);
    assert.equal(first.record('/project/a', { inputTokens: 10000, outputTokens: 5000 }), 0.02);
    first.close();
    const second = createProjectBudget(root, env);
    assert.ok(Math.abs(second.remaining('/project/a') - 0.03) < 1e-8);
    assert.equal(second.remaining('/project/b'), 0.05);
    second.close();
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('预算需明确价格，缓存与供应商费用均计入估算', () => {
  assert.throws(() => budgetRates({ AGENT_PROJECT_BUDGET_USD: '1' }), /MODEL_INPUT_USD_PER_MTOK/);
  assert.equal(estimatedCost({ inputTokens: 1000, cacheReadInputTokens: 1000, costUsd: 0.01 }, budgetRates(env)), 0.01);
});

test('Pi 路由在预算不足时不启动模型', async () => {
  let started = false;
  const result = await runPiRoute({ prompt: '请路由', outputSchema: { properties: { kind: { enum: ['reply'] } } },
    budgetUsd: 0.000001, env: { ...env, MODEL_BASE_URL: 'https://example.test', MODEL_API_KEY: 'placeholder', MODEL_NAME: 'example' },
    makeAgent: () => { started = true; throw Error('不应启动'); } });
  assert.equal(result.ok, false);
  assert.match(result.error, /预算不足/);
  assert.equal(started, false);
});
