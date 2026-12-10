import { plainText } from '../presentation.mjs';

export const RISK_LEVELS = Object.freeze(['L0', 'L1', 'L2', 'L3']);

export const APPROVAL_STATUSES = Object.freeze([
  'waiting',
  'approved',
  'modified',
  'rejected',
  'expired',
]);

export const DEFAULT_REJECT_REASONS = Object.freeze([
  '预算偏高',
  '素材或钩子未达预期',
  '门店/人群范围需收窄',
  '合规或品牌口径风险',
  '暂不放量',
]);

const DEFAULT_TTL_MS = 12 * 60 * 60 * 1000;

const RISK_META = Object.freeze({
  L0: { label: 'L0 · 只读提示', template: 'green' },
  L1: { label: 'L1 · 低风险确认', template: 'blue' },
  L2: { label: 'L2 · 中风险变更', template: 'orange' },
  L3: { label: 'L3 · 高风险审批', template: 'red' },
});

const STATUS_META = Object.freeze({
  waiting: { label: '待审批', badge: '⏳ 待人工审批', template: null },
  approved: { label: '已批准执行', badge: '✅ 已批准执行', template: 'green' },
  modified: { label: '已改参执行', badge: '✏️ 已改参执行', template: 'blue' },
  rejected: { label: '已驳回', badge: '⛔ 已驳回并记录原因', template: 'grey' },
  expired: { label: '已过期', badge: '⏱️ 审批单已过期失效', template: 'grey' },
});

const NUMERIC_RE = /^[+-]?(?:\d+\.?\d*|\.\d+)$/;

function escapeMd(value) {
  return plainText(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function normalizeRiskLevel(value = 'L3') {
  const level = String(value ?? 'L3').trim().toUpperCase();
  if (!RISK_LEVELS.includes(level)) {
    throw new Error(`无效的风险等级 riskLevel：${String(value)}`);
  }
  return level;
}

function normalizeStatus(value = 'waiting') {
  const status = String(value ?? 'waiting').trim().toLowerCase();
  if (!APPROVAL_STATUSES.includes(status)) {
    throw new Error(`无效的审批状态 status：${String(value)}`);
  }
  return status;
}

function resolveNowMs(now) {
  if (now === undefined || now === null) return Date.now();
  if (now instanceof Date) return now.getTime();
  if (typeof now === 'number' && Number.isFinite(now)) return now;
  const parsed = Date.parse(String(now));
  return Number.isFinite(parsed) ? parsed : Date.now();
}

function resolveExpiresAt(expiresAt, nowMs) {
  if (expiresAt === undefined || expiresAt === null || expiresAt === '') {
    return new Date(nowMs + DEFAULT_TTL_MS).toISOString();
  }
  const ms = expiresAt instanceof Date ? expiresAt.getTime() : Date.parse(String(expiresAt));
  if (!Number.isFinite(ms)) {
    throw new Error(`无效的过期时间 expiresAt：${String(expiresAt)}`);
  }
  return new Date(ms).toISOString();
}

function safeHttpUrl(url) {
  if (typeof url !== 'string' || !url.trim()) return null;
  try {
    const parsed = new URL(url.trim());
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

function formatScalarOrObj(val, unit = '') {
  if (val === undefined || val === null) return '—';
  if (typeof val === 'object') {
    const pairs = Object.entries(val).map(([k, v]) => `${k}=${v}`);
    return pairs.length ? pairs.join(', ') : '{}';
  }
  const suffix = unit ? ` ${unit}` : '';
  return `${val}${suffix}`;
}

function normalizeDiffItems(paramDiff) {
  if (!paramDiff) return [];
  if (Array.isArray(paramDiff)) {
    return paramDiff.filter((item) => item && typeof item === 'object');
  }
  if (typeof paramDiff === 'object') {
    return [paramDiff];
  }
  return [];
}

function formatCountdown(expiresAtIso, nowMs) {
  const expiresMs = Date.parse(expiresAtIso);
  const diffMs = expiresMs - nowMs;
  if (!Number.isFinite(diffMs) || diffMs <= 0) {
    return `已于 ${expiresAtIso} 过期（请重新触发生成最新审批卡）`;
  }
  const totalMinutes = Math.ceil(diffMs / 60_000);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  const remaining =
    hours > 0
      ? minutes > 0
        ? `约 ${hours} 小时 ${minutes} 分钟`
        : `约 ${hours} 小时`
      : `约 ${minutes} 分钟`;
  return `剩余 ${remaining}（截止 ${expiresAtIso}，超时自动失效）`;
}

function formatEvidence(triggerEvidence) {
  if (Array.isArray(triggerEvidence)) {
    const lines = triggerEvidence.map((item) => escapeMd(item)).filter(Boolean);
    if (lines.length) return lines.map((line) => `• ${line}`).join('\n');
  } else if (typeof triggerEvidence === 'string' && triggerEvidence.trim()) {
    return escapeMd(triggerEvidence);
  }
  return '暂无补充实测依据';
}

function formatParamDiffSection(paramDiff, impactScope) {
  const items = normalizeDiffItems(paramDiff);
  const lines = [];
  for (const item of items) {
    const label = escapeMd(item.label || item.field || '变更参数');
    const unit = item.unit ? escapeMd(item.unit) : '';
    const beforeText = escapeMd(formatScalarOrObj(item.before, unit));
    const afterText = escapeMd(formatScalarOrObj(item.after, unit));
    const bounds = [];
    if (item.min !== undefined) bounds.push(`下限 ${item.min}${unit}`);
    if (item.max !== undefined) bounds.push(`上限 ${item.max}${unit}`);
    const rangeHint = bounds.length ? `（可调范围：${bounds.join(' ～ ')}）` : '';
    lines.push(`• ${label}：${beforeText} → **${afterText}**${rangeHint}`);
  }
  if (!lines.length) {
    lines.push('• 参数变更：按当前执行方案生效');
  }
  if (impactScope && String(impactScope).trim()) {
    lines.push(`• 影响范围：${escapeMd(impactScope)}`);
  }
  return lines.join('\n');
}

function findPrimaryEditableItem(paramDiff) {
  const items = normalizeDiffItems(paramDiff);
  if (!items.length) return null;
  return (
    items.find((item) => item.editable === true) ??
    items.find((item) => item.editable !== false) ??
    items[0]
  );
}

const validField = value => typeof value === 'string' && value.trim() === value &&
  value.length > 0 && !['__proto__', 'prototype', 'constructor'].includes(value);

export function validateApprovalParamDiff(paramDiff) {
  const isArray = Array.isArray(paramDiff);
  const items = isArray ? paramDiff : [paramDiff];
  if (!items.length || items.some(item => !item || typeof item !== 'object' || Array.isArray(item)))
    throw Error('审批参数变更必须是非空对象或对象数组');
  const fields = new Set();
  for (const [index, item] of items.entries()) {
    if (item.editable !== undefined && typeof item.editable !== 'boolean')
      throw Error(`审批参数第 ${index + 1} 项的 editable 必须是布尔值`);
    if ((isArray || item.field !== undefined) && !validField(item.field))
      throw Error(`审批参数第 ${index + 1} 项缺少有效 field`);
    if (item.field) {
      if (fields.has(item.field)) throw Error(`审批参数 field 重复：${item.field}`);
      fields.add(item.field);
    }
    if (item.after === undefined || Array.isArray(item.after))
      throw Error(`审批参数第 ${index + 1} 项缺少有效 after`);
    for (const bound of ['min', 'max'])
      if (item[bound] !== undefined &&
          (typeof item[bound] !== 'number' || !Number.isFinite(item[bound])))
        throw Error(`审批参数第 ${index + 1} 项的 ${bound} 必须是有限数字`);
    if (item.min !== undefined && item.max !== undefined && item.min > item.max)
      throw Error(`审批参数第 ${index + 1} 项的 min 不能大于 max`);
  }
  let primary;
  if (isArray) {
    const editable = items.filter(item => item.editable === true);
    if (editable.length > 1 || (items.length > 1 && editable.length !== 1) ||
        (items.length === 1 && items[0].editable === false))
      throw Error('审批参数数组必须有唯一可修改的目标 field');
    primary = editable[0] || items[0];
  } else {
    primary = items[0];
    if (primary.editable === false) throw Error('审批参数必须有可修改的目标 field');
  }
  let targetField = primary.field;
  if (!targetField) {
    const after = primary.after;
    if (!after || typeof after !== 'object' || Array.isArray(after) ||
        Object.keys(after).length !== 1 || !validField(Object.keys(after)[0]))
      throw Error('审批参数缺少可确定的目标 field');
    targetField = Object.keys(after)[0];
  }
  if (primary.after && typeof primary.after === 'object' && !Array.isArray(primary.after) &&
      !Object.hasOwn(primary.after, targetField))
    throw Error(`审批参数 after 未包含目标 field：${targetField}`);
  return { primary, targetField, isArray };
}

function buildModifyPlaceholder(primary) {
  if (!primary) return '改参执行（输入修改后的目标参数值）';
  const unit = primary.unit ? String(primary.unit) : '';
  const sampleBefore =
    typeof primary.before === 'number'
      ? primary.before
      : primary.before && typeof primary.before === 'object' && primary.field
        ? primary.before[primary.field]
        : null;
  const sampleAfter =
    typeof primary.after === 'number'
      ? primary.after
      : primary.after && typeof primary.after === 'object' && primary.field
        ? primary.after[primary.field]
        : null;
  const bounds = [];
  if (primary.min !== undefined) bounds.push(`≥${primary.min}${unit}`);
  if (primary.max !== undefined) bounds.push(`≤${primary.max}${unit}`);
  const boundText = bounds.length ? `，范围 ${bounds.join(' 且 ')}` : '';
  if (typeof sampleBefore === 'number' && typeof sampleAfter === 'number') {
    const midpoint = Math.round((sampleBefore + sampleAfter) / 2);
    return `改参执行（如填 ${midpoint} 替代 ${sampleAfter}${unit}${boundText}）`;
  }
  if (sampleAfter !== null && sampleAfter !== undefined) {
    return `改参执行（替代当前目标值 ${sampleAfter}${unit}${boundText}）`;
  }
  return `改参执行（输入新参数值${boundText}）`;
}

export function buildApprovalCard(spec = {}) {
  if (!spec || typeof spec !== 'object') {
    throw new TypeError('buildApprovalCard 需要传入审批配置对象');
  }

  const nowMs = resolveNowMs(spec.now);
  const riskLevel = normalizeRiskLevel(spec.riskLevel);
  const status = normalizeStatus(spec.status);
  const expiresAt = resolveExpiresAt(spec.expiresAt, nowMs);
  const riskMeta = RISK_META[riskLevel];
  const statusMeta = STATUS_META[status];

  const titleText = plainText(spec.title || '关键执行审批');
  const headerTitle =
    status === 'waiting'
      ? `[${riskLevel}] ${titleText}`
      : `[${riskLevel}] ${titleText} · ${statusMeta.label}`;
  const headerTemplate =
    status === 'waiting' ? riskMeta.template : statusMeta.template;

  const projectId = String(spec.projectId ?? '').trim();
  const packageId = String(spec.packageId ?? '').trim();
  const nodeId = String(spec.nodeId ?? '').trim();
  const approvalId = String(spec.approvalId ?? '').trim();
  const checkpointId = String(spec.checkpointId ?? '').trim();

  const previewUrl = safeHttpUrl(spec.previewUrl);

  const reviewElements = [
    {
      tag: 'markdown',
      content: `**风险等级**：${riskMeta.label}　|　**状态**：${statusMeta.badge}`,
    },
    { tag: 'hr' },
    {
      tag: 'markdown',
      content: `**1. 触发依据**\n${formatEvidence(spec.triggerEvidence)}`,
    },
    {
      tag: 'markdown',
      content: `**2. 参数变更 Diff**\n${formatParamDiffSection(spec.paramDiff, spec.impactScope)}`,
    },
    {
      tag: 'markdown',
      content: `**3. 风险与止损线**\n${escapeMd(spec.stopLossRule || '执行过程中如核心指标触发止损阈值将立即暂停')}`,
    },
    {
      tag: 'markdown',
      content: `**4. 一键回滚方式**\n${escapeMd(spec.rollbackPlan || '立即暂停本次变更并恢复上一版基线配置')}\n<font color='grey'>审批有效期：${escapeMd(formatCountdown(expiresAt, nowMs))}</font>`,
    },
  ];

  const bodyElements = [...reviewElements];

  if (previewUrl) {
    bodyElements.push({
      tag: 'markdown',
      content: `查看完整方案预览：[打开工作台预览](${previewUrl})`,
    });
  }

  if (status === 'waiting') {
    const reasons = (
      Array.isArray(spec.rejectReasons) && spec.rejectReasons.length
        ? spec.rejectReasons
        : DEFAULT_REJECT_REASONS
    )
      .map((item) => plainText(item).slice(0, 120))
      .filter(Boolean);

    const primary = findPrimaryEditableItem(spec.paramDiff);
    const callbackValue = (action) => ({
      action,
      projectId,
      packageId,
      nodeId,
      approvalId,
      checkpointId,
      riskLevel,
      expiresAt,
      ...(spec.stage ? { stage: String(spec.stage) } : {}),
      ...(spec.cardId ? { cardId: String(spec.cardId) } : {}),
    });

    bodyElements.push({ tag: 'hr' });
    bodyElements.push({
      tag: 'form',
      name: 'approval_form',
      elements: [
        {
          tag: 'input',
          name: 'modified_value',
          label: { tag: 'plain_text', content: '改参执行值（点“改参执行”时填写）' },
          placeholder: {
            tag: 'plain_text',
            content: buildModifyPlaceholder(primary),
          },
        },
        {
          tag: 'select_static',
          name: 'reject_reason',
          required: false,
          placeholder: { tag: 'plain_text', content: '驳回时请选择原因' },
          options: reasons.map((reason) => ({
            text: { tag: 'plain_text', content: reason },
            value: reason,
          })),
        },
        {
          tag: 'input',
          name: 'feedback_note',
          label: { tag: 'plain_text', content: '补充说明 / 审批备注（选填）' },
          placeholder: {
            tag: 'plain_text',
            content: '可填写调参依据或具体驳回说明，将同步记入评测反馈台账',
          },
        },
        {
          tag: 'column_set',
          flex_mode: 'none',
          columns: [
            {
              tag: 'column',
              width: 'weighted',
              weight: 1,
              elements: [
                {
                  tag: 'button',
                  name: 'approve_submit',
                  text: { tag: 'plain_text', content: '批准执行' },
                  type: 'primary',
                  form_action_type: 'submit',
                  behaviors: [
                    { type: 'callback', value: callbackValue('package_confirm') },
                  ],
                },
              ],
            },
            {
              tag: 'column',
              width: 'weighted',
              weight: 1,
              elements: [
                {
                  tag: 'button',
                  name: 'modify_submit',
                  text: { tag: 'plain_text', content: '改参执行' },
                  type: 'default',
                  form_action_type: 'submit',
                  behaviors: [
                    { type: 'callback', value: callbackValue('package_modify') },
                  ],
                },
              ],
            },
            {
              tag: 'column',
              width: 'weighted',
              weight: 1,
              elements: [
                {
                  tag: 'button',
                  name: 'reject_submit',
                  text: { tag: 'plain_text', content: '驳回并记录原因' },
                  type: 'danger',
                  form_action_type: 'submit',
                  behaviors: [
                    { type: 'callback', value: callbackValue('package_reject') },
                  ],
                },
              ],
            },
          ],
        },
      ],
    });
  } else {
    const settledLines = [`**审批结论**：${statusMeta.badge}`];
    if (spec.settledBy || spec.actor) {
      settledLines.push(`• 处理人：${escapeMd(spec.settledBy || spec.actor)}`);
    }
    if (spec.settledValue !== undefined && spec.settledValue !== null) {
      settledLines.push(
        `• 最终生效参数：${escapeMd(formatScalarOrObj(spec.settledValue))}`,
      );
    }
    if (spec.settledReason || spec.reason) {
      settledLines.push(
        `• 处理原因：${escapeMd(spec.settledReason || spec.reason)}`,
      );
    }
    settledLines.push(
      "<font color='grey'>该审批单已结单，卡片为只读存档状态，无法重复提交。</font>",
    );
    bodyElements.push({ tag: 'hr' });
    bodyElements.push({
      tag: 'markdown',
      content: settledLines.join('\n'),
    });
  }

  return {
    schema: '2.0',
    config: { wide_screen_mode: true, update_multi: true },
    header: {
      template: headerTemplate,
      title: { tag: 'plain_text', content: headerTitle },
    },
    body: {
      elements: bodyElements,
    },
  };
}

function extractBeforeAfter(paramDiff) {
  if (!paramDiff) {
    return { before: null, after: null, primary: null, isArray: false };
  }
  if (Array.isArray(paramDiff)) {
    const before = {};
    const after = {};
    paramDiff.forEach((item, index) => {
      if (!item || typeof item !== 'object') return;
      const key = item.field || item.label || `param_${index}`;
      before[key] = item.before ?? null;
      after[key] = item.after ?? null;
    });
    return {
      before,
      after,
      primary: findPrimaryEditableItem(paramDiff),
      isArray: true,
    };
  }
  return {
    before:
      paramDiff.before && typeof paramDiff.before === 'object'
        ? structuredClone(paramDiff.before)
        : (paramDiff.before ?? null),
    after:
      paramDiff.after && typeof paramDiff.after === 'object'
        ? structuredClone(paramDiff.after)
        : (paramDiff.after ?? null),
    primary: paramDiff,
    isArray: false,
  };
}

function getBaselineValue(primary, targetField) {
  if (!primary) return undefined;
  if (primary.after !== undefined && primary.after !== null) {
    if (typeof primary.after === 'object' && targetField in primary.after) {
      return primary.after[targetField];
    }
    return primary.after;
  }
  if (primary.before !== undefined && primary.before !== null) {
    if (typeof primary.before === 'object' && targetField in primary.before) {
      return primary.before[targetField];
    }
    return primary.before;
  }
  return undefined;
}

export function parseApprovalAction({
  value = {},
  formValue = {},
  cardSpec = {},
  now = Date.now(),
} = {}) {
  const nowMs = resolveNowMs(now);
  const expiresAt = cardSpec?.expiresAt ?? value?.expiresAt;

  if (expiresAt !== undefined && expiresAt !== null && expiresAt !== '') {
    const expiresMs = Date.parse(String(expiresAt));
    if (!Number.isFinite(expiresMs)) {
      return {
        ok: false,
        expired: false,
        code: 'INVALID_EXPIRY',
        message: '审批单过期时间格式无效',
      };
    }
    if (nowMs > expiresMs) {
      return {
        ok: false,
        expired: true,
        code: 'EXPIRED',
        action: 'expired',
        message: '该审批单已过期，请重新触发生成最新审批卡',
      };
    }
  }

  if (cardSpec?.status && cardSpec.status !== 'waiting') {
    if (cardSpec.status === 'expired') {
      return {
        ok: false,
        expired: true,
        code: 'EXPIRED',
        action: 'expired',
        message: '该审批单已过期，请重新触发生成最新审批卡',
      };
    }
    return {
      ok: false,
      expired: false,
      code: 'ALREADY_SETTLED',
      message: '该审批单已处理，请勿重复提交',
    };
  }

  if (
    value?.approvalId &&
    cardSpec?.approvalId &&
    value.approvalId !== cardSpec.approvalId
  ) {
    return {
      ok: false,
      expired: false,
      code: 'APPROVAL_MISMATCH',
      message: '审批单编号不匹配，已拒绝本次操作',
    };
  }

  if (
    value?.projectId &&
    cardSpec?.projectId &&
    value.projectId !== cardSpec.projectId
  ) {
    return {
      ok: false,
      expired: false,
      code: 'PROJECT_MISMATCH',
      message: '审批单所属项目不匹配，已拒绝本次操作',
    };
  }

  let riskLevel;
  try {
    riskLevel = normalizeRiskLevel(value?.riskLevel ?? cardSpec?.riskLevel ?? 'L3');
  } catch {
    return {
      ok: false,
      expired: false,
      code: 'INVALID_RISK_LEVEL',
      message: `无效的风险等级：${String(value?.riskLevel ?? cardSpec?.riskLevel ?? '')}`,
    };
  }

  const context = {
    projectId: String(value?.projectId ?? cardSpec?.projectId ?? ''),
    packageId: String(value?.packageId ?? cardSpec?.packageId ?? ''),
    nodeId: String(value?.nodeId ?? cardSpec?.nodeId ?? ''),
    approvalId: String(value?.approvalId ?? cardSpec?.approvalId ?? ''),
    checkpointId: String(value?.checkpointId ?? cardSpec?.checkpointId ?? ''),
    riskLevel,
  };

  let validatedDiff;
  try { validatedDiff = validateApprovalParamDiff(cardSpec?.paramDiff); }
  catch (error) {
    return { ok: false, expired: false, code: 'INVALID_PARAM_DIFF', message: error.message };
  }
  const { before, after: confirmAfter, isArray } = extractBeforeAfter(
    cardSpec?.paramDiff,
  );
  const { primary, targetField } = validatedDiff;
  const note = String(
    formValue?.feedback_note ?? formValue?.feedbackNote ?? '',
  ).trim();
  const action = value?.action;

  if (action === 'package_confirm') {
    return {
      ok: true,
      action: 'approve',
      kind: 'approval-approve',
      ...context,
      before,
      after: confirmAfter,
      reason: note,
    };
  }

  if (action === 'package_modify') {
    const rawInput = formValue?.modified_value ?? formValue?.modifiedValue;
    const rawStr = rawInput === undefined || rawInput === null ? '' : String(rawInput).trim();
    if (!rawStr) {
      return {
        ok: false,
        expired: false,
        code: 'MISSING_MODIFIED_VALUE',
        message: '请先填写改参执行值后再提交',
      };
    }

    const baseline = getBaselineValue(primary, targetField);
    const hasBounds = primary?.min !== undefined || primary?.max !== undefined;
    const expectNumeric =
      hasBounds ||
      typeof baseline === 'number' ||
      baseline === undefined ||
      baseline === null;

    let parsedValue;
    if (expectNumeric) {
      if (!NUMERIC_RE.test(rawStr)) {
        return {
          ok: false,
          expired: false,
          code: 'INVALID_NUMBER',
          message: '改参执行值必须为有效数字',
        };
      }
      const num = Number(rawStr);
      if (!Number.isFinite(num)) {
        return {
          ok: false,
          expired: false,
          code: 'INVALID_NUMBER',
          message: '改参执行值必须为有限数字',
        };
      }
      const allowNegative = primary?.min !== undefined && primary.min < 0;
      if (num < 0 && !allowNegative) {
        return {
          ok: false,
          expired: false,
          code: 'NEGATIVE_VALUE',
          message: '改参执行值不能为负数',
        };
      }
      if (primary?.min !== undefined && num < primary.min) {
        return {
          ok: false,
          expired: false,
          code: 'OUT_OF_RANGE',
          message: `改参执行值 ${num} 低于允许下限 ${primary.min}`,
        };
      }
      if (primary?.max !== undefined && num > primary.max) {
        return {
          ok: false,
          expired: false,
          code: 'OUT_OF_RANGE',
          message: `改参执行值 ${num} 超过硬上限 ${primary.max}`,
        };
      }
      parsedValue = num;
    } else {
      parsedValue = rawStr;
    }

    const modifiedObj =
      isArray || (confirmAfter && typeof confirmAfter === 'object' && !Array.isArray(confirmAfter))
        ? { ...structuredClone(confirmAfter || {}), [targetField]: parsedValue }
        : { [targetField]: parsedValue };

    return {
      ok: true,
      action: 'modify',
      kind: 'approval-modify',
      ...context,
      before,
      after: modifiedObj,
      modifiedValue: parsedValue,
      reason: note,
    };
  }

  if (action === 'package_reject') {
    const presetReason = String(
      formValue?.reject_reason ?? formValue?.rejectReason ?? '',
    ).trim();
    const reason =
      presetReason && note
        ? `${presetReason}：${note}`
        : presetReason || note;

    if (!reason) {
      return {
        ok: false,
        expired: false,
        code: 'MISSING_REJECT_REASON',
        message: '驳回时请选择驳回原因或填写补充说明',
      };
    }

    return {
      ok: true,
      action: 'reject',
      kind: 'approval-reject',
      ...context,
      before,
      after: null,
      reason,
    };
  }

  return {
    ok: false,
    expired: false,
    code: 'UNKNOWN_ACTION',
    message: `不支持的审批动作：${String(action ?? '')}`,
  };
}
