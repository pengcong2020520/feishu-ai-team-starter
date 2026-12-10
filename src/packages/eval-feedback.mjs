import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { chmod, lstat, mkdir, open, readFile } from 'node:fs/promises';
import path from 'node:path';

export const FEEDBACK_KINDS = Object.freeze([
  'approval-modify',
  'approval-reject',
  'approval-approve',
  'approval-expired',
  'compliance-block',
]);

export const RISK_LEVELS = Object.freeze(['L0', 'L1', 'L2', 'L3']);

export const FEEDBACK_SOURCES = Object.freeze([
  'feishu-card',
  'workbench',
  'validator',
]);

const KIND_TO_ACTION = Object.freeze({
  'approval-approve': 'approve',
  'approval-modify': 'modify',
  'approval-reject': 'reject',
  'approval-expired': 'expired',
  'compliance-block': 'blocked',
});

const ACTION_TO_KIND = Object.freeze({
  approve: 'approval-approve',
  modify: 'approval-modify',
  reject: 'approval-reject',
  expired: 'approval-expired',
  blocked: 'compliance-block',
});

const REDACTED = '[REDACTED]';

const SENSITIVE_KEY_RE =
  /^(?:api[_-]?key|app[_-]?secret|client[_-]?secret|auth[_-]?token|access[_-]?token|refresh[_-]?token|secret[_-]?key|private[_-]?key|password|passwd|authorization)$/i;

const writeQueues = new Map();

export function DEFAULT_FEEDBACK_PATH(root = process.cwd()) {
  return path.join(root, 'data', 'eval-feedback.jsonl');
}

function resolveFeedbackPath(rootOrFile = process.cwd()) {
  if (!rootOrFile) return DEFAULT_FEEDBACK_PATH(process.cwd());
  if (typeof rootOrFile !== 'string') {
    throw new TypeError('rootOrFile 必须为路径字符串');
  }
  const resolved = path.resolve(rootOrFile);
  return /\.jsonl$/i.test(resolved) ? resolved : DEFAULT_FEEDBACK_PATH(resolved);
}

function redactString(text) {
  return String(text)
    .replace(
      /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
      REDACTED,
    )
    .replace(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/g, REDACTED)
    .replace(/\b(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, `$1${REDACTED}`)
    .replace(
      /\b([A-Z0-9_]*(?:API_KEY|APP_SECRET|AUTH_TOKEN|ACCESS_TOKEN|REFRESH_TOKEN|SECRET_KEY|PRIVATE_KEY|CLIENT_SECRET)\s*[:=]\s*["']?)([^\s"',;}\]]{6,})(["']?)/gi,
      `$1${REDACTED}$3`,
    )
    .replace(/\b(?:sk-ant-[A-Za-z0-9_-]{8,}|sk-proj-[A-Za-z0-9_-]{8,}|sk-[A-Za-z0-9_-]{8,})\b/g, REDACTED)
    .replace(/\bgh[pousr]_[A-Za-z0-9]{16,}\b/g, REDACTED)
    .replace(/\boc_sk_[A-Za-z0-9_-]{8,}\b/g, REDACTED)
    .replace(/\b(?:cli|ou|oc|on)_[A-Za-z0-9]{8,}\b/g, REDACTED);
}

export function redactSensitive(value, seen = new WeakSet()) {
  if (typeof value === 'string') return redactString(value);
  if (value === null || value === undefined) return value;
  if (typeof value !== 'object') return value;
  if (value instanceof Date) return value.toISOString();
  if (seen.has(value)) return '[Circular]';
  seen.add(value);
  if (Array.isArray(value)) {
    return value.map((item) => redactSensitive(item, seen));
  }
  const out = {};
  for (const [key, val] of Object.entries(value)) {
    if (SENSITIVE_KEY_RE.test(key) && typeof val === 'string' && val.trim()) {
      out[key] = REDACTED;
    } else {
      out[key] = redactSensitive(val, seen);
    }
  }
  return out;
}

function normalizePayload(value, fieldName) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'object') {
    return redactSensitive(value);
  }
  if (typeof value === 'number' || typeof value === 'string' || typeof value === 'boolean') {
    return { value: redactSensitive(value) };
  }
  throw new TypeError(`${fieldName} 必须为对象或 null`);
}

function normalizeIsoTimestamp(value) {
  if (value === undefined || value === null || value === '') {
    return new Date().toISOString();
  }
  const ms = value instanceof Date ? value.getTime() : Date.parse(String(value));
  if (!Number.isFinite(ms)) {
    throw new Error(`无效的时间戳 at：${String(value)}`);
  }
  return new Date(ms).toISOString();
}

export function normalizeFeedbackEntry(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new TypeError('反馈记录必须为非空对象');
  }

  const rawAction = typeof input.action === 'string' ? input.action.trim().toLowerCase() : '';
  const kind = input.kind ?? ACTION_TO_KIND[rawAction];
  if (!FEEDBACK_KINDS.includes(kind)) {
    throw new Error(`无效的反馈类型 kind：${String(input.kind ?? '')}`);
  }

  const rawRisk = input.riskLevel === undefined || input.riskLevel === null || input.riskLevel === ''
    ? 'L3'
    : String(input.riskLevel).trim().toUpperCase();
  if (!RISK_LEVELS.includes(rawRisk)) {
    throw new Error(`无效的风险等级 riskLevel：${String(input.riskLevel)}`);
  }

  const action = rawAction || KIND_TO_ACTION[kind];
  if (!action) {
    throw new Error('缺少有效的 action 字段');
  }

  const source =
    input.source === undefined || input.source === null || input.source === ''
      ? kind === 'compliance-block'
        ? 'validator'
        : 'feishu-card'
      : String(input.source).trim();
  if (!FEEDBACK_SOURCES.includes(source)) {
    throw new Error(`无效的反馈来源 source：${String(input.source)}`);
  }

  const id =
    typeof input.id === 'string' && input.id.trim()
      ? redactString(input.id.trim())
      : randomUUID();

  const normalized = {
    id,
    at: normalizeIsoTimestamp(input.at),
    projectId: redactString(String(input.projectId ?? '').trim()),
    packageId: redactString(String(input.packageId ?? '').trim()),
    stage: redactString(String(input.stage ?? '').trim()),
    kind,
    riskLevel: rawRisk,
    action: redactString(action),
    before: normalizePayload(input.before, 'before'),
    after: kind === 'approval-reject' && input.after === undefined
      ? null
      : normalizePayload(input.after, 'after'),
    reason: redactString(String(input.reason ?? '').trim()),
    actor: redactString(String(input.actor ?? 'system').trim() || 'system'),
    source,
  };

  for (const optionalKey of ['nodeId', 'approvalId', 'checkpointId', 'ruleId']) {
    if (typeof input[optionalKey] === 'string' && input[optionalKey].trim()) {
      normalized[optionalKey] = redactString(input[optionalKey].trim());
    }
  }

  return normalized;
}

async function assertNotSymlink(filePath) {
  try {
    const stat = await lstat(filePath);
    if (stat.isSymbolicLink()) {
      throw new Error(`反馈日志文件不能是软链接：${filePath}`);
    }
  } catch (error) {
    if (error.code === 'ENOENT') return;
    throw error;
  }
}

export function appendEvalFeedback(rootOrFile, entry) {
  const file = resolveFeedbackPath(rootOrFile);
  const normalized = normalizeFeedbackEntry(entry);
  const line = `${JSON.stringify(normalized)}\n`;

  const previous = writeQueues.get(file) || Promise.resolve();
  const task = previous
    .catch(() => {})
    .then(async () => {
      await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
      await assertNotSymlink(file);
      if (normalized.checkpointId && normalized.kind.startsWith('approval-')) {
        let contents = '';
        try { contents = await readFile(file, 'utf8'); }
        catch (error) { if (error.code !== 'ENOENT') throw error; }
        for (const row of contents.split(/\r?\n/)) {
          if (!row) continue;
          let previous;
          try { previous = JSON.parse(row); } catch { continue; }
          if (previous?.projectId !== normalized.projectId ||
              previous?.checkpointId !== normalized.checkpointId ||
              !String(previous.kind || '').startsWith('approval-')) continue;
          if (previous.action !== normalized.action || previous.kind !== normalized.kind ||
              JSON.stringify([previous.before, previous.after, previous.reason]) !==
              JSON.stringify([normalized.before, normalized.after, normalized.reason]))
            throw Error('此审批检查点已有不同决定，不能重复记录');
          return structuredClone(previous);
        }
      }
      const flags =
        constants.O_APPEND |
        constants.O_CREAT |
        constants.O_WRONLY |
        (constants.O_NOFOLLOW ?? 0);
      const handle = await open(file, flags, 0o600);
      try {
        await handle.writeFile(line, 'utf8');
      } finally {
        await handle.close();
      }
      try {
        await chmod(file, 0o600);
      } catch {
        // Best-effort permission hardening on non-POSIX or restricted filesystems.
      }
      return structuredClone(normalized);
    });

  writeQueues.set(file, task);
  void task
    .finally(() => {
      if (writeQueues.get(file) === task) writeQueues.delete(file);
    })
    .catch(() => {});

  return task;
}

export async function readEvalFeedback(
  rootOrFile,
  { projectId, packageId, kind, riskLevel, source, limit, reverse = true } = {},
) {
  const file = resolveFeedbackPath(rootOrFile);
  const inflight = writeQueues.get(file);
  if (inflight) {
    await inflight.catch(() => {});
  }

  await assertNotSymlink(file);

  let raw;
  try {
    raw = await readFile(file, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }

  const kinds = Array.isArray(kind) ? kind : kind ? [kind] : null;
  const rows = [];

  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let parsed;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      continue;
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue;
    if (projectId !== undefined && parsed.projectId !== projectId) continue;
    if (packageId !== undefined && parsed.packageId !== packageId) continue;
    if (kinds && !kinds.includes(parsed.kind)) continue;
    if (riskLevel !== undefined && parsed.riskLevel !== riskLevel) continue;
    if (source !== undefined && parsed.source !== source) continue;
    rows.push(parsed);
  }

  if (reverse) {
    rows.reverse();
    if (limit !== undefined) {
      return Number.isInteger(limit) && limit > 0 ? rows.slice(0, limit) : [];
    }
    return rows;
  }

  if (limit !== undefined) {
    return Number.isInteger(limit) && limit > 0 ? rows.slice(-limit) : [];
  }
  return rows;
}
