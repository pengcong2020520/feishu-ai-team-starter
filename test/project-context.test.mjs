import test from 'node:test';
import assert from 'node:assert/strict';
import { eventContext, recentDiscussion, taskBrief } from '../src/packages/context.mjs';

test('每轮只带有限的近期对话，旧消息仍可由事件引用找回', () => {
  const rows = Array.from({ length: 12 }, (_, i) => ({ kind: 'user', messageId: `m${i}`,
    actor: '成员', text: `第${i}条：${'长内容'.repeat(300)}` }));
  const recent = recentDiscussion(rows, { limit: 6, maxChars: 80 });
  assert.doesNotMatch(recent, /第0条/);
  assert.match(recent, /第11条/);
  assert.ok(recent.length < 600);
  const events = [{ seq: 1, type: 'message.received', ref: 'old', actor: '负责人',
    data: { preview: '蓝色海豚是本项目代号' } }];
  const context = eventContext({ approvals: [], confirmedInputs: [] }, events,
    { question: '蓝色海豚的代号是什么', recentIds: ['m11'] });
  assert.match(context, /蓝色海豚是本项目代号/);
  assert.match(context, /消息 old/);
});

test('正式任务简报保留当前决定与原文入口，长度不随全部讨论线性增长', () => {
  const rows = Array.from({ length: 80 }, (_, i) => ({ kind: 'user', text: `第 ${i} 次讨论 ${'详细内容'.repeat(50)}` }));
  const project = { id: 'p1', name: '海豚项目', stage: 'writing', demand: '写一篇文章',
    feedback: '标题改短', approvals: [{ id: 'a1', stage: 'scope', action: 'confirm', actor: '负责人', source: 'feishu' }] };
  const brief = taskBrief(project, { name: '起草', role: 'writer', prompt: '写文章' }, [], rows);
  assert.match(brief, /标题改短/);
  assert.match(brief, /负责人/);
  assert.match(brief, /context\/discussion.md/);
  assert.doesNotMatch(brief, /第 0 次讨论/);
  assert.ok(brief.length < 5000);
});

test('确认记录保留来源，按角色选择补充，旧记录可按文件回查', () => {
  const project = {
    approvals: [{ id: 'a1', stage: 'confirm-plan', action: 'confirm',
      actor: '系统', source: 'auto-review' }],
    confirmedInputs: Array.from({ length: 5 }, (_, i) => ({ id: `i${i}`,
      role: i === 0 ? 'designer' : 'writer', text: `写作约定 ${i}`, confirmedBy: '负责人' })),
  };
  const context = eventContext(project, [], { role: 'writer' });
  assert.match(context, /auto-review/);
  assert.doesNotMatch(context, /写作约定 0/);
  assert.match(context, /写作约定 4/);
  assert.match(context, /context\/confirmed-inputs.json/);
});

test('群消息超过事件窗口后，任务进度仍从项目状态进入简报', () => {
  const project = { history: [{ node: 'research', outputs: ['report'] }], approvals: [] };
  const events = Array.from({ length: 200 }, (_, i) => ({ seq: i + 1,
    type: 'message.received', ref: `m${i}`, data: { preview: '普通讨论' } }));
  assert.match(eventContext(project, events), /research→report/);
});
