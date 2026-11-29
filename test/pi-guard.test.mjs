import test from 'node:test';
import assert from 'node:assert/strict';
import { piTurnGuard } from '../src/agents/pi-guard.mjs';
import { runPiRoute } from '../src/agents/pi-route.mjs';

const env = { AGENT_PROJECT_BUDGET_USD: '1', MODEL_INPUT_USD_PER_MTOK: '1', MODEL_OUTPUT_USD_PER_MTOK: '2' };
const agentFixture = () => {
  let listener, aborted = false;
  return {
    state: { messages: [] },
    subscribe(fn) { listener = fn; return () => { listener = null; }; },
    abort() { aborted = true; },
    emit(event) { return listener?.(event); },
    get aborted() { return aborted; },
  };
};

test('Pi 收到每轮用量即累计，达到预算停止下一步', () => {
  const agent = agentFixture();
  const stats = { turns: 0, inputTokens: 0, outputTokens: 0, cacheReadInputTokens: 0, cacheCreationInputTokens: 0 };
  const guard = piTurnGuard(agent, stats, { mode: 'chat', budgetUsd: 0.002, env });
  const reply = { role: 'assistant', usage: { input: 1000, output: 500, cost: { total: 0.001 } } };
  agent.state.messages.push(reply);
  agent.emit({ type: 'message_end', message: reply });
  assert.equal(stats.turns, 1);
  assert.equal(stats.inputTokens, 1000);
  assert.equal(stats.outputTokens, 500);
  assert.equal(agent.aborted, true);
  assert.match(guard.reason, /预算/);
  guard.collect();
  assert.equal(stats.turns, 1);
  guard.close();
});

test('Pi 在新一轮开始前执行最大轮次硬停止', () => {
  const agent = agentFixture();
  const stats = { turns: 0, inputTokens: 0, outputTokens: 0, cacheReadInputTokens: 0, cacheCreationInputTokens: 0 };
  const guard = piTurnGuard(agent, stats, { mode: 'route', env: { PI_ROUTE_MAX_TURNS: '1' } });
  const reply = { role: 'assistant', usage: { input: 5 } };
  agent.state.messages.push(reply);
  agent.emit({ type: 'message_end', message: reply });
  agent.emit({ type: 'turn_start' });
  assert.equal(agent.aborted, true);
  assert.match(guard.reason, /最大 1 轮/);
  guard.close();
});

test('Pi 中途失败仍返回已经消耗的 token 和费用', async () => {
  const state = { messages: [] };
  const result = await runPiRoute({
    prompt: '判断角色', outputSchema: { properties: { kind: { enum: ['reply'] } } },
    env: { MODEL_BASE_URL: 'https://example.test', MODEL_API_KEY: 'placeholder', MODEL_NAME: 'example' },
    makeAgent: () => ({ state, abort() {}, async prompt() {
      state.messages.push({ role: 'assistant', usage: { input: 1200, output: 100, cost: { total: 0.003 } } });
      throw Error('网络中断');
    } }),
  });
  assert.equal(result.ok, false);
  assert.equal(result.stats.inputTokens, 1200);
  assert.equal(result.stats.costUsd, 0.003);
});
