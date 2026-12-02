import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, symlink, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { piChatTools, parsePiChat, runPiChat } from '../src/agents/pi-chat.mjs';
import { projectKnowledge } from '../src/knowledge/wiki.mjs';
import { chatSchema } from '../src/agents/run.mjs';

const fixture = async fn => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'pi-chat-test-'));
  try {
    const a = path.join(root, 'workspace/a'), b = path.join(root, 'workspace/b');
    await mkdir(path.join(a, 'context'), { recursive: true });
    await mkdir(path.join(b, 'context'), { recursive: true });
    await writeFile(path.join(a, 'context/note.md'), '只属于甲项目');
    await writeFile(path.join(b, 'context/note.md'), '只属于乙项目');
    return await fn({ root, a, b });
  } finally { await rm(root, { recursive: true, force: true }); }
};
const definition = { read: ['context'], sharedPrompt: '你是项目助理。', promptText: '先回答问题。', knowledgePages: [] };
const output = result => JSON.parse(result.content[0].text);

test('Pi 聊天只读工具按项目与角色隔离，软链接不能跨项目', () => fixture(async ({ root, a, b }) => {
  await symlink(path.join(b, 'context/note.md'), path.join(a, 'context/escape.md'));
  const tools = await piChatTools({ root, projectDir: a, definition });
  const read = tools.find(t => t.name === 'read_project');
  assert.match(output(await read.execute('1', { file: 'context/note.md' })).text, /甲项目/);
  await assert.rejects(() => read.execute('2', { file: '../b/context/note.md' }), /路径无效/);
  await assert.rejects(() => read.execute('3', { file: 'context/escape.md' }), /不能读取/);
  const wiki = await projectKnowledge(root, a);
  await wiki.update('project', { id: 'audience', title: '读者', summary: '本项目读者', tags: [], sources: ['用户'], status: 'confirmed', links: [], body: '甲项目服务小店' }, { expectedRevision: '' });
  const lookup = tools.find(t => t.name === 'wiki_lookup');
  assert.match(JSON.stringify(output(await lookup.execute('4', { scope: 'project', action: 'search', query: '小店' }))), /甲项目/);
}));

test('Pi 聊天结果结构受限，成功时保留用量', () => fixture(async ({ root, a }) => {
  assert.throws(() => parsePiChat('{"reply":"好","proposal":{"action":"none","detail":""},"approved":true}'), /字段/);
  assert.equal(parsePiChat('```json\n{"reply":"有 {括号} 和 \\"引号\\"","proposal":{"action":"none","detail":""}}\n```\n补充说明').reply, '有 {括号} 和 "引号"');
  assert.throws(() => parsePiChat('{"reply":"好","proposal":{"action":"none","detail":""},"approved":true}\n多余文本'), /字段/);
  assert.throws(() => parsePiChat('{"reply":"不完整"'), /JSON|Expected/);
  const result = await runPiChat({ runtimeRoot: root, projectDir: a, definition, prompt: '请回答', outputSchema: chatSchema,
    env: { MODEL_BASE_URL: 'https://example.test', MODEL_API_KEY: 'placeholder', MODEL_NAME: 'example' },
    makeAgent: () => ({ prompt: async () => {}, abort() {}, state: { messages: [{ role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: '{"reply":"甲项目正常","proposal":{"action":"none","detail":""}}' }], usage: { input: 10, output: 5, cacheRead: 2, cacheWrite: 0, cost: { total: 0.001 } } }] } }) });
  assert.equal(result.ok, true);
  assert.equal(result.structured.reply, '甲项目正常');
  assert.equal(result.stats.inputTokens, 10);
  assert.equal(result.stats.costUsd, 0.001);
}));

test('Pi 聊天超时明确阻止 SDK 重跑', () => fixture(async ({ root, a }) => {
  let aborted = false;
  const result = await runPiChat({ runtimeRoot: root, projectDir: a, definition, prompt: '请回答', outputSchema: chatSchema, timeoutMs: 5,
    env: { MODEL_BASE_URL: 'https://example.test', MODEL_API_KEY: 'placeholder', MODEL_NAME: 'example' },
    makeAgent: () => ({ prompt: () => new Promise(() => {}), abort() { aborted = true; }, state: { messages: [] } }) });
  assert.equal(result.ok, false);
  assert.equal(result.timedOut, true);
  assert.equal(aborted, true);
}));
