import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createPackageEngine } from '../src/packages/engine.mjs';
import { createProjectState } from '../src/packages/project-state.mjs';
import { groupIntake } from '../src/packages/group-inbox.mjs';
import { installPackage } from '../src/packages/store.mjs';
import { createMessageReceiver } from '../src/projects/events.mjs';
import { createRecorder } from '../src/workbench/recorder.mjs';

async function fixture(t) {
  const root = await mkdtemp(path.join(tmpdir(), 'group-recovery-'));
  const store = createProjectState(root), recorder = createRecorder(root);
  t.after(async () => { store.close(); await rm(root, { force: true, recursive: true }); });
  const pack = await installPackage('examples/team-package', root);
  const calls = [], cards = [], updates = [], texts = [];
  const projects = {
    directory: { find: async identity => ({ id: identity.unionId, active: identity.unionId === 'member' }) },
    authorize: async ({ action }) => ({ ok: action === 'discuss', authority: 'member' }),
    prepare: async ({ projectId }) => ({ id: projectId, chatId: 'oc_' + projectId, name: '简报' }),
    syncContext: async () => {}, notice: async () => '',
  };
  const feishu = {
    async sendCard(chatId, card, role, opts) {
      cards.push({ chatId, card, role, uuid: opts?.uuid });
      return 'card-' + cards.length;
    },
    async sendText(chatId, text) { texts.push(text); },
    async patchCard(id, card, role, chatId) { updates.push({ id, card, role, chatId }); },
  };
  const agent = async a => {
    calls.push(a);
    if (a.mode === 'route') return { ok: true, structured: { role: 'reviewer', kind: 'reply', reason: '校对' } };
    if (a.mode === 'chat') return { ok: true, text: '已核实原始数据' };
    for (const file of a.definition.skills) a.onProgress({ tool: 'Skill', file, status: 'succeeded' });
    await writeFile(path.join(a.projectDir, 'drafts/brief.md'), '# 项目简报\n内容已完成。');
    return { ok: true, text: '起草完成', stats: {} };
  };
  const make = () => createPackageEngine({
    root, projects, feishu, recorder, agent,
    bindings: () => ({ roles: { writer: 'bot1', reviewer: 'bot2' } }),
  });
  const engine = make();
  const created = await engine.create({ package: pack, text: '制作简报', options: { channel: 'feishu' } });
  const p = await engine.waitForIdle(created.id);
  assert.equal(p.stage, 'scope', p.error);
  calls.length = cards.length = updates.length = texts.length = 0;
  const event = (messageId, text = '项目进展') => ({
    messageId, text, actor: '成员', chatId: p.chatId, chatType: 'group',
    source: 'feishu', senderType: 'user', identity: { unionId: 'member' },
  });
  return { p, engine, make, event, store, recorder, calls, cards, updates, texts, feishu, projects };
}

test('接续已分派和待分派消息，复用原卡、保留提取正文，并发新消息排在最后', async t => {
  const { p, make, event, store, calls, updates, cards } = await fixture(t);
  const first = groupIntake({ ...event('a', '首条：提取正文 765'), attachments: [{ status: 'read' }] });
  first.decision = { kind: 'reply', role: 'writer', reason: '原分派' };
  first.remoteReplyId = 'original-card';
  store.enqueueGroup(p.id, 'a:coordinator', first);
  store.enqueueGroup(p.id, 'b:coordinator', groupIntake(event('b', '第二条')));
  const restarted = make();
  await Promise.all([restarted.resumeGroupMessages(), restarted.resumeGroupMessages(),
    restarted.groupMessage(event('c', '第三条'))]);
  await restarted.waitForIdle(p.id);
  assert.deepEqual(calls.map(c => c.mode), ['chat', 'route', 'chat', 'route', 'chat']);
  assert.match(calls[0].prompt, /首条：提取正文 765/);
  assert.match(calls[2].prompt, /第二条/);
  assert.match(calls[4].prompt, /第三条/);
  assert.equal(cards.length, 2);
  assert.deepEqual(updates.map(x => x.id), ['original-card', 'card-1', 'card-2']);
  assert.equal(updates[0].chatId, p.chatId);
  assert.equal(updates[0].role, 'bot1');
  assert.deepEqual(store.pendingGroups(), []);
  assert.equal((await make().groupMessage(event('a'))).duplicate, true);
});

test('最终更新失败只重发已保存的卡片，重启无需重复路由、生成或发占位卡', async t => {
  const { p, engine, make, event, store, calls, cards, updates, feishu } = await fixture(t);
  const patch = feishu.patchCard;
  let attempts = 0;
  feishu.sendText = async () => { throw Error('回执暂不可用'); };
  feishu.patchCard = async () => { attempts++; throw Error('更新暂不可用'); };
  await engine.groupMessage(event('patch'));
  await engine.waitForIdle(p.id);
  assert.equal(attempts, 3);
  assert.ok(cards[0].uuid);
  const pending = store.nextGroup(p.id).item;
  assert.equal(pending.remoteReplyId, 'card-1');
  assert.match(JSON.stringify(pending.delivery.card), /已核实原始数据/);
  feishu.patchCard = patch;
  const restarted = make();
  await restarted.resumeGroupMessages();
  await restarted.waitForIdle(p.id);
  assert.deepEqual(calls.map(c => c.mode), ['route', 'chat']);
  assert.deepEqual(updates.map(x => x.id), ['card-1']);
  assert.deepEqual(updates[0].card, pending.delivery.card);
  assert.equal(cards.length, 1);
  assert.deepEqual(store.pendingGroups(), []);
});

test('重启按当前身份重新授权，不重放操作，不把旧讨论当成当前关口的打回意见', async t => {
  const { p, make, event, store, calls, texts } = await fixture(t);
  store.put({ ...p, waitingFeedback: true });
  for (const [id, text] of [['1', '停止'], ['2', '原先讨论'], ['3', '过期身份'], ['4', '越群']]) {
    const source = event(id, text);
    if (id === '3') source.identity.unionId = 'removed';
    if (id === '4') source.chatId = 'another';
    store.enqueueGroup(p.id, id + ':writer', groupIntake(source, 'writer'));
  }
  const engine = make();
  await engine.resumeGroupMessages();
  const project = await engine.waitForIdle(p.id);
  assert.equal(project.waitingFeedback, true);
  assert.equal(project.stage, 'scope');
  assert.deepEqual(calls.map(c => c.mode), ['route', 'chat']);
  assert.equal(texts.length, 1);
  assert.match(texts[0], /重新发送/);
  assert.match(calls[1].prompt, /原先讨论/);
  assert.deepEqual(store.pendingGroups(), []);
});

test('旧版收据从同群真人记录恢复，已办消息仍去重', async t => {
  const { p, make, event, store, calls, recorder } = await fixture(t);
  await recorder.add(p.chatId, { ...event('old', '旧消息内容'), kind: 'user' });
  store.put({ ...p, groupMessages: { 'old:coordinator': { status: 'queued' }, 'seen:coordinator': { status: 'done' } } });
  const engine = make();
  await engine.resumeGroupMessages();
  await engine.waitForIdle(p.id);
  assert.match(calls[1].prompt, /旧消息内容/);
  assert.equal((await engine.groupMessage(event('seen'))).duplicate, true);
});

test('入站分派失败后允许同一事件重投，明确点名与未点名都只留一条讨论', async () => {
  for (const mention of [true, false]) {
    let calls = 0, records = 0;
    const dispatch = async () => { if (!calls++) throw Error('未入队'); };
    const receive = createMessageReceiver({
      ids: new Map([['product', 'bot']]), onMessage: dispatch, onUnaddressed: dispatch,
      recorder: { async add() { records++; } },
    });
    const data = { sender: { sender_type: 'user' }, message: {
      chat_id: 'oc', chat_type: 'group', message_id: 'om', content: '{"text":"请核对"}',
      mentions: mention ? [{ id: 'bot' }] : [],
    } };
    await assert.rejects(receive(data, 'product'), /未入队/);
    await receive(data, 'product');
    await receive(data, 'product');
    assert.equal(calls, 2);
    assert.equal(records, 1);
  }
});
