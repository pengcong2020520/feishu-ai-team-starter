import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import ExcelJS from 'exceljs';
import { boundedResource, extractAttachment, resolveInboundAttachments } from '../src/attachments/inbound.mjs';
import { createMessageReceiver } from '../src/projects/events.mjs';
import { createFeishu } from '../src/feishu.mjs';
import { describeInboundImage } from '../src/attachments/vision.mjs';
import { createProjectBudget } from '../src/agents/budget.mjs';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

test('bounded download rejects oversized data before parsing', async () => {
  await assert.rejects(boundedResource(Readable.from([Buffer.alloc(4), Buffer.alloc(4)]), 6), /超过 8 MB/);
});

test('XLSX cell content enters the message context with a read receipt', async () => {
  const workbook = new ExcelJS.Workbook();
  workbook.addWorksheet('收入').addRow(['月份', '收入']);
  workbook.worksheets[0].addRow(['十一月', 42]);
  const bytes = Buffer.from(await workbook.xlsx.writeBuffer());
  const parsed = await extractAttachment(bytes, { type: 'file', name: 'report.xlsx' });
  assert.match(parsed.text, /十一月 \| 42/);
  const result = await resolveInboundAttachments({ items: [{ type: 'file', key: 'file_1', name: 'report.xlsx' }], messageId: 'om_1', role: 'chief', download: async () => bytes });
  assert.equal(result.summaries[0].status, 'read');
  assert.match(result.context, /十一月/);
});

test('image is only marked read after vision returns actual description', async () => {
  const bytes = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(8)]);
  const args = { items: [{ type: 'image', key: 'img_1' }], messageId: 'om_2', role: 'chief', download: async () => bytes };
  const unread = await resolveInboundAttachments(args);
  assert.equal(unread.summaries[0].status, 'unread');
  const read = await resolveInboundAttachments({ ...args, describeImage: async () => '图片写着季度营收增长 12%' });
  assert.equal(read.summaries[0].status, 'read');
  assert.match(read.context, /12%/);
});

test('multiple bots receive one resolved attachment and one recorded message', async () => {
  const ids = new Map([['chief', 'ou_1'], ['editor', 'ou_2']]);
  const seen = [], messages = [];
  let downloads = 0;
  const receive = createMessageReceiver({ ids, roleOrder: ['chief', 'editor'],
    recorder: { add: async (_chat, entry) => seen.push(entry) },
    onMessage: async event => messages.push(event),
    resolveAttachments: async () => { downloads++; return { summaries: [{ type: 'file', status: 'read', method: 'text' }], context: '附件 1 已读取：\n关键事实' }; },
  });
  const data = { sender: { sender_type: 'user', sender_id: { union_id: 'on_1' } }, message: { message_id: 'om_3', chat_id: 'oc_1', chat_type: 'group', message_type: 'file', content: JSON.stringify({ file_key: 'file_1', file_name: 'note.txt' }), mentions: [{ id: { open_id: 'ou_1' } }] } };
  await receive(data, 'chief');
  await receive(data, 'editor');
  assert.equal(downloads, 1);
  assert.equal(seen.length, 1);
  assert.match(seen[0].text, /关键事实/);
  assert.equal(messages.length, 1);
});

test('Feishu event downloads the real message resource before forwarding', async () => {
  let handlers, request;
  const sdk = {
    Client: class { constructor() { this.im = { v1: { messageResource: { get: async input => { request = input; return { getReadableStream: () => Readable.from([Buffer.from('read me')]) }; } } } }; } async request() { return { bot: { open_id: 'ou_1' } }; } },
    EventDispatcher: class { register(value) { handlers = value; return this; } },
    WSClient: class { async start() {} close() {} },
  };
  const entries = [], forwarded = [];
  const feishu = createFeishu({ credentials: { chief: { appId: 'app', appSecret: 'secret' } }, sdk, recorder: { add: async (_, entry) => entries.push(entry) }, onMessage: async event => forwarded.push(event), logger: { error() {} } });
  await feishu.start();
  await handlers['im.message.receive_v1']({ sender: { sender_type: 'user', sender_id: { union_id: 'user' } }, message: { message_id: 'om_real', chat_id: 'oc_real', chat_type: 'p2p', message_type: 'file', content: JSON.stringify({ file_key: 'file_real', file_name: 'note.txt' }) } });
  assert.deepEqual(request, { path: { message_id: 'om_real', file_key: 'file_real' }, params: { type: 'file' } });
  assert.match(forwarded[0].text, /read me/);
  assert.match(entries[0].text, /read me/);
  feishu.close();
});

test('vision receives image bytes and uses the fast lane', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'team-vision-'));
  let submitted;
  try {
    const result = await describeInboundImage({ root, bytes: Buffer.from('image'), mimeType: 'image/png', env: { MODEL_VISION_NAME: 'vision', MODEL_BASE_URL: 'https://example.com', MODEL_API_KEY: 'fake' },
      makeAgent: () => ({ prompt: async (_text, images) => { submitted = images; }, state: { messages: [{ role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: '这是一张表格截图' }] }] } }),
    });
    assert.equal(result, '这是一张表格截图');
    assert.equal(submitted[0].mimeType, 'image/png');
    assert.equal(submitted[0].data, Buffer.from('image').toString('base64'));
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('vision usage is charged to its project even when the model fails', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'team-vision-budget-'));
  const env = { MODEL_VISION_NAME: 'vision', MODEL_BASE_URL: 'https://example.com', MODEL_API_KEY: 'fake', AGENT_PROJECT_BUDGET_USD: '1', MODEL_INPUT_USD_PER_MTOK: '1', MODEL_OUTPUT_USD_PER_MTOK: '2' };
  const projectDir = path.join(root, 'workspace', 'one');
  try {
    await assert.rejects(() => describeInboundImage({ root, projectDir, bytes: Buffer.from('image'), mimeType: 'image/png', env,
      makeAgent: () => ({ prompt: async () => {}, abort() {}, state: { messages: [{ role: 'assistant', stopReason: 'error', errorMessage: '识图失败', usage: { input: 1000, output: 10 } }] } }),
    }), /识图失败/);
    const ledger = createProjectBudget(root, env);
    assert.ok(ledger.remaining(projectDir) < 1);
    ledger.close();
  } finally { await rm(root, { recursive: true, force: true }); }
});
