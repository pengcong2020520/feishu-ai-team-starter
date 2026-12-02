import test from 'node:test';
import assert from 'node:assert/strict';
import { eventContext, recentDiscussion } from '../src/packages/context.mjs';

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
