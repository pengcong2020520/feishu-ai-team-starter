import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, stat, chmod, writeFile, readFile, symlink, mkdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  DEFAULT_FEEDBACK_PATH,
  FEEDBACK_KINDS,
  RISK_LEVELS,
  FEEDBACK_SOURCES,
  redactSensitive,
  normalizeFeedbackEntry,
  appendEvalFeedback,
  readEvalFeedback,
} from '../src/packages/eval-feedback.mjs';

async function withTempDir(fn) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'eval-feedback-test-'));
  try {
    return await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test('DEFAULT_FEEDBACK_PATH resolves <root>/data/eval-feedback.jsonl', () => {
  const resolved = DEFAULT_FEEDBACK_PATH('/tmp/demo-root');
  assert.equal(resolved, path.join('/tmp/demo-root', 'data', 'eval-feedback.jsonl'));
  assert.ok(FEEDBACK_KINDS.includes('approval-modify'));
  assert.ok(RISK_LEVELS.includes('L3'));
  assert.ok(FEEDBACK_SOURCES.includes('feishu-card'));
});

test('redactSensitive scrubs secrets without corrupting business text or numeric diffs', () => {
  const input = {
    note: '使用 sk-ant-api03-abcdefghijklmnop 和 sk-1234567890abcdef 以及 Bearer eyJhbGciOiJIUzI1NiJ9.abc.def',
    feishu: '机器人 cli_a1b2c3d4e5f67890 发给 ou_1234567890abcdef 群 oc_abcdef1234567890',
    envLeak: 'MODEL_API_KEY=secret_value_123456 FEISHU_APP_SECRET="app_sec_987654321"',
    pem: '-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQE\n-----END PRIVATE KEY-----',
    apiKey: 'raw-secret-from-key-name',
    business: {
      summary: '10 家试点门店 / 单计划预算 100→1000 元，24h 实测 CPL 28.5 元，3s 完播率 42%',
      sku: 'sku-20260401',
      before: 100,
      after: 500,
      cpl: 28.5,
      inputTokens: 120,
      approved: true,
    },
  };

  const out = redactSensitive(input);

  assert.doesNotMatch(JSON.stringify(out), /sk-ant-|sk-123456|eyJhbGci|cli_a1b2|ou_1234|oc_abcd|secret_value_123456|app_sec_987654321|MIIEvQ|raw-secret-from-key-name/);
  assert.match(out.note, /Bearer \[REDACTED\]/);
  assert.match(out.envLeak, /MODEL_API_KEY=\[REDACTED\]/);
  assert.match(out.envLeak, /FEISHU_APP_SECRET="\[REDACTED\]"/);
  assert.equal(out.pem, '[REDACTED]');
  assert.equal(out.apiKey, '[REDACTED]');

  // Business text and numeric diffs stay untouched
  assert.deepEqual(out.business, input.business);
});

test('redactSensitive handles circular objects cleanly', () => {
  const obj = { label: '测试记录' };
  obj.self = obj;
  const out = redactSensitive(obj);
  assert.equal(out.label, '测试记录');
  assert.equal(out.self, '[Circular]');
});

test('normalizeFeedbackEntry validates fields, fills defaults, and redacts secrets', () => {
  const entry = normalizeFeedbackEntry({
    projectId: 'proj-01',
    packageId: 'growth-ops',
    stage: 'scale-budget',
    kind: 'approval-modify',
    riskLevel: 'l3',
    before: { daily_budget: 100 },
    after: { daily_budget: 500 },
    reason: '预算偏高，先放一半，避免泄露 sk-testsecret123456',
    actor: 'ou_1234567890abcdef',
    source: 'feishu-card',
  });

  assert.match(entry.id, /^[0-9a-f-]{36}$/i);
  assert.ok(Number.isFinite(Date.parse(entry.at)));
  assert.equal(entry.projectId, 'proj-01');
  assert.equal(entry.packageId, 'growth-ops');
  assert.equal(entry.stage, 'scale-budget');
  assert.equal(entry.kind, 'approval-modify');
  assert.equal(entry.riskLevel, 'L3');
  assert.equal(entry.action, 'modify');
  assert.deepEqual(entry.before, { daily_budget: 100 });
  assert.deepEqual(entry.after, { daily_budget: 500 });
  assert.equal(entry.actor, '[REDACTED]');
  assert.doesNotMatch(entry.reason, /sk-testsecret/);
  assert.match(entry.reason, /预算偏高/);
  assert.equal(entry.source, 'feishu-card');

  const compliance = normalizeFeedbackEntry({
    projectId: 'proj-02',
    packageId: 'growth-ops',
    stage: 'ad-copy',
    kind: 'compliance-block',
    reason: '命中禁用词：最有效',
  });
  assert.equal(compliance.action, 'blocked');
  assert.equal(compliance.source, 'validator');
  assert.equal(compliance.riskLevel, 'L3');
  assert.equal(compliance.before, null);
  assert.equal(compliance.after, null);

  assert.throws(() => normalizeFeedbackEntry({ kind: 'unknown-kind' }), /无效的反馈类型/);
  assert.throws(() => normalizeFeedbackEntry({ kind: 'approval-reject', riskLevel: 'L9' }), /无效的风险等级/);
  assert.throws(() => normalizeFeedbackEntry({ kind: 'approval-reject', source: 'email' }), /无效的反馈来源/);
  assert.throws(() => normalizeFeedbackEntry({ kind: 'approval-reject', at: 'not-a-date' }), /无效的时间戳/);
});

test('appendEvalFeedback writes atomically with 0o600 permissions and handles concurrent writes', async () => {
  await withTempDir(async (dir) => {
    const file = DEFAULT_FEEDBACK_PATH(dir);
    // Pre-create with looser permissions to verify hardening to 0o600
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, '', { mode: 0o644 });
    await chmod(file, 0o644);

    const writes = Array.from({ length: 20 }, (_, i) =>
      appendEvalFeedback(dir, {
        projectId: i % 2 === 0 ? 'proj-even' : 'proj-odd',
        packageId: 'growth-ops',
        stage: `step-${i}`,
        kind: i % 3 === 0 ? 'approval-reject' : 'approval-modify',
        riskLevel: 'L3',
        before: { daily_budget: 100 },
        after: i % 3 === 0 ? null : { daily_budget: 200 + i * 10 },
        reason: `第 ${i} 次测试原因`,
        actor: '运营负责人',
        source: 'feishu-card',
      }),
    );

    const results = await Promise.all(writes);
    assert.equal(results.length, 20);

    const fileStat = await stat(file);
    assert.equal(fileStat.mode & 0o777, 0o600);

    const rawLines = (await readFile(file, 'utf8')).trim().split('\n');
    assert.equal(rawLines.length, 20);
    for (const line of rawLines) {
      const parsed = JSON.parse(line);
      assert.equal(parsed.packageId, 'growth-ops');
    }

    const all = await readEvalFeedback(dir);
    assert.equal(all.length, 20);

    const evenOnly = await readEvalFeedback(dir, { projectId: 'proj-even' });
    assert.equal(evenOnly.length, 10);
    assert.ok(evenOnly.every((row) => row.projectId === 'proj-even'));

    const tail5 = await readEvalFeedback(dir, { limit: 5 });
    assert.equal(tail5.length, 5);
    assert.equal(tail5[0].id, all[0].id);
  });
});

test('approval feedback uses checkpointId to deduplicate concurrent and crash-retry appends', async () => {
  await withTempDir(async dir => {
    const entry = {
      projectId: 'proj-01', packageId: 'growth-ops', stage: 'scale-budget',
      kind: 'approval-modify', checkpointId: 'checkpoint-01', approvalId: 'approval-01',
      riskLevel: 'L3', before: { daily_budget: 100 }, after: { daily_budget: 500 },
      reason: '先试点', actor: '负责人', source: 'feishu-card',
    };
    const concurrent = await Promise.all(Array.from({ length: 5 }, () => appendEvalFeedback(dir, entry)));
    assert.equal(new Set(concurrent.map(row => row.id)).size, 1);
    const retry = await appendEvalFeedback(dir, entry);
    assert.equal(retry.id, concurrent[0].id);
    assert.equal((await readEvalFeedback(dir)).length, 1);
    await assert.rejects(appendEvalFeedback(dir, { ...entry, kind: 'approval-approve' }), /已有不同决定/);
    await assert.rejects(appendEvalFeedback(dir, { ...entry, after: { daily_budget: 700 } }), /已有不同决定/);
    assert.equal((await readEvalFeedback(dir)).length, 1);
  });
});

test('readEvalFeedback returns [] if missing, ignores blank/malformed lines, and filters cleanly', async () => {
  await withTempDir(async (dir) => {
    assert.deepEqual(await readEvalFeedback(dir), []);

    const customFile = path.join(dir, 'custom-feedback.jsonl');
    const e1 = await appendEvalFeedback(customFile, {
      projectId: 'p1',
      packageId: 'pkg-a',
      stage: 's1',
      kind: 'approval-approve',
      riskLevel: 'L1',
      before: { budget: 100 },
      after: { budget: 200 },
      source: 'workbench',
    });

    // Inject blank lines, malformed JSON, and a non-object JSON literal
    const existing = await readFile(customFile, 'utf8');
    await writeFile(
      customFile,
      `\n${existing}\n{broken json line\n"just-a-string"\n[1,2,3]\n   \n`,
      { mode: 0o600 },
    );

    const e2 = await appendEvalFeedback(customFile, {
      projectId: 'p2',
      packageId: 'pkg-b',
      stage: 's2',
      kind: 'compliance-block',
      riskLevel: 'L2',
      reason: '绝对化用语拦截',
      source: 'validator',
    });
    const e3 = await appendEvalFeedback(customFile, {
      projectId: 'p1',
      packageId: 'pkg-a',
      stage: 's3',
      kind: 'approval-reject',
      riskLevel: 'L3',
      before: { budget: 200 },
      after: null,
      reason: '预算偏高',
      source: 'feishu-card',
    });

    // Reverse-chronological default
    const desc = await readEvalFeedback(customFile);
    assert.deepEqual(
      desc.map((r) => r.id),
      [e3.id, e2.id, e1.id],
    );

    // Chronological tail
    const ascTail = await readEvalFeedback(customFile, { reverse: false, limit: 2 });
    assert.deepEqual(
      ascTail.map((r) => r.id),
      [e2.id, e3.id],
    );

    // Filtered by packageId + kind
    const filtered = await readEvalFeedback(customFile, {
      packageId: 'pkg-a',
      kind: 'approval-reject',
    });
    assert.equal(filtered.length, 1);
    assert.equal(filtered[0].id, e3.id);

    // Array kind filter
    const multiKind = await readEvalFeedback(customFile, {
      kind: ['compliance-block', 'approval-approve'],
    });
    assert.equal(multiKind.length, 2);
  });
});

test('appendEvalFeedback and readEvalFeedback reject symlink targets', async () => {
  await withTempDir(async (dir) => {
    const outside = path.join(dir, 'outside.txt');
    await writeFile(outside, 'original-content', 'utf8');
    const dataDir = path.join(dir, 'data');
    await mkdir(dataDir, { recursive: true });
    await symlink(outside, path.join(dataDir, 'eval-feedback.jsonl'));

    await assert.rejects(
      appendEvalFeedback(dir, {
        projectId: 'p1',
        kind: 'approval-reject',
        reason: 'symlink test',
      }),
      /软链接/,
    );
    await assert.rejects(readEvalFeedback(dir), /软链接/);
    assert.equal(await readFile(outside, 'utf8'), 'original-content');
  });
});
