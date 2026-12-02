import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRecorder } from '../src/workbench/recorder.mjs';
import { createDiscussionSync } from '../src/projects/discussion.mjs';

test('近期读取跨大行保持完整；增量讨论在重启和改名后不丢失或重复', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'project-discussion-'));
  try {
    const recorder = createRecorder(root);
    const chatId = 'oc_project', project = { id: 'p1', chatId };
    for (let i = 0; i < 80; i++)
      await recorder.add(chatId, { kind: 'user', messageId: `m${i}`, text: `发言 ${i}` });
    await recorder.add(chatId, { kind: 'user', messageId: 'large', text: '汉字'.repeat(40000) });
    const tail = await recorder.list(chatId, { limit: 2 });
    assert.deepEqual(tail.map(row => row.messageId), ['m79', 'large']);
    assert.equal(tail[1].text.length, 80000);
    const first = await recorder.scan(chatId);
    assert.equal(first.rows.length, 81);
    const options = name => ({ header: `# ${name}`, visible: row => row.text });
    let sync = createDiscussionSync({ root, recorder });
    await sync(project, options('原名'));
    await recorder.add(chatId, { kind: 'user', messageId: 'new', text: '新增讨论' });
    assert.deepEqual((await recorder.scan(chatId, first.offset)).rows.map(row => row.messageId), ['new']);
    await Promise.all([sync(project, options('原名')), sync(project, options('原名'))]);
    await recorder.add(chatId, { kind: 'user', messageId: 'later', text: '再补一条' });
    await sync(project, options('原名'));
    const incremental = await readFile(path.join(root, 'workspace/p1/context/discussion.md'), 'utf8');
    assert.equal(incremental.split('recorder-offset:').length - 1, 1);
    assert.equal(incremental.split('新增讨论').length - 1, 1);
    assert.equal(incremental.split('再补一条').length - 1, 1);
    sync = createDiscussionSync({ root, recorder });
    await sync(project, options('原名'));
    await sync(project, options('新名'));
    const content = await readFile(path.join(root, 'workspace/p1/context/discussion.md'), 'utf8');
    assert.match(content, /^# 新名/);
    assert.equal(content.split('新增讨论').length - 1, 1);
    assert.equal(content.split('recorder-offset:').length - 1, 1);
    assert.equal(content.split('发言 0\n').length - 1, 1);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('增量讨论拒绝把工作区文件换成软链接', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'project-discussion-link-'));
  try {
    const recorder = createRecorder(root), project = { id: 'p1', chatId: 'oc_project' };
    const sync = createDiscussionSync({ root, recorder });
    const options = { header: '# 测试', visible: row => row.text };
    await recorder.add(project.chatId, { kind: 'user', text: '原消息' });
    await sync(project, options);
    const file = path.join(root, 'workspace/p1/context/discussion.md');
    const outside = path.join(root, 'outside.txt');
    await writeFile(outside, '外部内容');
    await rm(file);
    await symlink(outside, file);
    await recorder.add(project.chatId, { kind: 'user', text: '新消息' });
    await assert.rejects(sync(project, options), /普通文件/);
    assert.equal(await readFile(outside, 'utf8'), '外部内容');
  } finally { await rm(root, { recursive: true, force: true }); }
});
