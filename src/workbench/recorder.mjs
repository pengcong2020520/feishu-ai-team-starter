import { appendFile, mkdir, open, readFile } from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';

const plain = value => String(value ?? '').replace(/<[^>]+>/g, '').replace(/\*\*/g, '').trim();
const parseRows = text => text.trim().split('\n').filter(Boolean).map(line => JSON.parse(line));

async function tailRows(file, limit) {
  const handle = await open(file, 'r');
  try {
    let position = (await handle.stat()).size, newlines = 0;
    const chunks = [];
    while (position > 0 && newlines <= limit) {
      const size = Math.min(64 * 1024, position), chunk = Buffer.alloc(size);
      position -= size;
      let filled = 0;
      while (filled < size) {
        const { bytesRead } = await handle.read(chunk, filled, size - filled, position + filled);
        if (!bytesRead) break;
        filled += bytesRead;
      }
      chunks.unshift(chunk.subarray(0, filled));
      for (const byte of chunk.subarray(0, filled)) if (byte === 10) newlines++;
    }
    let text = Buffer.concat(chunks).toString('utf8');
    if (position > 0) text = text.slice(text.indexOf('\n') + 1);
    return parseRows(text).slice(-limit);
  } finally { await handle.close(); }
}

async function rowsAfter(file, after) {
  const handle = await open(file, 'r');
  try {
    const size = (await handle.stat()).size;
    const start = Number.isSafeInteger(after) && after >= 0 && after <= size ? after : 0;
    const chunks = [];
    for (let position = start; position < size;) {
      const chunk = Buffer.alloc(Math.min(64 * 1024, size - position));
      const { bytesRead } = await handle.read(chunk, 0, chunk.length, position);
      if (!bytesRead) break;
      chunks.push(chunk.subarray(0, bytesRead));
      position += bytesRead;
    }
    return { rows: parseRows(Buffer.concat(chunks).toString('utf8')), offset: size, reset: start !== after };
  } finally { await handle.close(); }
}
export function cardView(card) {
  const view = { title: card.header?.title?.content ?? '卡片', color: card.header?.template ?? 'blue', text: [], links: [], buttons: [], questions: [] };
  const visit = elements => {
    for (const item of elements ?? []) {
      if (item.tag === 'div' || item.tag === 'markdown') view.text.push(plain(item.text?.content ?? item.content));
      if (item.tag === 'button') (item.url ? view.links : view.buttons).push({ label: item.text?.content ?? '', ...(item.url ? { url: item.url } : { value: item.value ?? item.behaviors?.find(b => b.type === 'callback')?.value }) });
      if (item.tag === 'select_static') view.questions.push({ id: item.name, options: item.options?.map(o => o.text?.content) ?? [], recommended: (item.initial_index ?? 1) - 1 });
      if (item.tag === 'input') view.extra = item.name;
      visit(item.actions); visit(item.elements); visit(item.columns);
    }
  };
  visit(card.elements); visit(card.body?.elements);
  const action = view.buttons.find(button => button.value?.projectId)?.value;
  const linked = view.links.find(link => /\/p\/[^/]+\/(site|wireframe|walkthrough)/.test(link.url));
  const linkedId = linked?.url.match(/\/p\/([^/]+)\//)?.[1];
  const projectId = action?.projectId ?? linkedId;
  const kind = action?.stage === 'confirm_prd' ? 'outline' : action?.stage === 'confirm_design' ? 'design' : action?.stage === 'accept' ? 'walkthrough' : linked?.url?.endsWith('/site') ? 'site' : null;
  if (projectId && kind) view.imageUrl = `/p/${encodeURIComponent(projectId)}/shot/${kind}`;
  return view;
}
export function createRecorder(root = process.cwd(), { changeFeed } = {}) {
  const directory = path.join(root, 'data/messages');
  const file = chatId => path.join(directory, `${createHash('sha256').update(chatId).digest('hex')}.jsonl`);
  const listeners = new Set();
  const writes = new Map();
  return {
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    add(chatId, event) {
      const task = (writes.get(chatId) || Promise.resolve()).catch(() => {}).then(async () => {
        await mkdir(directory, { recursive: true });
        const record = { at: new Date().toISOString(), chatId, ...event };
        await appendFile(file(chatId), JSON.stringify(record) + '\n');
        try { changeFeed?.publish('message', record.projectId || chatId); } catch (error) { console.error(`消息变更通知失败：${error.message}`); }
        for (const fn of listeners) fn(record);
      });
      writes.set(chatId, task);
      void task.finally(() => { if (writes.get(chatId) === task) writes.delete(chatId); }).catch(() => {});
      return task;
    },
    async list(chatId, { role, limit = 300 } = {}) {
      try {
        await writes.get(chatId);
        const rows = !role && Number.isSafeInteger(limit) && limit > 0 && limit <= 500
          ? await tailRows(file(chatId), limit)
          : parseRows(await readFile(file(chatId), 'utf8'));
        return rows.filter(row => !role || row.role === role).slice(-limit);
      } catch (e) { if (e.code === 'ENOENT') return []; throw e; }
    },
    async scan(chatId, after = 0) {
      try {
        await writes.get(chatId);
        return await rowsAfter(file(chatId), after);
      } catch (error) {
        if (error.code === 'ENOENT') return { rows: [], offset: 0, reset: after !== 0 };
        throw error;
      }
    },
  };
}
