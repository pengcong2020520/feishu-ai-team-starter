import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { safeFile } from './store.mjs';
import { validateApprovalParamDiff } from './approval-card.mjs';

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const own = (value, key) => (isObject(value) && Object.hasOwn(value, key) ? value[key] : undefined);
const PLACEHOLDER = /^(?:todo|tbd|placeholder|待补充|待填写|待定|xxx+|\.{3,}|…+|（待补充）|\[待补充\])$/i;
const METRIC_KEYS = ['retention3s', 'completionRate', 'cpl', 'spend', 'leads'];
const SEED_KEYS = ['crop', 'zoom', 'transition', 'lut', 'coverFrame'];
const L2_ACTIONS = ['mutate-hook', 'trim-middle', 'boost-cta', 'stop-loss'];
const ACTIONS = [...L2_ACTIONS, 'scale-l3'];
const BUILTIN_FORBIDDEN = ['绝对免费', '0元全免费', '免费送', '治百病', '降三高', '包治', '国家级', '全网第一', '100%有效', '根治', '永久有效', '稳赚'];
const QC_STATUSES = ['pass', 'partial-reject', 'blocked'];
const BLUEPRINT_STATUSES = ['draft', 'active', 'champion', 'retired'];

const done = errors => ({ ok: errors.length === 0, errors });
const plain = value => {
  if (typeof value !== 'string') return false;
  const text = value.trim();
  return text.length >= 4 && !PLACEHOLDER.test(text) && /[\p{Script=Han}A-Za-z]/u.test(text);
};
const sameNumber = (actual, expected) => typeof actual === 'number' && typeof expected === 'number' && Number.isFinite(actual) && Number.isFinite(expected) && (Object.is(actual, expected) || Math.abs(actual - expected) <= 1e-6);

function listedPath(outputPaths, basename) {
  return (outputPaths || []).find(item => typeof item === 'string' && path.posix.basename(item) === basename);
}

async function readWorkspaceFile(directory, relative, errors, { required = true, json = false } = {}) {
  try {
    const text = await readFile(await safeFile(directory, relative), 'utf8');
    if (!text.trim()) { errors.push(`${relative}：文件为空`); return undefined; }
    if (!json) return text;
    try { return JSON.parse(text); } catch { errors.push(`${relative}：JSON 无法解析`); return undefined; }
  } catch (error) {
    if (error?.code === 'ENOENT') { if (required) errors.push(`${relative}：文件不存在`); return undefined; }
    errors.push(`${relative}：${error.message}`);
    return undefined;
  }
}

async function readJson(directory, relative, errors) {
  const value = await readWorkspaceFile(directory, relative, errors, { json: true });
  if (value === undefined) return undefined;
  if (!isObject(value)) { errors.push(`${relative}：应为对象`); return undefined; }
  return value;
}

function requireString(value, label, errors) {
  if (typeof value !== 'string' || !value.trim()) { errors.push(`${label}：必填`); return false; }
  return true;
}

function validateBlueprint(data, relative, errors) {
  const id = own(data, 'blueprintId') ?? own(data, 'blueprint_id');
  requireString(id, `${relative}.blueprintId`, errors);
  requireString(own(data, 'track'), `${relative}.track`, errors);
  if (!BLUEPRINT_STATUSES.includes(own(data, 'status'))) errors.push(`${relative}.status：取值无效`);
  const slots = own(data, 'slots');
  if (!Array.isArray(slots) || slots.length !== 4) errors.push(`${relative}.slots：必须正好 4 个镜头`);
  else {
    const seen = new Set();
    slots.forEach((slot, index) => {
      const label = `${relative}.slots[${index}]`;
      if (!isObject(slot)) { errors.push(`${label}：应为对象`); return; }
      const slotIndex = own(slot, 'slotIndex') ?? own(slot, 'index');
      if (!Number.isInteger(slotIndex) || slotIndex < 1 || slotIndex > 4 || seen.has(slotIndex)) errors.push(`${label}.slotIndex：必须是 1 到 4 且不重复`);
      else seen.add(slotIndex);
      const duration = own(slot, 'durationSec');
      if (typeof duration !== 'number' || !Number.isFinite(duration) || duration <= 0) errors.push(`${label}.durationSec：必须是大于 0 的数字`);
      const shot = own(slot, 'shotType') ?? own(slot, 'framing');
      if (typeof shot !== 'string' || !shot.trim()) errors.push(`${label}.shotType：需要景别或机位`);
      if (!plain(own(slot, 'instruction'))) errors.push(`${label}.instruction：需要大白话拍摄说明`);
    });
  }
  const hooks = own(data, 'hookPatterns') ?? own(data, 'hook_patterns');
  if (!Array.isArray(hooks) || !hooks.length || hooks.some(item => typeof item !== 'string' || !item.trim())) errors.push(`${relative}.hookPatterns：不能为空`);
}

function shotRef(line) {
  const match = line.match(/(?:镜头|分镜|shot|slot|镜号)\s*([1-4])|第\s*([1-4])\s*镜/i);
  return match ? Number(match[1] || match[2]) : null;
}

function realItem(text) {
  return Boolean(text && !PLACEHOLDER.test(text) && /[\p{Script=Han}A-Za-z]/u.test(text));
}

function validateChecklist(relative, markdown, errors) {
  if (!/^#{1,6}[ \t]+\S/m.test(markdown)) errors.push(`${relative}：缺少标题`);
  const items = new Map([1, 2, 3, 4].map(n => [n, []]));
  let current = null;
  let placeholder = false;
  let anyItem = false;
  for (const line of markdown.split(/\r?\n/)) {
    const item = line.match(/^[-*+]\s*(?:\[[ xX]\]\s*)?(.*)$/);
    const ref = shotRef(line);
    // 条目里提到镜号只算内容，不另起一镜；标题或正文里的镜号才切换当前镜头。
    if (!item && ref) current = ref;
    if (!item) continue;
    anyItem = true;
    const text = item[1].trim();
    if (!realItem(text)) placeholder = true;
    if (current) items.get(current).push(text);
  }
  if (!anyItem) errors.push(`${relative}：缺少镜头条目`);
  if (placeholder) errors.push(`${relative}：存在空的或占位条目`);
  for (const n of [1, 2, 3, 4]) {
    if (!new RegExp(`(?:镜头|分镜|shot|slot|镜号)\\s*${n}\\b|第\\s*${n}\\s*镜`, 'i').test(markdown)) errors.push(`${relative}：没有引用第 ${n} 镜`);
    if (!items.get(n).some(realItem)) errors.push(`${relative}：第 ${n} 镜没有可执行条目`);
  }
}

export async function validateGrowthBlueprint(directory, options = {}) {
  const errors = [];
  const blueprintPath = listedPath(options.outputPaths, 'blueprint.json') || 'blueprint/blueprint.json';
  const checklistPath = listedPath(options.outputPaths, 'shot-checklist.md') || 'blueprint/shot-checklist.md';
  const blueprint = await readJson(directory, blueprintPath, errors);
  const checklist = await readWorkspaceFile(directory, checklistPath, errors);
  if (blueprint) validateBlueprint(blueprint, blueprintPath, errors);
  if (typeof checklist === 'string') validateChecklist(checklistPath, checklist, errors);
  return done(errors);
}

function consentGranted(record, keys) {
  const present = keys.filter(key => Object.hasOwn(record, key));
  if (!present.length) return false;
  return present.every(key => record[key] === true);
}

function slotKind(slot) {
  for (const key of ['slotType', 'type', 'kind', 'role', 'shotType']) {
    const value = own(slot, key);
    if (typeof value === 'string' && /highlight|reaction|高光|反应/i.test(value)) return 'highlight';
  }
  return '';
}

function highlightRange(slot) {
  for (const key of ['highlight', 'highlightTimestamp', 'timestamp']) {
    const value = own(slot, key);
    if (isObject(value)) return value;
  }
  if (Object.hasOwn(slot, 'startSec') || Object.hasOwn(slot, 'endSec')) return { startSec: own(slot, 'startSec'), endSec: own(slot, 'endSec') };
  return null;
}

function mentionedShots(text) {
  return new Set([...String(text).matchAll(/(?:镜头|分镜|shot|slot|镜号)\s*([1-4])|第\s*([1-4])\s*镜/gi)].map(match => Number(match[1] || match[2])));
}

function sameIndices(value, expected) {
  if (!Array.isArray(value) || value.some(item => !Number.isInteger(item)) || new Set(value).size !== value.length) return false;
  const got = [...value].sort((a, b) => a - b);
  const want = [...expected].sort((a, b) => a - b);
  return got.length === want.length && got.every((item, index) => item === want[index]);
}

function validateQcReport(report, relative, consentOk, errors) {
  const slots = own(report, 'slots');
  const parsed = [];
  if (!Array.isArray(slots) || slots.length !== 4) errors.push(`${relative}.slots：必须正好 4 个镜头`);
  else {
    const seen = new Set();
    slots.forEach((slot, index) => {
      const label = `${relative}.slots[${index}]`;
      if (!isObject(slot)) { errors.push(`${label}：应为对象`); return; }
      const slotIndex = own(slot, 'slotIndex') ?? own(slot, 'index');
      if (!Number.isInteger(slotIndex) || slotIndex < 1 || slotIndex > 4 || seen.has(slotIndex)) { errors.push(`${label}.slotIndex：必须是 1 到 4 且不重复`); return; }
      seen.add(slotIndex);
      const status = own(slot, 'status');
      if (status !== 'pass' && status !== 'reject') { errors.push(`${label}.status：取值无效`); return; }
      if (status === 'reject' && !plain(own(slot, 'reason'))) errors.push(`${label}.reason：退回时必须写明原因`);
      const range = highlightRange(slot);
      if (status === 'pass' && slotKind(slot) === 'highlight') {
        const start = range?.startSec;
        const end = range?.endSec;
        if (typeof start !== 'number' || typeof end !== 'number' || !(start >= 0 && start < end)) errors.push(`${label}.highlight：通过的高光或反应镜头需要 0 <= startSec < endSec`);
      } else if (range && (typeof range.startSec !== 'number' || typeof range.endSec !== 'number' || !(range.startSec >= 0 && range.startSec < range.endSec))) {
        errors.push(`${label}.highlight：时间戳需要 0 <= startSec < endSec`);
      }
      parsed.push({ index: slotIndex, status });
    });
  }
  if (parsed.length !== 4) return;
  const rejected = parsed.filter(slot => slot.status === 'reject').map(slot => slot.index);
  const passed = parsed.filter(slot => slot.status === 'pass').map(slot => slot.index);
  const expected = !consentOk || rejected.length === 4 ? 'blocked' : rejected.length === 0 ? 'pass' : 'partial-reject';
  const status = own(report, 'status');
  if (!QC_STATUSES.includes(status) || status !== expected) errors.push(`${relative}.status：与镜头结果不一致，应为 ${expected}`);
  if (expected !== 'partial-reject') return;
  if (!sameIndices(own(report, 'rejectedSlots'), rejected)) errors.push(`${relative}.rejectedSlots：必须正好是被退回的镜头 ${rejected.join('、')}`);
  if (!sameIndices(own(report, 'passedSlots'), passed)) errors.push(`${relative}.passedSlots：必须保留已通过的镜头 ${passed.join('、')}`);
  const instruction = own(report, 'reshootInstruction');
  const mentioned = mentionedShots(instruction);
  const rejectedSet = new Set(rejected);
  const onlyRejected = rejected.every(index => mentioned.has(index)) && [...mentioned].every(index => rejectedSet.has(index));
  if (!plain(instruction) || !onlyRejected) errors.push(`${relative}.reshootInstruction：只能点名被退回的镜头`);
}

export async function validateGrowthQc(directory, options = {}) {
  const errors = [];
  const rawListed = listedPath(options.outputPaths, 'raw-clip.json');
  const rawPath = rawListed || 'inputs/raw-clip.json';
  const reportPath = listedPath(options.outputPaths, 'qc-report.json') || 'qc/qc-report.json';
  const rawProbe = [];
  const raw = await readJson(directory, rawPath, rawProbe);
  const rawMissing = rawProbe.length === 1 && rawProbe[0].endsWith('文件不存在');
  if (rawListed || !rawMissing) errors.push(...rawProbe);
  const report = await readJson(directory, reportPath, errors);
  // 未提供原始素材时，仍必须由质检报告明确确认授权；原始素材在场时其旗标也必须为 true。
  const rawOk = raw ? consentGranted(raw, ['customer_consent_flag', 'customerConsentFlag']) : Boolean(rawMissing && !rawListed);
  const reportOk = report ? consentGranted(report, ['consentVerified', 'customerConsentFlag']) : false;
  const consentOk = rawOk && reportOk;
  if (!consentOk) errors.push(`${rawPath} / ${reportPath}：肖像授权未通过，cannot pass QC without portrait authorization（customer_consent_flag / consentVerified 必须为 true）`);
  if (report) validateQcReport(report, reportPath, consentOk, errors);
  return done(errors);
}

function canonicalSeed(seed) {
  let value = seed;
  if (typeof seed === 'string') {
    const text = seed.trim();
    if (!text) return { error: 'dedupSeed 不能为空' };
    if (text.startsWith('{')) {
      try { value = JSON.parse(text); } catch { return { error: 'dedupSeed JSON 无法解析' }; }
    } else {
      const parsed = {};
      for (const part of text.split(/[|,;]/)) {
        const match = part.match(/^\s*(crop|zoom|transition|lut|coverFrame)\s*[:=]\s*(.+)\s*$/i);
        if (!match) continue;
        const key = SEED_KEYS.find(item => item.toLowerCase() === match[1].toLowerCase());
        parsed[key] = match[2].trim();
      }
      value = parsed;
    }
  }
  if (!isObject(value)) return { error: 'dedupSeed 应为对象或指纹字符串' };
  for (const key of SEED_KEYS) {
    const item = value[key];
    if (item == null || (typeof item !== 'string' && typeof item !== 'number' && typeof item !== 'boolean') || (typeof item === 'string' && !item.trim())) return { error: `dedupSeed.${key} 必填` };
  }
  return { fingerprint: SEED_KEYS.map(key => `${key}=${String(value[key]).trim().toLowerCase()}`).join('|') };
}

function captionCues(value) {
  if (!Array.isArray(value) || !value.length || value.length > 8) return { error: '必须是 1 到 8 条字幕' };
  if (value.every(item => typeof item === 'string')) return { cues: value.map(line => [line]) };
  const cues = [];
  for (const item of value) {
    if (Array.isArray(item)) cues.push(item);
    else if (isObject(item) && Array.isArray(item.lines)) cues.push(item.lines);
    else if (isObject(item) && typeof item.text === 'string') cues.push(item.text.split(/\r?\n/));
    else return { error: '结构无法识别' };
  }
  return { cues };
}

function checkCaptions(value, label, errors) {
  const parsed = captionCues(value);
  if (parsed.error) { errors.push(`${label}：${parsed.error}`); return; }
  for (const cue of parsed.cues) {
    if (!Array.isArray(cue) || cue.length < 1 || cue.length > 2) { errors.push(`${label}：每条字幕最多 2 行`); continue; }
    for (const line of cue) {
      if (typeof line !== 'string') { errors.push(`${label}：字幕行必须是字符串`); continue; }
      const length = Array.from(line.trim()).length;
      if (!length) errors.push(`${label}：字幕行不能为空`);
      else if (length > 28) errors.push(`${label}：单行不能超过 28 字`);
    }
  }
}

function collectText(value, out = []) {
  if (typeof value === 'string') out.push(value);
  else if (Array.isArray(value)) value.forEach(item => collectText(item, out));
  else if (isObject(value)) Object.keys(value).forEach(key => collectText(value[key], out));
  return out;
}

function termsFromMarkdown(markdown, { packageWiki = false } = {}) {
  const lines = [];
  let fenceMarker = null;
  for (const line of markdown.split(/\r?\n/)) {
    const fence = line.match(/^\s*(`{3,}|~{3,})/);
    if (fenceMarker) {
      if (fence && fence[1][0] === fenceMarker[0] && fence[1].length >= fenceMarker.length && !line.trimStart().slice(fence[1].length).trim()) fenceMarker = null;
    } else if (fence) {
      fenceMarker = fence[1];
    } else {
      lines.push(line);
    }
  }
  const restrictedHeading = /禁|forbidden|不合规/i;
  const hasRestrictedHeading = !packageWiki && lines.some(line => {
    const heading = line.match(/^#{1,6}[ \t]+(.+?)\s*$/);
    return heading && restrictedHeading.test(heading[1]);
  });
  const terms = [];
  let capture = !packageWiki && !hasRestrictedHeading;
  for (const line of lines) {
    // 工作区自定义词表保留旧版的行内代码词条；团队包 Wiki 只认明确小节的列表。
    if (!packageWiki) terms.push(...[...line.matchAll(/`([^`\n]{1,40})`/g)].map(match => match[1].trim()));
    const heading = line.match(/^#{1,6}[ \t]+(.+?)\s*$/);
    if (heading) {
      capture = packageWiki ? heading[1] === '违禁词词典'
        : !hasRestrictedHeading || restrictedHeading.test(heading[1]);
      continue;
    }
    if (!capture) continue;
    const item = line.match(/^[-*]\s+(.+)$/);
    if (!item) continue;
    const text = item[1].trim().replace(/^`([^`]+)`$/, '$1').replace(/^["「『]|["」』]$/g, '');
    if (text && text.length <= 32 && !/[。；;`]/.test(text)) terms.push(text);
  }
  return terms.filter(Boolean);
}

function termsFromJson(value) {
  const list = Array.isArray(value) ? value : value?.forbidden || value?.forbiddenTerms || value?.terms;
  return Array.isArray(list) ? list.filter(item => typeof item === 'string' && item.trim()).map(item => item.trim()) : [];
}

function lexiconPaths(outputPaths) {
  const paths = ['knowledge/compliance-rules.md', 'knowledge/compliance-rules.json'];
  for (const item of outputPaths || []) {
    if (typeof item !== 'string') continue;
    const base = path.posix.basename(item);
    if (['compliance-rules.md', 'compliance-rules.json', 'forbidden-terms.json'].includes(base)) paths.push(item);
  }
  return [...new Set(paths)];
}

async function loadLexicon(directory, { outputPaths = [], knowledgeMarkdown } = {}, errors) {
  const terms = [...BUILTIN_FORBIDDEN];
  if (typeof knowledgeMarkdown === 'string') terms.push(...termsFromMarkdown(knowledgeMarkdown, { packageWiki: true }));
  for (const relative of lexiconPaths(outputPaths)) {
    const declared = outputPaths.includes(relative);
    const probe = [];
    const json = relative.endsWith('.json');
    const value = await readWorkspaceFile(directory, relative, probe, { required: false, json });
    const missing = probe.length > 0 && probe.every(item => item.endsWith('文件不存在'));
    if (probe.length && !(missing && !declared)) errors.push(...probe);
    if (typeof value === 'string') terms.push(...termsFromMarkdown(value));
    else if (isObject(value) || Array.isArray(value)) terms.push(...termsFromJson(value));
  }
  return [...new Set(terms)];
}

function externalReferences(html) {
  const found = new Set();
  for (const match of html.matchAll(/(?:\b(?:src|href)\s*=\s*(["'])([\s\S]*?)\1)|(?:\burl\(\s*(["']?)([^)"']*)\3\s*\))/gi)) {
    const value = (match[2] ?? match[4] ?? '').trim();
    if (/^(?:https?:)?\/\//i.test(value)) found.add(value);
  }
  for (const match of html.matchAll(/<(?:script|link|img|source|iframe)\b[^>]*\b(?:src|href)\s*=\s*(?!["'])\s*((?:https?:)?\/\/[^\s>]+)/gi)) found.add(match[1]);
  for (const match of html.matchAll(/@import\s+(?:url\(\s*)?(["']?)((?:https?:)?\/\/[^"')\s]+)\1/gi)) found.add(match[2]);
  return [...found];
}

function validatePreview(html, relative, ids, errors) {
  if (!/<!doctype\s+html/i.test(html) && !/<html[\s>]/i.test(html)) errors.push(`${relative}：需要自包含 HTML`);
  for (const ref of externalReferences(html)) errors.push(`${relative}：引用了外部地址 ${ref}`);
  if (!/(?<!\d)9\s*[:/]\s*16(?!\d)|aspect-ratio\s*:\s*9\s*\/\s*16/i.test(html)) errors.push(`${relative}：缺少 9:16 手机画幅`);
  if (!/safe-area/i.test(html)) errors.push(`${relative}：缺少 safe-area 安全区`);
  for (const id of ids) if (!html.includes(id)) errors.push(`${relative}：没有引用变体 ${id}`);
}

function validateVariants(data, relative, lexicon, html, htmlPath, errors) {
  const variants = own(data, 'variants');
  if (!Array.isArray(variants) || variants.length < 3) { errors.push(`${relative}.variants：至少 3 条`); return; }
  const fingerprints = new Map();
  const ids = [];
  const hits = [];
  variants.forEach((variant, index) => {
    const label = `${relative}.variants[${index}]`;
    if (!isObject(variant)) { errors.push(`${label}：应为对象`); return; }
    const variantId = own(variant, 'variantId');
    if (!requireString(variantId, `${label}.variantId`, errors)) return;
    if (ids.includes(variantId)) errors.push(`${label}.variantId：重复`);
    ids.push(variantId);
    const store = typeof own(variant, 'storeName') === 'string' ? variant.storeName.trim() : '';
    const city = typeof own(variant, 'city') === 'string' ? variant.city.trim() : '';
    if (!store && !city) errors.push(`${label}：需要 storeName 或 city`);
    requireString(own(variant, 'hookType'), `${label}.hookType`, errors);
    requireString(own(variant, 'hookText'), `${label}.hookText`, errors);
    checkCaptions(own(variant, 'captionLines'), `${label}.captionLines`, errors);
    const seed = canonicalSeed(own(variant, 'dedupSeed'));
    if (seed.error) errors.push(`${label}.${seed.error}`);
    else if (fingerprints.has(seed.fingerprint)) errors.push(`${relative}：变体 ${variantId} 与 ${fingerprints.get(seed.fingerprint)} 的 dedupSeed 重复`);
    else fingerprints.set(seed.fingerprint, variantId);
    const text = collectText([own(variant, 'hookText'), own(variant, 'captionLines'), own(variant, 'ctaText'), own(variant, 'script')]).join('\n');
    for (const term of lexicon) if (text.includes(term)) hits.push({ variantId, term });
  });
  if (typeof html === 'string') for (const term of lexicon) if (html.includes(term)) hits.push({ variantId: htmlPath, term });
  const status = own(data, 'status');
  if (status !== 'ready' && status !== 'blocked') errors.push(`${relative}.status：取值无效`);
  if (status === 'ready' && hits.length) for (const hit of hits) errors.push(`${relative}：变体 ${hit.variantId} 命中禁语「${hit.term}」，status 为 ready 时必须拦截`);
  if (status === 'blocked') {
    const reasons = own(data, 'blockedReasons');
    if (!Array.isArray(reasons) || !reasons.length || reasons.some(item => typeof item !== 'string' || !item.trim())) errors.push(`${relative}.blockedReasons：必须列出拦截原因`);
    else for (const term of [...new Set(hits.map(hit => hit.term))]) if (!reasons.some(reason => reason.includes(term))) errors.push(`${relative}.blockedReasons：未列出禁语「${term}」`);
  }
  if (status === 'ready') {
    if (typeof html !== 'string') errors.push(`${htmlPath}：文件不存在或为空`);
    else validatePreview(html, htmlPath, ids, errors);
  }
}

export async function validateGrowthVariants(directory, options = {}) {
  const errors = [];
  const variantsPath = listedPath(options.outputPaths, 'variants.json') || 'creative/variants.json';
  const previewPath = listedPath(options.outputPaths, 'variants-preview.html') || 'creative/variants-preview.html';
  const previewProbe = [];
  const [data, html, lexicon] = await Promise.all([
    readJson(directory, variantsPath, errors),
    readWorkspaceFile(directory, previewPath, previewProbe, { required: false }),
    loadLexicon(directory, options, errors),
  ]);
  if (previewProbe.some(item => !item.endsWith('文件不存在'))) errors.push(...previewProbe);
  if (data) validateVariants(data, variantsPath, lexicon, html, previewPath, errors);
  return done(errors);
}

// 5 行赛马按这个顺序命中第一行。阈值是确定性门禁：止损优先于改钩子，L2 加预算不得超过 100 元。
function expectedAction(metrics, scaling) {
  if (metrics.spend >= 100 && (metrics.leads === 0 || metrics.cpl >= 150)) return 'stop-loss';
  if (metrics.retention3s < 0.3) return 'mutate-hook';
  if (metrics.completionRate < 0.15) return 'trim-middle';
  const winner = metrics.retention3s >= 0.45 && metrics.completionRate >= 0.25 && metrics.leads >= 1 && metrics.cpl > 0 && metrics.cpl <= 60 && metrics.spend > 0;
  if (winner && scaling) return 'scale-l3';
  if (winner) return 'winner-hold';
  return 'boost-cta';
}

function budgetDeltas(data) {
  const deltas = [];
  for (const key of ['budgetDeltaCny', 'budgetChange', 'budgetIncrease', 'scaleUpCny']) if (Object.hasOwn(data, key)) deltas.push(data[key]);
  if (Object.hasOwn(data, 'currentBudgetCny') || Object.hasOwn(data, 'proposedBudgetCny')) {
    const current = own(data, 'currentBudgetCny');
    const proposed = own(data, 'proposedBudgetCny');
    deltas.push(typeof current === 'number' && typeof proposed === 'number' ? proposed - current : Number.NaN);
  }
  return deltas;
}

function multiStore(data) {
  if (data.multiStore === true || data.multiStoreRollout === true || data.rollout === 'multi-store') return true;
  return typeof data.rolloutStores === 'number' && data.rolloutStores > 1;
}

function metricRows(data) {
  const rows = own(data, 'variants') ?? own(data, 'rows');
  if (!Array.isArray(rows)) return null;
  return rows.map(row => (isObject(row) ? { ...row, variantId: own(row, 'variantId') || own(row, 'id') } : row));
}

async function readMetrics(directory, outputPaths, errors) {
  const listed = listedPath(outputPaths, 'metrics-24h.json');
  const candidates = listed ? [listed] : ['inputs/metrics-24h.json', 'experiment/metrics-24h.json'];
  const missed = [];
  for (const relative of candidates) {
    const probe = [];
    const value = await readJson(directory, relative, probe);
    if (value) return { relative, value };
    if (probe.some(item => !item.endsWith('文件不存在'))) { errors.push(...probe); return undefined; }
    missed.push(relative);
  }
  errors.push(`找不到 metrics-24h.json：已查找 ${missed.join('、')}`);
  return undefined;
}

function compareMetrics(actual, expected, label, errors) {
  for (const key of METRIC_KEYS) {
    if (!Object.hasOwn(actual, key)) { errors.push(`${label}.${key}：必须引用原始指标`); continue; }
    if (!sameNumber(actual[key], expected[key])) errors.push(`${label}.${key}：与原始指标不一致，诊断写了 ${actual[key]}，原始是 ${expected[key]}`);
  }
}

function validateApproval(card, relative, errors, diagnosis, deltas) {
  if (!isObject(card)) { errors.push(`${relative}：应为对象`); return; }
  if (card.riskLevel !== 'L3') errors.push(`${relative}.riskLevel：必须是 L3`);
  requireString(own(card, 'impactScope'), `${relative}.impactScope`, errors);
  for (const key of ['triggerEvidence', 'stopLossRule', 'rollbackPlan']) if (!plain(own(card, key))) errors.push(`${relative}.${key}：必填`);
  const diff = own(card, 'paramDiff');
  const label = `${relative}.paramDiff`;
  if (!isObject(diff) || !isObject(diff.before) || !isObject(diff.after) || !Object.keys(diff.before).length || !Object.keys(diff.after).length) {
    errors.push(`${label}：必须同时给出 before 和 after`);
    return;
  }
  let field;
  try { field = validateApprovalParamDiff(diff).targetField; }
  catch (error) { errors.push(`${label}：${error.message}`); return; }

  // 这里只核对原提案。人工关口的最终改参单独保存在审批决定中。
  const budgetFields = [...Object.keys(diff.before), ...Object.keys(diff.after)].filter(key => /budget|预算/i.test(key));
  if (!budgetFields.length && multiStore(diagnosis) && deltas.every(delta => delta === 0)) return;
  if (!budgetFields.includes(field) || budgetFields.some(key => key !== field)) {
    errors.push(`${label}：须明确唯一的可改预算字段`);
    return;
  }
  const before = own(diff.before, field), after = own(diff.after, field);
  if (![before, after].every(value => Number.isFinite(value) && value >= 0)) {
    errors.push(`${label}.${field}：预算前后值必须是非负有限数字`);
    return;
  }
  if (diff.min < 0) errors.push(`${label}：可改预算下限不得为负数`);
  if (after > 0 && diff.min === after) errors.push(`${label}：预算下限须允许审批人调低提议值`);
  if (after < diff.min || after > diff.max) errors.push(`${label}：提议预算超出可改范围`);
  if (Object.hasOwn(diagnosis, 'currentBudgetCny') && before !== diagnosis.currentBudgetCny)
    errors.push(`${label}.before：与诊断 currentBudgetCny 不一致`);
  if (Object.hasOwn(diagnosis, 'proposedBudgetCny') && after !== diagnosis.proposedBudgetCny)
    errors.push(`${label}.after：与诊断 proposedBudgetCny 不一致`);
  // 旧诊断可能只给增量。跨店且不调预算时允许省略。
  if ((!deltas.length && before !== after) || deltas.some(delta => !sameNumber(delta, after - before)))
    errors.push(`${label}：请在诊断中填写与审批单相符的预算增量或 currentBudgetCny 和 proposedBudgetCny`);
}

export async function validateGrowthDiagnosis(directory, options = {}) {
  const errors = [];
  const diagnosisPath = listedPath(options.outputPaths, 'diagnosis.json') || 'experiment/diagnosis.json';
  const approvalPath = options.approvalPath || listedPath(options.outputPaths, 'approval-card.json') || 'approvals/approval-card.json';
  const diagnosis = await readJson(directory, diagnosisPath, errors);
  const metricsFile = await readMetrics(directory, options.outputPaths, errors);
  if (!diagnosis || !metricsFile) return done(errors);
  const sourceRows = metricRows(metricsFile.value);
  if (!sourceRows) { errors.push(`${metricsFile.relative}.variants：应为数组`); return done(errors); }
  const source = new Map();
  for (const row of sourceRows) {
    if (!isObject(row) || typeof row.variantId !== 'string' || !row.variantId) { errors.push(`${metricsFile.relative}：变体缺少 variantId`); continue; }
    if (source.has(row.variantId)) { errors.push(`${metricsFile.relative}：变体 ${row.variantId} 重复`); continue; }
    for (const key of METRIC_KEYS) if (typeof row[key] !== 'number' || !Number.isFinite(row[key])) errors.push(`${metricsFile.relative}.${row.variantId}.${key}：必须是数字`);
    source.set(row.variantId, row);
  }
  const citedRows = metricRows(diagnosis) || (own(diagnosis, 'variantId') ? [{ ...diagnosis, variantId: diagnosis.variantId }] : null);
  if (!citedRows?.length) { errors.push(`${diagnosisPath}.variants：至少引用一条变体指标`); return done(errors); }
  for (const row of citedRows) {
    if (!isObject(row) || typeof row.variantId !== 'string' || !source.has(row.variantId)) { errors.push(`${diagnosisPath}：引用了原始指标中不存在的变体 ${row?.variantId}`); continue; }
    compareMetrics(row, source.get(row.variantId), `${diagnosisPath}.${row.variantId}`, errors);
  }
  const subjectId = own(diagnosis, 'variantId') || (citedRows.length === 1 ? citedRows[0].variantId : undefined);
  const subject = typeof subjectId === 'string' ? source.get(subjectId) : undefined;
  if (!subject) errors.push(`${diagnosisPath}.variantId：多条变体时必须指明本次裁决的变体`);
  else if (metricRows(diagnosis)) for (const key of METRIC_KEYS) if (Object.hasOwn(diagnosis, key) && !sameNumber(diagnosis[key], subject[key])) errors.push(`${diagnosisPath}.${key}：与原始指标不一致，诊断写了 ${diagnosis[key]}，原始是 ${subject[key]}`);
  const action = own(diagnosis, 'action');
  const risk = own(diagnosis, 'riskLevel');
  if (!ACTIONS.includes(action)) errors.push(`${diagnosisPath}.action：取值无效`);
  const deltas = budgetDeltas(diagnosis);
  if (deltas.some(delta => typeof delta !== 'number' || !Number.isFinite(delta))) errors.push(`${diagnosisPath}：预算变化必须是有限数字`);
  const scaling = multiStore(diagnosis) || deltas.some(delta => typeof delta === 'number' && delta > 100);
  const heavy = scaling;
  if (heavy && !(action === 'scale-l3' && risk === 'L3')) errors.push(`${diagnosisPath}：预算上调超过 100 元，或超过 500 元的放量、跨店铺开，必须是 L3 的 scale-l3，不能伪装成 L2`);
  if (L2_ACTIONS.includes(action) && risk !== 'L2') errors.push(`${diagnosisPath}.riskLevel：${action} 必须是 L2`);
  if (action === 'scale-l3' && risk !== 'L3') errors.push(`${diagnosisPath}.riskLevel：scale-l3 只能是 L3`);
  if (subject && METRIC_KEYS.every(key => typeof subject[key] === 'number')) {
    const expected = expectedAction(subject, scaling);
    if (ACTIONS.includes(action) && action !== expected) {
      errors.push(expected === 'winner-hold'
        ? `${diagnosisPath}.action：指标已达到放量线，但没有超过 100 元的加预算或跨店放量`
        : `${diagnosisPath}.action：与漏斗指标不一致，应为 ${expected}`);
    }
  }
  if (action === 'scale-l3') {
    const card = await readJson(directory, approvalPath, errors);
    if (card) validateApproval(card, approvalPath, errors, diagnosis, deltas);
  }
  return done(errors);
}

export const growthValidators = {
  'growth-blueprint': validateGrowthBlueprint,
  'growth-qc': validateGrowthQc,
  'growth-variants': validateGrowthVariants,
  'growth-diagnosis': validateGrowthDiagnosis,
};
