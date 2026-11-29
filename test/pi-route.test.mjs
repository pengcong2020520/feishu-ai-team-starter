import test from 'node:test';
import assert from 'node:assert/strict';
import { parseRoute, runPiRoute } from '../src/agents/pi-route.mjs';
import { routingSchema } from '../src/packages/group-routing.mjs';

test('Pi 路由只接受完整且受限的结构', () => {
  assert.deepEqual(parseRoute('{"role":"writer","kind":"reply","reason":"回答稿件问题"}', routingSchema),
    { role: 'writer', kind: 'reply', reason: '回答稿件问题' });
  assert.throws(() => parseRoute('{"role":"writer","kind":"approve","reason":"批准"}', routingSchema));
  assert.throws(() => parseRoute('{"role":"writer","kind":"reply","reason":"回答","extra":true}', routingSchema));
  assert.throws(() => parseRoute('前言 {"role":"writer"}', routingSchema));
});

test('Pi 路由调用 Agent 并报告单轮用量', async () => {
  let sent;
  const result = await runPiRoute({
    prompt: '把问题交给 writer', outputSchema: routingSchema,
    env: { MODEL_BASE_URL: 'https://example.com/api/compatible', MODEL_API_KEY: 'test-key', MODEL_NAME: 'test-model' },
    makeAgent: () => ({
      state: { messages: [{ role: 'assistant', stopReason: 'stop',
        content: [{ type: 'text', text: '{"role":"writer","kind":"reply","reason":"回答问题"}' }],
        usage: { input: 24, output: 12, cacheRead: 3, cacheWrite: 2 } }] },
      async prompt(text) { sent = text; }, abort() {},
    }),
  });
  assert.equal(result.ok, true);
  assert.equal(result.structured.role, 'writer');
  assert.deepEqual([result.stats.inputTokens, result.stats.outputTokens, result.stats.cacheReadInputTokens], [24, 12, 3]);
  assert.match(sent, /输出 JSON 结构/);
});

test('Pi 路由上下文过长时不调用模型', async () => {
  const result = await runPiRoute({ prompt: '字'.repeat(24001), outputSchema: routingSchema });
  assert.equal(result.ok, false);
  assert.match(result.error, /过长/);
});
