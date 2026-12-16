import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createPackageEngine } from '../src/packages/engine.mjs';
import { createProjectState } from '../src/packages/project-state.mjs';
import { createPackageLobby } from '../src/packages/lobby.mjs';
import { createGroupInbox, groupIntake } from '../src/packages/group-inbox.mjs';
import { installPackage } from '../src/packages/store.mjs';
import { createFeishu } from '../src/feishu.mjs';
import { createMessageReceiver } from '../src/projects/events.mjs';
import { createRecorder } from '../src/workbench/recorder.mjs';

async function fixture(t, options = {}) {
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
    if (a.mode === 'route') return { ok: true, structured: { role: options.role || 'reviewer', kind: 'reply', reason: '校对' } };
    if (a.mode === 'chat' && options.respond) return options.respond(a);
    if (a.mode === 'chat') return { ok: true, text: '已核实原始数据', structured: options.chat };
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
  return { root, p, engine, make, event, store, recorder, calls, cards, updates, texts, feishu, projects };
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
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() });
  const patch = feishu.patchCard;
  let attempts = 0;
  feishu.sendText = async () => { throw Error('回执暂不可用'); };
  feishu.patchCard = async () => { attempts++; throw Error('更新暂不可用'); };
  await engine.groupMessage(event('patch'));
  await engine.waitForIdle(p.id);
  assert.equal(attempts, 1);
  assert.ok(cards[0].uuid);
  const pending = store.nextGroup(p.id).item;
  assert.equal(pending.remoteReplyId, 'card-1');
  assert.match(JSON.stringify(pending.delivery.card), /已核实原始数据/);
  feishu.patchCard = patch;
  // Simulate a new process after the backoff, without keeping the first process timer.
  const due = pending.retryAt;
  t.mock.timers.reset();
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: due + 1 });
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
  for (let i = 0; i < 305; i++) await recorder.add(p.chatId, { kind: 'text', text: '另一条消息' });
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

test('同群旧卡退避期间新消息可继续回复，达到上限后停止自动补发', async t => {
  const { p, engine, event, store, calls, updates, feishu } = await fixture(t);
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() });
  const patch = feishu.patchCard;
  let attempts = 0;
  feishu.patchCard = async (id, ...args) => {
    if (id !== 'card-1') return patch(id, ...args);
    attempts++;
    throw Error('旧卡不可用');
  };
  await engine.groupMessage(event('blocked'));
  await engine.waitForIdle(p.id);
  await engine.groupMessage(event('later'));
  await engine.waitForIdle(p.id);
  assert.equal(attempts, 1);
  assert.equal(updates[0].id, 'card-2');
  for (const delay of [2000, 30000]) {
    t.mock.timers.tick(delay);
    await engine.waitForIdle(p.id);
  }
  assert.equal(attempts, 3);
  assert.deepEqual(store.pendingGroups(), []);
  assert.equal(calls.filter(c => c.mode === 'chat').length, 2);
  assert.ok(store.events(p.id).some(e => e.type === 'message.failed' && e.ref === 'blocked'));
  await engine.groupMessage(event('fresh'));
  await engine.waitForIdle(p.id);
  assert.equal(attempts, 3);
});

test('群里提问在先，负责人稍后点打回，原问题仍是讨论', async t => {
  const { p, engine, event, calls, feishu, projects } = await fixture(t);
  const started = Promise.withResolvers(), resume = Promise.withResolvers();
  const patch = feishu.patchCard;
  feishu.patchCard = async (...args) => {
    started.resolve();
    await resume.promise;
    return patch(...args);
  };
  projects.authorize = async () => ({ ok: true });
  await engine.groupMessage(event('first'));
  await started.promise;
  try {
    await engine.groupMessage({ ...event('second', '普通提问'), role: 'writer' });
    await engine.action({ ...event('gate'), value: {
      action: 'package_reject', projectId: p.id, stage: p.stage, cardId: p.cardId,
    } });
  } finally { resume.resolve(); }
  const after = await engine.waitForIdle(p.id);
  assert.equal(after.waitingFeedback, true);
  assert.equal(after.stage, 'scope');
  assert.equal(calls.filter(c => c.mode === 'work').length, 0);
  assert.equal(calls.filter(c => c.mode === 'chat').length, 2);
});

test('长连接注册层把未入队的异常交还 SDK，重投不会重复记录用户发言', async t => {
  let handlers, attempts = 0, records = 0;
  const sdk = {
    Client: class { async request() { return { bot: { open_id: 'bot' } }; } },
    EventDispatcher: class { register(h) { handlers = h; return this; } },
    WSClient: class { async start() {} close() {} },
  };
  const bot = createFeishu({
    sdk, credentials: { writer: {} }, logger: { error() {} },
    recorder: { async add() { records++; } },
    onDiscussion: async () => { if (!attempts++) throw Error('写入异常'); },
  });
  t.after(() => bot.close());
  await bot.start();
  const data = { sender: { sender_type: 'user' }, message: {
    chat_id: 'oc', chat_type: 'group', message_id: 'om', content: '{"text":"请核对"}',
  } };
  const receive = handlers['im.message.receive_v1'];
  await assert.rejects(receive(data), /写入异常/);
  await receive(data);
  assert.equal(records, 1);
  assert.equal(attempts, 2);
});

test('同群持续有消息时，到期补发排在下一条新消息之前', async t => {
  const { p, store } = await fixture(t);
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() });
  const sequence = [];
  const inbox = createGroupInbox(store, async (_, { item }) => {
    sequence.push(item.uuid);
    if (sequence.length === 1) throw Error('第一次发送失败');
    if (item.uuid === 'b') t.mock.timers.tick(2100);
  }, assert.fail);
  for (const uuid of ['a', 'b', 'c']) inbox.add(p.id, uuid, { uuid });
  await inbox.running.get(p.id);
  assert.deepEqual(sequence, ['a', 'b', 'a', 'c']);
  assert.deepEqual(store.pendingGroups(), []);
});

async function completedGroup(t) {
  const f = await fixture(t, {
    role: 'writer',
    chat: { reply: '按这次的读者范围准备新选题。', proposal: { action: 'start', detail: '给店主写一篇简报' } },
  });
  const { p, store, root, make, projects, feishu } = f;
  store.put({ ...p, stage: 'done' });
  await writeFile(path.join(root, 'data/team-bindings.json'), JSON.stringify({
    'brief-demo': { roles: { writer: 'bot1', reviewer: 'bot2' } },
  }));
  const engine = make();
  const lobby = createPackageLobby({ root, engine, projects, feishu });
  engine.newProject = lobby.message;
  engine.isCurrentProposal = lobby.isCurrent;
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() });
  return { ...f, engine, lobby };
}

test('已完成项目的开工卡失败只补发原卡，不重写普通回复，不自动创建', async t => {
  const { engine, p, feishu, event, store, calls, cards, updates, lobby } = await completedGroup(t);
  const send = feishu.sendCard;
  let failed;
  feishu.sendCard = async (...args) => {
    if (cards.length === 1 && !failed) { failed = args; throw Error('开工卡中断'); }
    return send(...args);
  };
  await engine.groupMessage(event('follow', '这次读者就选店主吧'));
  await engine.waitForIdle(p.id);
  const pending = store.nextGroup(p.id)?.item;
  assert.ok(pending?.delivery.proposalId);
  assert.equal(pending.remoteReplyId, null);
  t.mock.timers.tick(2000);
  await engine.waitForIdle(p.id);
  assert.deepEqual(calls.map(c => c.mode), ['route', 'chat']);
  assert.deepEqual(updates.map(x => x.id), ['card-1']);
  assert.equal(cards.length, 2);
  assert.deepEqual(cards[1].card, failed[1]);
  assert.equal(cards[1].uuid, failed[3].uuid);
  assert.ok(await lobby.isCurrent(p.chatId, cards[1].uuid));
  assert.deepEqual(store.pendingGroups(), []);
});

test('直接提出新项目后又换题，不补发过期的开工卡', async t => {
  const { engine, p, feishu, event, store, cards, calls } = await completedGroup(t);
  const send = feishu.sendCard;
  feishu.sendCard = async () => { throw Error('旧选题卡未送达'); };
  await engine.groupMessage(event('old', '写一篇关于旧选题的简报'));
  await engine.waitForIdle(p.id);
  assert.ok(store.nextGroup(p.id)?.item.delivery.proposalId);
  feishu.sendCard = send;
  await engine.groupMessage(event('new', '写一篇关于新选题的简报'));
  await engine.waitForIdle(p.id);
  t.mock.timers.tick(2000);
  await engine.waitForIdle(p.id);
  assert.equal(cards.length, 1);
  assert.match(JSON.stringify(cards), /新选题/);
  assert.equal(calls.filter(c => c.mode === 'chat').length, 0);
  assert.deepEqual(store.pendingGroups(), []);
});

test('普通回复补发后若开工卡尚未生成，明确提示重发，不重复执行意图', async t => {
  const { engine, p, feishu, event, store, cards, texts, updates } = await completedGroup(t);
  const patch = feishu.patchCard;
  feishu.patchCard = async () => { throw Error('普通回复未更新'); };
  await engine.groupMessage(event('patch-first', '这次读者就选店主吧'));
  await engine.waitForIdle(p.id);
  feishu.patchCard = patch;
  t.mock.timers.tick(2000);
  await engine.waitForIdle(p.id);
  assert.equal(cards.length, 1);
  assert.equal(updates.length, 1);
  assert.match(texts.at(-1), /开工卡还未发出/);
  assert.deepEqual(store.pendingGroups(), []);
});

test('查验发起人期间发生换题，已点开的旧开工卡也失效', async t => {
  const { engine, p, projects, event, lobby, cards } = await completedGroup(t);
  const old = { ...event('old', '写一篇旧选题'), role: 'bot1' };
  const lookup = Promise.withResolvers(), proceed = Promise.withResolvers();
  let created = 0;
  engine.create = async () => { created++; return { name: '旧选题' }; };
  await lobby.message(old);
  const value = cards.at(-1).card.elements.at(-1).actions[0].value;
  projects.directory.find = async () => {
    lookup.resolve();
    await proceed.promise;
    return { id: 'member', active: true };
  };
  const click = lobby.action({ ...old, value });
  await lookup.promise;
  await lobby.message({ ...old, text: '写一篇新选题' });
  assert.equal(await lobby.isCurrent(p.chatId, value.cardId), false);
  proceed.resolve();
  await assert.rejects(click, /过期/);
  assert.equal(created, 0);
});

for (const laterFailure of [false, true]) {
  test('补发成功只清理对应的失败记录' + (laterFailure ? '，保留期间发生的新失败' : '，再次重试不重复生成'), async t => {
    let count = 0;
    const { p, engine, event, feishu, store } = await fixture(t, {
      role: 'writer',
      respond: () => ++count === 2 ? { ok: true, text: '已核实' } : { ok: false, error: '暂不可用' },
    });
    t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() });
    const send = async (id, text) => {
      await engine.groupMessage({ ...event(id, text), role: 'bot1' });
      await engine.waitForIdle(p.id);
    };
    await send('ask', '原先的问题');
    assert.equal((await engine.get(p.id)).lastChatFailure.text, '原先的问题');
    const patch = feishu.patchCard;
    feishu.patchCard = async () => { throw Error('首次更新失败'); };
    await send('retry', '重试');
    feishu.patchCard = patch;
    assert.ok(store.nextGroup(p.id).item.delivery);
    if (laterFailure) await send('later', '另一个问题');
    t.mock.timers.tick(2000);
    await engine.waitForIdle(p.id);
    assert.deepEqual(store.pendingGroups(), []);
    if (laterFailure) {
      assert.equal((await engine.get(p.id)).lastChatFailure.text, '另一个问题');
    } else {
      assert.equal((await engine.get(p.id)).lastChatFailure, undefined);
      await send('again', '重试');
      assert.equal(count, 2);
    }
  });
}
