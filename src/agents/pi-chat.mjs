import { readCoverage } from '../review-receipt.mjs';
import { Agent } from '@earendil-works/pi-agent-core';
import { randomUUID } from 'node:crypto';
import { readFile, readdir, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { piRouteModel } from './pi-route.mjs';
import { projectKnowledge } from '../knowledge/wiki.mjs';
import { retrieve } from '../knowledge/tools.mjs';
import { conversationStyle } from '../presentation.mjs';
import { budgetRates } from './budget.mjs';
import { piTurnGuard } from './pi-guard.mjs';

const inside = (parent, child) => {
  const relative = path.relative(parent, child);
  return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
};
const asText = value => ({ content: [{ type: 'text', text: JSON.stringify(value) }] });

export function parsePiChat(text) {
  if (typeof text !== 'string' || text.length > 12000) throw Error('聊天回复长度异常');
  const raw = text.trim().replace(/^```(?:json)?\s*|\s*```$/g, '');
  let data;
  try { data = JSON.parse(raw); }
  catch (originalError) {
    // Some models append an explanation after a complete JSON object. Read only
    // the first complete object; the schema check below still rejects extra fields.
    const start = raw.indexOf('{');
    if (start < 0) throw originalError;
    let depth = 0, quoted = false, escaped = false, end = -1;
    for (let i = start; i < raw.length; i++) {
      const char = raw[i];
      if (quoted) {
        if (escaped) escaped = false;
        else if (char === '\\') escaped = true;
        else if (char === '"') quoted = false;
      } else if (char === '"') quoted = true;
      else if (char === '{') depth++;
      else if (char === '}' && --depth === 0) { end = i + 1; break; }
    }
    if (end < 0) throw originalError;
    data = JSON.parse(raw.slice(start, end));
  }
  if (!data || Array.isArray(data) || Object.keys(data).sort().join(',') !== 'proposal,reply') throw Error('聊天回复字段不符');
  if (typeof data.reply !== 'string' || !data.reply.trim() || data.reply.length > 6000) throw Error('聊天正文无效');
  const proposal = data.proposal;
  if (!proposal || Array.isArray(proposal) || Object.keys(proposal).sort().join(',') !== 'action,detail' ||
    !['none', 'start', 'revise', 'answer', 'retry', 'end'].includes(proposal.action) ||
    typeof proposal.detail !== 'string' || proposal.detail.length > 4000) throw Error('聊天提议无效');
  return data;
}

export async function piChatTools({ root, projectDir, definition, maxCalls = 12, onRead, requireFullRead = false }) {
  const base = await realpath(projectDir);
  const store = await projectKnowledge(root, projectDir);
  const covered = requireFullRead && readCoverage();
  let calls = 0;
  const checked = async relative => {
    if (typeof relative !== 'string' || !relative || path.isAbsolute(relative) || relative.split(/[\\/]/).includes('..')) throw Error('项目路径无效');
    const target = await realpath(path.join(base, relative));
    if (!inside(base, target) || !definition.read.some(dir => inside(path.resolve(base, dir), target))) throw Error('该角色不能读取此路径');
    return target;
  };
  const limited = fn => async (...args) => {
    if (++calls > maxCalls) throw Error('本轮只读工具次数已达上限');
    return asText(await fn(...args));
  };
  return [
    {
      name: 'read_project', label: '读取本项目文件', description: '只读取当前项目且在角色授权目录中的文本文件。一次最多 8000 字符。',
      parameters: { type: 'object', additionalProperties: false, required: ['file'], properties: { file: { type: 'string' }, offset: { type: 'integer', minimum: 0 } } },
      execute: limited(async (_id, { file, offset = 0 }) => {
        const target = await checked(file);
        if (!(await stat(target)).isFile()) throw Error('只能读取文件');
        const content = await readFile(target, 'utf8');
        if (content.length > 2_000_000) throw Error('文件过大');
        if (!Number.isSafeInteger(offset) || offset < 0 || offset > content.length) throw Error('读取位置无效');
        const text = content.slice(offset, offset + 8000);
        if (!covered || covered(file, offset, text.length, content.length)) onRead?.(file);
        return { file, offset, text, totalChars: content.length, more: offset + text.length < content.length };
      }),
    },
    {
      name: 'list_project', label: '查看项目目录', description: '列出当前项目授权目录中的文件名，不读取文件内容。',
      parameters: { type: 'object', additionalProperties: false, required: ['directory'], properties: { directory: { type: 'string' } } },
      execute: limited(async (_id, { directory }) => {
        const target = await checked(directory);
        if (!(await stat(target)).isDirectory()) throw Error('不是目录');
        return { directory, entries: (await readdir(target)).slice(0, 100) };
      }),
    },
    {
      name: 'wiki_lookup', label: '检索团队与项目知识', description: '按需检索当前锁定的团队知识、本项目知识和协作记忆。',
      parameters: { type: 'object', additionalProperties: false, required: ['scope', 'action'], properties: {
        scope: { type: 'string', enum: ['team', 'project', 'collaboration'] }, action: { type: 'string', enum: ['search', 'read', 'history'] },
        query: { type: 'string' }, id: { type: 'string' }, revision: { type: 'string' }, offset: { type: 'integer', minimum: 0 }, length: { type: 'integer', minimum: 1, maximum: 8000 },
      } },
      execute: limited(async (_id, args) => retrieve(store, definition.knowledgePages || [], args)),
    },
  ];
}

export async function runPiChat({ prompt, outputSchema, projectDir, runtimeRoot, definition, timeoutMs = 30000, env = process.env, makeAgent, budgetUsd }) {
  const started = Date.now();
  const stats = { turns: 0, durationMs: 0, inputTokens: 0, outputTokens: 0, cacheReadInputTokens: 0, cacheCreationInputTokens: 0 };
  if (!definition || typeof prompt !== 'string' || prompt.length > 30000) return { ok: false, error: '聊天上下文过长或角色信息缺失', stats };
  let agent, timer, guard;
  try {
    const rates = budgetRates(env);
    if (budgetUsd && rates && ((prompt.length * 2 + 12000) * rates.input + 2048 * rates.output) / 1_000_000 > budgetUsd) throw Error('本项目剩余预算不足以完成 Pi 聊天');
    const { models, model } = piRouteModel({ ...env, MODEL_FAST_NAME: env.MODEL_NAME });
    model.maxTokens = 2048;
    const tools = await piChatTools({ root: runtimeRoot, projectDir, definition });
    const shared = definition.sharedPrompt.replace('先读 context/discussion.md 与 context/project.json。', '最近讨论和状态已由平台提供；只有核对较早决定或具体文件时才按需读取当前项目文件。');
    agent = makeAgent ? makeAgent({ model, models, tools }) : new Agent({
      sessionId: randomUUID(),
      initialState: { model, tools, systemPrompt: `${shared}\n\n${definition.promptText}\n\n本次是群聊只读讨论。你可以按需读取本项目文件和 Wiki；不能修改文件、批准关口或自行开工。最近群聊由平台提供，先回答当下问题；项目知识未知时先查证，不自行扩充用户画像或业务事实。只输出一个 JSON 对象：reply 为发给用户的回复，proposal 为 action/detail；提议仅供平台复核和生成确认卡。\n\n${conversationStyle}` },
      streamFn: models.streamSimple.bind(models),
    });
    guard = piTurnGuard(agent, stats, { mode: 'chat', budgetUsd, env });
    const deadline = new Promise((_, reject) => { timer = setTimeout(() => { agent.abort(); reject(Error('Pi 聊天超时')); }, timeoutMs); });
    await Promise.race([agent.prompt(`${prompt}\n\n只输出符合此 JSON Schema 的对象：${JSON.stringify(outputSchema)}`), deadline]);
    guard.collect();
    if (guard.reason) throw Error(guard.reason);
    const replies = agent.state.messages.filter(message => message.role === 'assistant');
    const reply = replies.at(-1);
    if (!reply || reply.stopReason !== 'stop') throw Error(reply?.errorMessage || 'Pi 聊天未完成');
    const text = reply.content.filter(block => block.type === 'text').map(block => block.text).join('');
    const structured = parsePiChat(text);
    return { ok: true, text: structured.reply, structured, sessionId: null, stats };
  } catch (error) {
    guard?.collect();
    return { ok: false, text: '', error: error.message, sessionId: null, timedOut: error.message === 'Pi 聊天超时', limitExceeded: Boolean(guard?.reason), stats };
  } finally {
    clearTimeout(timer);
    guard?.collect(); guard?.close();
    stats.durationMs = Date.now() - started;
  }
}
