import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  DEFAULT_REJECT_REASONS,
  buildApprovalCard,
  parseApprovalAction,
  validateApprovalParamDiff,
} from '../src/packages/approval-card.mjs';
import {
  appendEvalFeedback,
  readEvalFeedback,
} from '../src/packages/eval-feedback.mjs';
import { cardView } from '../src/workbench/recorder.mjs';

function collectElements(elements, out = []) {
  for (const el of elements ?? []) {
    out.push(el);
    if (el.elements) collectElements(el.elements, out);
    if (el.columns) collectElements(el.columns, out);
  }
  return out;
}

const BASE_NOW = Date.parse('2026-12-08T10:00:00.000Z');
const BASE_SPEC = {
  projectId: 'proj-growth-01',
  packageId: 'growth-ops',
  nodeId: 'scale_budget_gate',
  approvalId: 'apr-001',
  checkpointId: 'chk-001',
  title: '抖音放量扩预算审批',
  riskLevel: 'L3',
  triggerEvidence: [
    '24h 实测 CPL 24.8 元（低于阈值 30 元）',
    '前 3 秒完播率 44.2%，有效线索 38 条',
  ],
  paramDiff: {
    field: 'daily_budget',
    label: '单计划日预算',
    before: 100,
    after: 1000,
    unit: '元',
    min: 100,
    max: 1500,
  },
  impactScope: '10 家试点门店 / 单计划预算 100→1000 元',
  stopLossRule: 'CPL 涨超 35 元自动熔断暂停',
  rollbackPlan: '一键暂停新增计划并恢复原 100 元测试基线',
  expiresAt: '2026-12-08T22:00:00.000Z',
  previewUrl: 'http://127.0.0.1:4871/p/proj-growth-01/preview',
  now: BASE_NOW,
};

test('paramDiff validator and action parser reject ambiguous fields and unsafe numeric bounds', () => {
  const invalidDiffs = [
    [{ before: 100, after: 1000 }, { field: 'store_count', before: 1, after: 10, editable: true }],
    [{ field: 'daily_budget', before: 100, after: 1000, editable: true }, { field: 'store_count', before: 1, after: 10, editable: true }],
    [{ before: 100, after: 1000 }],
    { field: 'daily_budget', before: 100, after: 1000, min: '500' },
    { field: 'daily_budget', before: 100, after: 1000, max: '1500' },
    { field: 'daily_budget', before: 100, after: 1000, min: NaN },
    { field: 'daily_budget', before: 100, after: 1000, max: Infinity },
    { field: 'daily_budget', before: 100, after: 1000, min: 900, max: 500 },
    { field: 'daily_budget', before: 100, after: { wrong_field: 1000 } },
  ];
  for (const paramDiff of invalidDiffs) {
    assert.throws(() => validateApprovalParamDiff(paramDiff), /审批参数/);
    const parsed = parseApprovalAction({
      value: { action: 'package_modify', approvalId: BASE_SPEC.approvalId, projectId: BASE_SPEC.projectId },
      formValue: { modified_value: '500' },
      cardSpec: { ...BASE_SPEC, paramDiff },
      now: BASE_NOW,
    });
    assert.equal(parsed.ok, false);
    assert.equal(parsed.code, 'INVALID_PARAM_DIFF');
    assert.match(parsed.message, /审批参数/);
  }
  assert.equal(validateApprovalParamDiff([{
    field: 'daily_budget', before: 100, after: 1000, min: 100, max: 1500,
  }]).targetField, 'daily_budget');
});

test('buildApprovalCard renders Feishu Card 2.0 with all 4 mandatory HITL elements and form actions', () => {
  const card = buildApprovalCard(BASE_SPEC);

  assert.equal(card.schema, '2.0');
  assert.equal(card.config.wide_screen_mode, true);
  assert.equal(card.config.update_multi, true);
  assert.equal(card.header.template, 'red');
  assert.equal(card.header.title.content, '[L3] 抖音放量扩预算审批');

  const all = collectElements(card.body.elements);
  const fullText = all
    .filter((el) => el.tag === 'markdown')
    .map((el) => el.content)
    .join('\n');

  // All 4 mandatory sections + countdown + preview link
  assert.match(fullText, /1\. 触发依据/);
  assert.match(fullText, /24h 实测 CPL 24\.8 元/);
  assert.match(fullText, /2\. 参数变更 Diff/);
  assert.match(fullText, /单计划日预算：100 元 → \*\*1000 元\*\*/);
  assert.match(fullText, /10 家试点门店/);
  assert.match(fullText, /3\. 风险与止损线/);
  assert.match(fullText, /CPL 涨超 35 元自动熔断暂停/);
  assert.match(fullText, /4\. 一键回滚方式/);
  assert.match(fullText, /一键暂停新增计划并恢复原 100 元测试基线/);
  assert.match(fullText, /剩余 约 12 小时/);
  assert.match(fullText, /http:\/\/127\.0\.0\.1:4871\/p\/proj-growth-01\/preview/);

  // Form container, inputs, select_static, and 3 submit buttons
  const form = all.find((el) => el.tag === 'form');
  assert.ok(form);
  assert.equal(form.name, 'approval_form');

  const inputs = all.filter((el) => el.tag === 'input');
  assert.deepEqual(
    inputs.map((i) => i.name),
    ['modified_value', 'feedback_note'],
  );

  const select = all.find((el) => el.tag === 'select_static');
  assert.ok(select);
  assert.equal(select.name, 'reject_reason');
  assert.deepEqual(
    select.options.map((o) => o.value),
    [...DEFAULT_REJECT_REASONS],
  );

  const buttons = all.filter((el) => el.tag === 'button');
  assert.equal(buttons.length, 3);
  assert.deepEqual(
    buttons.map((b) => [b.text.content, b.type, b.form_action_type, b.behaviors[0].value.action]),
    [
      ['批准执行', 'primary', 'submit', 'package_confirm'],
      ['改参执行', 'default', 'submit', 'package_modify'],
      ['驳回并记录原因', 'danger', 'submit', 'package_reject'],
    ],
  );

  for (const btn of buttons) {
    const cbVal = btn.behaviors[0].value;
    assert.equal(cbVal.projectId, 'proj-growth-01');
    assert.equal(cbVal.packageId, 'growth-ops');
    assert.equal(cbVal.nodeId, 'scale_budget_gate');
    assert.equal(cbVal.approvalId, 'apr-001');
    assert.equal(cbVal.checkpointId, 'chk-001');
    assert.equal(cbVal.riskLevel, 'L3');
    assert.equal(cbVal.expiresAt, '2026-12-08T22:00:00.000Z');
  }

  // Compatible with workbench recorder cardView
  const view = cardView(card);
  assert.equal(view.title, '[L3] 抖音放量扩预算审批');
  assert.equal(view.buttons.length, 3);
  assert.equal(view.buttons[0].value.action, 'package_confirm');
});

test('buildApprovalCard defaults expiresAt to +12h and strips unsafe previewUrl schemes', () => {
  const card = buildApprovalCard({
    projectId: 'p1',
    title: '低风险发布',
    riskLevel: 'L1',
    previewUrl: 'javascript:alert(1)',
    now: BASE_NOW,
  });

  assert.equal(card.header.template, 'blue');
  const serialized = JSON.stringify(card);
  assert.doesNotMatch(serialized, /javascript:/i);
  assert.match(serialized, /2026-12-08T22:00:00\.000Z/);
});

test('buildApprovalCard renders read-only settled card without form or active submit buttons', () => {
  for (const status of ['approved', 'modified', 'rejected', 'expired']) {
    const card = buildApprovalCard({
      ...BASE_SPEC,
      status,
      settledBy: '王经理',
      settledReason: status === 'rejected' ? '预算偏高' : '确认可控',
      settledValue: status === 'modified' ? { daily_budget: 500 } : undefined,
    });

    assert.equal(card.schema, '2.0');
    const all = collectElements(card.body.elements);
    assert.equal(all.some((el) => el.tag === 'form'), false);
    assert.equal(all.some((el) => el.tag === 'input'), false);
    assert.equal(all.some((el) => el.tag === 'select_static'), false);
    assert.equal(all.some((el) => el.tag === 'button'), false);

    const text = all.filter((el) => el.tag === 'markdown').map((el) => el.content).join('\n');
    assert.match(text, /只读存档状态/);
    assert.match(text, /王经理/);
    // All 4 review sections still preserved for auditability
    assert.match(text, /1\. 触发依据/);
    assert.match(text, /4\. 一键回滚方式/);
  }
});

test('parseApprovalAction enforces EXPIRED guard first', () => {
  const card = buildApprovalCard(BASE_SPEC);
  const approveValue = collectElements(card.body.elements).find(
    (el) => el.tag === 'button' && el.behaviors?.[0]?.value?.action === 'package_confirm',
  ).behaviors[0].value;

  const expiredRes = parseApprovalAction({
    value: approveValue,
    formValue: {},
    cardSpec: BASE_SPEC,
    now: Date.parse('2026-12-08T22:00:00.001Z'),
  });

  assert.equal(expiredRes.ok, false);
  assert.equal(expiredRes.expired, true);
  assert.equal(expiredRes.code, 'EXPIRED');
  assert.equal(expiredRes.message, '该审批单已过期，请重新触发生成最新审批卡');
});

test('parseApprovalAction validates package_confirm, package_modify, and package_reject', () => {
  const card = buildApprovalCard(BASE_SPEC);
  const buttons = collectElements(card.body.elements).filter((el) => el.tag === 'button');
  const confirmVal = buttons[0].behaviors[0].value;
  const modifyVal = buttons[1].behaviors[0].value;
  const rejectVal = buttons[2].behaviors[0].value;
  const activeNow = Date.parse('2026-12-08T12:00:00.000Z');

  // 1. Approve
  const approved = parseApprovalAction({
    value: confirmVal,
    formValue: {},
    cardSpec: BASE_SPEC,
    now: activeNow,
  });
  assert.equal(approved.ok, true);
  assert.equal(approved.action, 'approve');
  assert.equal(approved.before, 100);
  assert.equal(approved.after, 1000);
  assert.equal(approved.reason, '');

  // 2. Modify — valid numeric override within [100, 1500]
  const modified = parseApprovalAction({
    value: modifyVal,
    formValue: { modified_value: '500', feedback_note: '先放 500 观察 24h' },
    cardSpec: BASE_SPEC,
    now: activeNow,
  });
  assert.equal(modified.ok, true);
  assert.equal(modified.action, 'modify');
  assert.equal(modified.before, 100);
  assert.deepEqual(modified.after, { daily_budget: 500 });
  assert.equal(modified.modifiedValue, 500);
  assert.equal(modified.reason, '先放 500 观察 24h');

  // 2b. Modify — invalid inputs (empty, NaN, negative, below min, above max)
  for (const [badVal, expectedCode] of [
    ['', 'MISSING_MODIFIED_VALUE'],
    ['NaN', 'INVALID_NUMBER'],
    ['五百', 'INVALID_NUMBER'],
    ['500元', 'INVALID_NUMBER'],
    ['Infinity', 'INVALID_NUMBER'],
    ['-100', 'NEGATIVE_VALUE'],
    ['50', 'OUT_OF_RANGE'],
    ['2000', 'OUT_OF_RANGE'],
  ]) {
    const res = parseApprovalAction({
      value: modifyVal,
      formValue: { modified_value: badVal },
      cardSpec: BASE_SPEC,
      now: activeNow,
    });
    assert.equal(res.ok, false, `expected ${badVal} to fail`);
    assert.equal(res.expired, false);
    assert.equal(res.code, expectedCode, `expected ${badVal} -> ${expectedCode}`);
  }

  // 3. Reject — preset reason + free-text note
  const rejected = parseApprovalAction({
    value: rejectVal,
    formValue: { reject_reason: '预算偏高', feedback_note: '等周末自然流量数据出来再放量' },
    cardSpec: BASE_SPEC,
    now: activeNow,
  });
  assert.equal(rejected.ok, true);
  assert.equal(rejected.action, 'reject');
  assert.equal(rejected.before, 100);
  assert.equal(rejected.after, null);
  assert.equal(rejected.reason, '预算偏高：等周末自然流量数据出来再放量');

  // 3b. Reject — preset reason only
  const rejectedPresetOnly = parseApprovalAction({
    value: rejectVal,
    formValue: { reject_reason: '合规或品牌口径风险' },
    cardSpec: BASE_SPEC,
    now: activeNow,
  });
  assert.equal(rejectedPresetOnly.ok, true);
  assert.equal(rejectedPresetOnly.reason, '合规或品牌口径风险');

  // 3c. Reject — missing both reason and note
  const rejectedEmpty = parseApprovalAction({
    value: rejectVal,
    formValue: {},
    cardSpec: BASE_SPEC,
    now: activeNow,
  });
  assert.equal(rejectedEmpty.ok, false);
  assert.equal(rejectedEmpty.code, 'MISSING_REJECT_REASON');
});

test('parseApprovalAction supports array paramDiff and guards settled/mismatched cards', () => {
  const arraySpec = {
    ...BASE_SPEC,
    paramDiff: [
      { field: 'store_count', label: '试点门店数', before: 3, after: 10, unit: '家', editable: false },
      { field: 'daily_budget', label: '单计划日预算', before: 100, after: 1000, unit: '元', editable: true, min: 100, max: 1200 },
    ],
  };

  const card = buildApprovalCard(arraySpec);
  const modifyVal = collectElements(card.body.elements).find(
    (el) => el.tag === 'button' && el.behaviors?.[0]?.value?.action === 'package_modify',
  ).behaviors[0].value;

  const res = parseApprovalAction({
    value: modifyVal,
    formValue: { modified_value: '600' },
    cardSpec: arraySpec,
    now: BASE_NOW + 60_000,
  });
  assert.equal(res.ok, true);
  assert.deepEqual(res.before, { store_count: 3, daily_budget: 100 });
  assert.deepEqual(res.after, { store_count: 10, daily_budget: 600 });

  // Settled card guard
  const settled = parseApprovalAction({
    value: modifyVal,
    formValue: { modified_value: '600' },
    cardSpec: { ...arraySpec, status: 'approved' },
    now: BASE_NOW + 60_000,
  });
  assert.equal(settled.ok, false);
  assert.equal(settled.code, 'ALREADY_SETTLED');

  // Mismatched approvalId guard
  const mismatch = parseApprovalAction({
    value: { ...modifyVal, approvalId: 'apr-other' },
    formValue: { modified_value: '600' },
    cardSpec: arraySpec,
    now: BASE_NOW + 60_000,
  });
  assert.equal(mismatch.ok, false);
  assert.equal(mismatch.code, 'APPROVAL_MISMATCH');
});

test('approval-card integrates cleanly with eval-feedback logger', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'approval-eval-int-'));
  try {
    const card = buildApprovalCard(BASE_SPEC);
    const buttons = collectElements(card.body.elements).filter((el) => el.tag === 'button');
    const modifyVal = buttons[1].behaviors[0].value;
    const rejectVal = buttons[2].behaviors[0].value;

    const modParsed = parseApprovalAction({
      value: modifyVal,
      formValue: { modified_value: '500', feedback_note: '先保守放量' },
      cardSpec: BASE_SPEC,
      now: BASE_NOW + 30_000,
    });
    assert.equal(modParsed.ok, true);

    await appendEvalFeedback(dir, {
      projectId: modParsed.projectId,
      packageId: modParsed.packageId,
      stage: modParsed.nodeId,
      kind: modParsed.kind,
      riskLevel: modParsed.riskLevel,
      action: modParsed.action,
      before: modParsed.before,
      after: modParsed.after,
      reason: modParsed.reason,
      actor: 'ou_1234567890abcdef',
      source: 'feishu-card',
      approvalId: modParsed.approvalId,
      checkpointId: modParsed.checkpointId,
    });

    const rejParsed = parseApprovalAction({
      value: rejectVal,
      formValue: { reject_reason: '暂不放量' },
      cardSpec: BASE_SPEC,
      now: BASE_NOW + 60_000,
    });
    assert.equal(rejParsed.ok, true);

    await appendEvalFeedback(dir, {
      projectId: rejParsed.projectId,
      packageId: rejParsed.packageId,
      stage: rejParsed.nodeId,
      kind: rejParsed.kind,
      riskLevel: rejParsed.riskLevel,
      action: rejParsed.action,
      before: rejParsed.before,
      after: rejParsed.after,
      reason: rejParsed.reason,
      actor: '运营主管',
      source: 'feishu-card',
    });

    const rows = await readEvalFeedback(dir, { projectId: 'proj-growth-01' });
    assert.equal(rows.length, 2);
    assert.equal(rows[0].kind, 'approval-reject');
    assert.equal(rows[0].after, null);
    assert.equal(rows[1].kind, 'approval-modify');
    assert.deepEqual(rows[1].before, { value: 100 });
    assert.deepEqual(rows[1].after, { daily_budget: 500 });
    assert.equal(rows[1].actor, '[REDACTED]');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
