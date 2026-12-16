import test from 'node:test';
import assert from 'node:assert/strict';
import { cp, mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateDefinition } from '../src/packages/schema.mjs';
import { initializeWorkspace, roleDefinition, validateOutputs } from '../src/packages/runtime.mjs';
import { installPackage, lockedPackage } from '../src/packages/store.mjs';
import { growthValidators, validateGrowthBlueprint, validateGrowthDiagnosis, validateGrowthQc, validateGrowthVariants } from '../src/packages/growth-validators.mjs';
import { retrieve } from '../src/knowledge/tools.mjs';

const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));

async function fixture(fn) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'growth-validators-'));
  const put = async (file, content) => {
    await mkdir(path.dirname(path.join(dir, file)), { recursive: true });
    await writeFile(path.join(dir, file), typeof content === 'string' ? content : JSON.stringify(content));
  };
  try { return await fn(dir, put); } finally { await rm(dir, { recursive: true, force: true }); }
}

const textOf = result => result.errors.join('\n');
const blueprint = (patch = {}) => ({
  blueprintId: 'bp-store-01',
  track: '门店到店',
  status: 'draft',
  slots: [1, 2, 3, 4].map(slotIndex => ({ slotIndex, durationSec: 3, shotType: '中景', instruction: `镜头${slotIndex}对准门头，拍清招牌和进店动作。` })),
  hookPatterns: ['提问开场', '反差开场'],
  ...patch,
});
const checklist = () => ['# 四镜拍摄清单', ...[1, 2, 3, 4].map(n => `## 镜头 ${n}\n- 拍清第${n}镜的主体和店招`)].join('\n');
const qcSlot = (slotIndex, status, extra = {}) => ({ slotIndex, status, slotType: slotIndex === 2 ? 'highlight' : 'hook', reason: status === 'reject' ? '这一镜虚了，主体没有进画。' : '画面清楚', highlight: { startSec: 0.4, endSec: 2.2 }, ...extra });
const qcReport = (patch = {}) => ({
  consentVerified: true,
  status: 'pass',
  slots: [1, 2, 3, 4].map(index => qcSlot(index, 'pass')),
  ...patch,
});
const seed = (coverFrame, extra = {}) => ({ crop: '1.08', zoom: '1.12', transition: 'cut', lut: 'warm', coverFrame, ...extra });
const variant = (variantId, extra = {}) => ({
  variantId,
  storeName: '杭州湖滨店',
  city: '杭州',
  hookType: '提问',
  hookText: `${variantId}今天到店有什么变化`,
  captionLines: ['今天到店看看', '门口直接进来'],
  ctaText: '到店和店员说一声',
  dedupSeed: seed(variantId),
  ...extra,
});
const preview = (ids, extra = '') => `<!doctype html><html><head><style>.phone{aspect-ratio:9/16;padding:env(safe-area-inset-top)}</style></head><body>${extra}${ids.map(id => `<section class="phone">${id}</section>`).join('')}</body></html>`;
const variantsDoc = (patch = {}, items = ['variant-a', 'variant-b', 'variant-c']) => ({ status: 'ready', variants: items.map(id => variant(id)), ...patch });
const metricsRow = (variantId, patch = {}) => ({ variantId, retention3s: 0.18, completionRate: 0.22, cpl: 35, spend: 30, leads: 0, ...patch });
const diagnosis = (patch = {}, rowPatch = {}) => ({
  action: 'mutate-hook',
  riskLevel: 'L2',
  variantId: 'variant-a',
  budgetDeltaCny: 0,
  variants: [metricsRow('variant-a', rowPatch)],
  ...patch,
});
const approval = (patch = {}) => ({
  riskLevel: 'L3',
  impactScope: '杭州单店加预算',
  triggerEvidence: '24 小时完播和留存都过线，线索成本也在目标内。',
  paramDiff: { before: { budgetCny: 80 }, after: { budgetCny: 280 } },
  stopLossRule: '花费到 200 元仍无线索就停投。',
  rollbackPlan: '停掉新增预算并回到原素材。',
  ...patch,
});

test('schema 接受四个增长验证器，拒绝下划线或大写名称', async () => {
  const manifest = JSON.parse(await readFile(path.join(root, 'examples/team-package/manifest.json'), 'utf8'));
  const base = JSON.parse(await readFile(path.join(root, 'examples/team-package/collaboration/workflow.json'), 'utf8'));
  for (const validator of ['growth-blueprint', 'growth-qc', 'growth-variants', 'growth-diagnosis']) {
    const workflow = structuredClone(base);
    workflow.nodes.find(node => node.id === 'draft').validator = validator;
    assert.equal(validateDefinition(manifest, workflow).workflow.nodes.find(node => node.id === 'draft').validator, validator);
  }
  const workflow = structuredClone(base);
  workflow.nodes.find(node => node.id === 'draft').validator = 'growth_blueprint';
  assert.throws(() => validateDefinition(manifest, workflow));
  assert.deepEqual(Object.keys(growthValidators), ['growth-blueprint', 'growth-qc', 'growth-variants', 'growth-diagnosis']);
});

test('蓝图接受四镜草稿，并拒绝缺文件、镜数不对和占位清单', () => fixture(async (dir, put) => {
  await put('blueprint/blueprint.json', blueprint());
  await put('blueprint/shot-checklist.md', checklist());
  assert.deepEqual(await validateGrowthBlueprint(dir), { ok: true, errors: [] });
  await put('blueprint/blueprint.json', blueprint({ blueprint_id: 'bp-camel', blueprintId: undefined, hook_patterns: ['反差'], hookPatterns: undefined, slots: blueprint().slots.map(slot => ({ ...slot, slotIndex: undefined, index: slot.slotIndex, shotType: undefined, framing: '近景' })) }));
  assert.equal((await validateGrowthBlueprint(dir)).ok, true);
  await put('blueprint/blueprint.json', '{');
  assert.match(textOf(await validateGrowthBlueprint(dir)), /JSON 无法解析/);
  await put('blueprint/blueprint.json', blueprint({ slots: blueprint().slots.slice(0, 3) }));
  assert.match(textOf(await validateGrowthBlueprint(dir)), /必须正好 4 个镜头/);
  await put('blueprint/blueprint.json', blueprint({ slots: blueprint().slots.map(slot => ({ ...slot, durationSec: 0, instruction: 'TODO' })) }));
  const broken = textOf(await validateGrowthBlueprint(dir));
  assert.match(broken, /durationSec/);
  assert.match(broken, /大白话/);
  await put('blueprint/blueprint.json', blueprint());
  await rm(path.join(dir, 'blueprint/shot-checklist.md'));
  assert.match(textOf(await validateGrowthBlueprint(dir)), /shot-checklist\.md：文件不存在/);
  await put('blueprint/shot-checklist.md', '# 清单\n## 镜头 1\n- TODO\n## 镜头 2\n- 拍招牌\n## 镜头 3\n- 拍进店');
  assert.match(textOf(await validateGrowthBlueprint(dir)), /占位条目|没有引用第 4 镜/);
}));

test('质检在肖像授权通过时放行，授权缺失或为假时一律拦截', () => fixture(async (dir, put) => {
  await put('inputs/raw-clip.json', { customer_consent_flag: true });
  await put('qc/qc-report.json', qcReport());
  assert.equal((await validateGrowthQc(dir)).ok, true);
  await put('inputs/raw-clip.json', { customerConsentFlag: true });
  await put('qc/qc-report.json', qcReport({ consentVerified: undefined, customerConsentFlag: true }));
  assert.equal((await validateGrowthQc(dir)).ok, true);
  await rm(path.join(dir, 'inputs/raw-clip.json'));
  assert.equal((await validateGrowthQc(dir)).ok, true);
  await put('inputs/raw-clip.json', { customer_consent_flag: false });
  await put('qc/qc-report.json', qcReport());
  const denied = await validateGrowthQc(dir);
  assert.equal(denied.ok, false);
  assert.match(textOf(denied), /cannot pass QC without portrait authorization/);
  await put('qc/qc-report.json', qcReport({ status: 'blocked' }));
  assert.match(textOf(await validateGrowthQc(dir)), /portrait authorization/);
  await put('inputs/raw-clip.json', { customer_consent_flag: true });
  await put('qc/qc-report.json', qcReport({ consentVerified: false }));
  assert.equal((await validateGrowthQc(dir)).ok, false);
}));

test('质检区分通过、部分退回和全退，并拒绝自相矛盾的状态', () => fixture(async (dir, put) => {
  await put('inputs/raw-clip.json', { customer_consent_flag: true });
  const partial = qcReport({
    status: 'partial-reject',
    slots: [1, 2, 3].map(index => qcSlot(index, 'pass')).concat(qcSlot(4, 'reject', { slotType: 'cta' })),
    rejectedSlots: [4],
    passedSlots: [1, 2, 3],
    reshootInstruction: '只重拍第4镜，把产品和价格牌一起放进画面。',
  });
  await put('qc/qc-report.json', partial);
  assert.deepEqual(await validateGrowthQc(dir), { ok: true, errors: [] });
  await put('qc/qc-report.json', { ...partial, status: 'pass' });
  assert.match(textOf(await validateGrowthQc(dir)), /应为 partial-reject/);
  await put('qc/qc-report.json', { ...partial, passedSlots: [1, 2], reshootInstruction: '重拍第1镜和第4镜。' });
  const mixed = textOf(await validateGrowthQc(dir));
  assert.match(mixed, /passedSlots/);
  assert.match(mixed, /只能点名被退回的镜头/);
  await put('qc/qc-report.json', { ...partial, slots: partial.slots.map(slot => slot.slotIndex === 2 ? { ...slot, highlight: { startSec: 3, endSec: 1 } } : slot) });
  assert.match(textOf(await validateGrowthQc(dir)), /startSec < endSec/);
  await put('qc/qc-report.json', qcReport({
    status: 'blocked',
    slots: [1, 2, 3, 4].map(index => qcSlot(index, 'reject')),
  }));
  assert.equal((await validateGrowthQc(dir)).ok, true);
  await put('qc/qc-report.json', qcReport({ status: 'partial_reject' }));
  assert.match(textOf(await validateGrowthQc(dir)), /应为 pass/);
}));

test('变体要求去重种子唯一、字幕可读，并拦截禁语和外部脚本', () => fixture(async (dir, put) => {
  const ids = ['variant-a', 'variant-b', 'variant-c'];
  await put('creative/variants.json', variantsDoc());
  await put('creative/variants-preview.html', preview(ids));
  assert.equal((await validateGrowthVariants(dir)).ok, true);
  await put('creative/variants.json', variantsDoc({}, ['variant-a', 'variant-b']));
  assert.match(textOf(await validateGrowthVariants(dir)), /至少 3 条/);
  const duplicated = variantsDoc();
  duplicated.variants[1].dedupSeed = seed('variant-a');
  await put('creative/variants.json', duplicated);
  assert.match(textOf(await validateGrowthVariants(dir)), /dedupSeed 重复/);
  const mixedSeed = variantsDoc();
  mixedSeed.variants[2].dedupSeed = 'crop=1.08|zoom=1.12|transition=cut|lut=warm|coverFrame=variant-a';
  await put('creative/variants.json', mixedSeed);
  assert.match(textOf(await validateGrowthVariants(dir)), /dedupSeed 重复/);
  for (const term of ['绝对免费', '降三高', '治百病']) {
    const doc = variantsDoc();
    doc.variants[0].hookText = `这次活动${term}，欢迎到店`;
    await put('creative/variants.json', doc);
    const blocked = textOf(await validateGrowthVariants(dir));
    assert.match(blocked, new RegExp(`变体 variant-a 命中禁语「${term}」`));
    doc.status = 'blocked';
    doc.blockedReasons = ['其他原因'];
    await put('creative/variants.json', doc);
    assert.match(textOf(await validateGrowthVariants(dir)), new RegExp(`未列出禁语「${term}」`));
    doc.blockedReasons = [term];
    await put('creative/variants.json', doc);
    assert.equal((await validateGrowthVariants(dir)).ok, true);
  }
  const longLine = variantsDoc();
  longLine.variants[0].captionLines = ['杭'.repeat(29)];
  await put('creative/variants.json', longLine);
  assert.match(textOf(await validateGrowthVariants(dir)), /单行不能超过 28 字/);
  const threeLines = variantsDoc();
  threeLines.variants[0].captionLines = [{ lines: ['第一行', '第二行', '第三行'] }];
  await put('creative/variants.json', threeLines);
  assert.match(textOf(await validateGrowthVariants(dir)), /每条字幕最多 2 行/);
  await put('creative/variants.json', variantsDoc());
  await put('creative/variants-preview.html', preview(ids, '<script src="https://cdn.example.com/track.js"></script>'));
  assert.match(textOf(await validateGrowthVariants(dir)), /外部地址 https:\/\/cdn\.example\.com\/track\.js/);
  await put('creative/variants-preview.html', preview(ids).replace('</head>', '<link rel="stylesheet" href="//cdn.example.com/a.css"></head>'));
  assert.match(textOf(await validateGrowthVariants(dir)), /外部地址 \/\/cdn\.example\.com\/a\.css/);
  await put('knowledge/compliance-rules.md', '# 禁语\n- 包赚不赔\n');
  await put('creative/variants-preview.html', preview(ids));
  const custom = variantsDoc();
  custom.variants[1].script = '说包赚不赔就会违规';
  await put('creative/variants.json', custom);
  assert.match(textOf(await validateGrowthVariants(dir)), /包赚不赔/);
  await rm(path.join(dir, 'knowledge/compliance-rules.md'));
  await put('knowledge/compliance-rules.json', { forbidden: ['保底脱胎换骨'] });
  const jsonCustom = variantsDoc();
  jsonCustom.variants[1].hookText = '保底脱胎换骨，欢迎到店';
  await put('creative/variants.json', jsonCustom);
  assert.match(textOf(await validateGrowthVariants(dir)), /保底脱胎换骨/);
}));

test('安装包的合规 Wiki 新词进入实际变体校验，blocked 仍可交付修订依据', () => fixture(async (dir, put) => {
  const wiki = await readFile(path.join(root, 'team-packages/short-video-growth/knowledge/compliance-rules.md'), 'utf8');
  const term = '今日零元包拍';
  const changedWiki = wiki.replace('## 肖像授权', `- ${term}\n\n## 肖像授权`);
  const ids = ['variant-a', 'variant-b', 'variant-c'];
  const doc = variantsDoc();
  doc.variants[0].hookText = `${term}，到店看看`;
  await put('creative/variants.json', doc);
  await put('creative/variants-preview.html', preview(ids));
  const pack = {
    manifest: {
      artifacts: [
        { id: 'variants', path: 'creative/variants.json', format: 'json', minBytes: 2, requiredKeys: [] },
        { id: 'preview', path: 'creative/variants-preview.html', format: 'html', minBytes: 2, requiredKeys: [] },
      ],
      knowledge: { pages: [{ id: 'compliance-rules', status: 'confirmed', path: 'knowledge/compliance-rules.md' }] },
    },
    files: new Map([['knowledge/compliance-rules.md', Buffer.from(changedWiki)]]),
  };
  const node = { validator: 'growth-variants', outputs: ['variants', 'preview'] };
  await assert.rejects(() => validateOutputs(pack, node, dir), /今日零元包拍/);
  doc.status = 'blocked';
  doc.blockedReasons = [term];
  await put('creative/variants.json', doc);
  assert.equal(await validateOutputs(pack, node, dir), 'next');
  doc.status = 'ready';
  doc.variants[0].hookText = '今天到店看看新活动';
  await put('creative/variants.json', doc);
  assert.equal(await validateOutputs(pack, node, dir), 'next');
}));

test('Markdown 词典只接受禁语节的列表，不把普通说明或行内代码当禁语', () => fixture(async (dir, put) => {
  const ids = ['variant-a', 'variant-b', 'variant-c'];
  await put('creative/variants.json', variantsDoc());
  await put('creative/variants-preview.html', preview(ids));
  const cases = [
    ['没有禁语节', '# 合规说明\n- 到店\n正文中的 `到店` 只是术语。'],
    ['授权节', '## 肖像授权\n- 到店\n`到店` 只是场景。'],
    ['字幕节', '## 竖屏与适老字幕\n- 到店\n`到店` 只是按钮文案。'],
    ['词典节内的说明', '## 违禁词词典\n说明里的 `到店` 不是词条。\n- 限时保证年轻\n\n## 肖像授权\n- 到店'],
    ['词典节内的代码示例', '## 违禁词词典\n- 限时保证年轻\n```md\n- 到店\n```'],
    ['较短围栏不结束外层示例', '## 违禁词词典\n- 限时保证年轻\n````md\n```\n- 到店\n## 假词典\n```\n````'],
  ];
  for (const [label, knowledgeMarkdown] of cases) {
    const result = await validateGrowthVariants(dir, { knowledgeMarkdown });
    assert.equal(result.ok, true, `${label}：${textOf(result)}`);
  }
  const doc = variantsDoc();
  doc.variants[0].hookText = '限时保证年轻，到店看看';
  await put('creative/variants.json', doc);
  const rejected = await validateGrowthVariants(dir, { knowledgeMarkdown: cases[3][1] });
  assert.match(textOf(rejected), /限时保证年轻/);
  assert.doesNotMatch(textOf(rejected), /禁语「到店」/);
  const quotedTerm = await validateGrowthVariants(dir, { knowledgeMarkdown: '## 违禁词词典\n- `限时保证年轻`\n' });
  assert.match(textOf(quotedTerm), /禁语「限时保证年轻」/);
}));

test('项目自定义词表保留无标题列表、反引号词条和旧自定义标题', () => fixture(async (dir, put) => {
  const ids = ['variant-a', 'variant-b', 'variant-c'];
  await put('creative/variants-preview.html', preview(ids));
  const cases = [
    ['无标题纯列表', '- 包赚不赔\n', '包赚不赔'],
    ['明确词典里的反引号', '# 禁语\n- `保底返现`\n', '保底返现'],
    ['行内反引号词条', '# 自定义词表\n词条：`保底升值`\n', '保底升值'],
    ['旧中文自定义标题', '# 须禁广告表述\n- 保证翻倍\n', '保证翻倍'],
    ['旧英文自定义标题', '# forbidden claims\n- 永不失败\n', '永不失败'],
  ];
  for (const [label, markdown, term] of cases) {
    await put('knowledge/compliance-rules.md', markdown);
    const doc = variantsDoc();
    doc.variants[0].hookText = `${term}，欢迎到店`;
    await put('creative/variants.json', doc);
    assert.match(textOf(await validateGrowthVariants(dir)), new RegExp(`禁语「${term}」`), label);
    doc.status = 'blocked';
    doc.blockedReasons = [term];
    await put('creative/variants.json', doc);
    assert.equal((await validateGrowthVariants(dir)).ok, true, label);
    doc.status = 'ready';
    doc.variants[0].hookText = '今天到店看看新活动';
    await put('creative/variants.json', doc);
    assert.equal((await validateGrowthVariants(dir)).ok, true, label);
  }
  await rm(path.join(dir, 'knowledge/compliance-rules.md'));
  for (const key of ['forbidden', 'forbiddenTerms', 'terms']) {
    const term = `自定义${key}禁用语`;
    await put('knowledge/compliance-rules.json', { [key]: [term] });
    const doc = variantsDoc();
    doc.variants[0].hookText = `${term}，欢迎到店`;
    await put('creative/variants.json', doc);
    assert.match(textOf(await validateGrowthVariants(dir)), new RegExp(`禁语「${term}」`), key);
  }
}));

test('锁定旧包与新增禁语的新包在不同项目中分别执行自己的词典', () => fixture(async (dir, put) => {
  const source = path.join(root, 'team-packages/short-video-growth');
  const oldLock = await installPackage(source, dir);
  const oldPack = await lockedPackage(dir, oldLock);
  const nextSource = path.join(dir, 'next-source');
  await cp(source, nextSource, { recursive: true });
  const nextManifest = JSON.parse(await readFile(path.join(nextSource, 'manifest.json'), 'utf8'));
  const previous = nextManifest.version;
  nextManifest.version = previous.replace(/\d+$/, patch => String(Number(patch) + 1));
  await writeFile(path.join(nextSource, 'manifest.json'), JSON.stringify(nextManifest, null, 2));
  const term = '限时保证年轻';
  const wikiFile = path.join(nextSource, 'knowledge/compliance-rules.md');
  const wiki = await readFile(wikiFile, 'utf8');
  await writeFile(wikiFile, wiki.replace('## 肖像授权', `- ${term}\n\n## 肖像授权\n\n普通说明里的 \`到店\` 不是词条。\n- 到店`));
  const newLock = await installPackage(nextSource, dir);
  const newPack = await lockedPackage(dir, newLock);
  assert.equal(oldPack.manifest.version, previous);
  assert.equal(newPack.manifest.version, nextManifest.version);
  assert.notEqual(newPack.hash, oldPack.hash);
  const oldProject = path.join(dir, 'projects/old');
  const newProject = path.join(dir, 'projects/new');
  await initializeWorkspace(oldPack, oldProject);
  await initializeWorkspace(newPack, newProject);
  const save = async (name, doc) => {
    await put(`projects/${name}/creative/variants.json`, doc);
    await put(`projects/${name}/creative/variants-preview.html`, preview(['variant-a', 'variant-b', 'variant-c']));
  };
  const node = newPack.workflow.nodes.find(item => item.id === 'variants-render');
  await save('old', variantsDoc());
  await save('new', variantsDoc());
  assert.equal(await validateOutputs(oldPack, node, oldProject), 'next');
  assert.equal(await validateOutputs(newPack, node, newProject), 'next');
  const doc = variantsDoc();
  doc.variants[0].hookText = `${term}，到店看看`;
  await save('old', doc);
  await save('new', doc);
  assert.equal(await validateOutputs(oldPack, node, oldProject), 'next');
  await assert.rejects(() => validateOutputs(newPack, node, newProject), /限时保证年轻/);
  doc.status = 'blocked';
  doc.blockedReasons = ['其他原因'];
  await save('new', doc);
  await assert.rejects(() => validateOutputs(newPack, node, newProject), /未列出禁语「限时保证年轻」/);
  doc.blockedReasons = [term];
  await save('new', doc);
  assert.equal(await validateOutputs(newPack, node, newProject), 'next');
  await save('new', variantsDoc());
  assert.equal(await validateOutputs(newPack, node, newProject), 'next');
  assert.equal(await validateOutputs(oldPack, node, oldProject), 'next');
}));

test('锁定包只有 confirmed 合规页的独有词进入硬拦截，缺省与过期页仍可按需读取', () => fixture(async (dir, put) => {
  const source = path.join(root, 'team-packages/short-video-growth');
  const term = '限时保证年轻';
  const states = ['confirmed', 'proposed', 'superseded', undefined];
  for (const [index, status] of states.entries()) {
    const label = status || 'omitted';
    const nextSource = path.join(dir, `source-${label}`);
    await cp(source, nextSource, { recursive: true });
    const manifestFile = path.join(nextSource, 'manifest.json');
    const manifest = JSON.parse(await readFile(manifestFile, 'utf8'));
    manifest.version = `1.0.${index + 2}`;
    const page = manifest.knowledge.pages.find(item => item.id === 'compliance-rules');
    if (status) page.status = status;
    else delete page.status;
    await writeFile(manifestFile, JSON.stringify(manifest, null, 2));
    const wikiFile = path.join(nextSource, page.path);
    await writeFile(wikiFile, (await readFile(wikiFile, 'utf8')).replace('## 肖像授权', `- ${term}\n\n## 肖像授权`));
    const lock = await installPackage(nextSource, dir);
    const pack = await lockedPackage(dir, lock);
    const project = path.join(dir, `project-${label}`);
    await initializeWorkspace(pack, project);
    const declared = pack.manifest.knowledge.pages.find(item => item.id === 'compliance-rules');
    assert.equal(declared.status, status || 'proposed');
    const definition = await roleDefinition(pack, 'producer', dir);
    assert.doesNotMatch(definition.sharedPrompt, new RegExp(term));
    const injected = await retrieve(null, definition.knowledgePages, { scope: 'team', action: 'read', id: 'compliance-rules' });
    assert.equal(injected.status, status || 'proposed');
    assert.match(injected.body, new RegExp(term));
    const node = pack.workflow.nodes.find(item => item.id === 'variants-render');
    const save = async hook => {
      const doc = variantsDoc();
      doc.variants[0].hookText = `${hook}，欢迎到店`;
      await put(`project-${label}/creative/variants.json`, doc);
      await put(`project-${label}/creative/variants-preview.html`, preview(['variant-a', 'variant-b', 'variant-c']));
    };
    await save(term);
    if (status === 'confirmed') await assert.rejects(() => validateOutputs(pack, node, project), new RegExp(term));
    else assert.equal(await validateOutputs(pack, node, project), 'next', label);
    await save('绝对免费');
    await assert.rejects(() => validateOutputs(pack, node, project), /绝对免费/, label);
    await put(`project-${label}/knowledge/compliance-rules.md`, '- 包赚不赔\n');
    await save('包赚不赔');
    await assert.rejects(() => validateOutputs(pack, node, project), /包赚不赔/, label);
  }
}));

test('诊断必须复述原始指标，并守住 L2 预算和 L3 审批', () => fixture(async (dir, put) => {
  await put('inputs/metrics-24h.json', { variants: [metricsRow('variant-a')] });
  await put('experiment/diagnosis.json', diagnosis());
  assert.equal((await validateGrowthDiagnosis(dir)).ok, true);
  await put('experiment/diagnosis.json', diagnosis({}, { retention3s: 0.18 + 1e-7 }));
  assert.equal((await validateGrowthDiagnosis(dir)).ok, true);
  await put('experiment/diagnosis.json', diagnosis({}, { cpl: 36 }));
  assert.match(textOf(await validateGrowthDiagnosis(dir)), /cpl：与原始指标不一致，诊断写了 36，原始是 35/);
  await put('experiment/diagnosis.json', diagnosis({ action: 'trim-middle' }));
  assert.match(textOf(await validateGrowthDiagnosis(dir)), /应为 mutate-hook/);
  await put('experiment/diagnosis.json', diagnosis({ budgetDeltaCny: 150 }));
  assert.match(textOf(await validateGrowthDiagnosis(dir)), /不能伪装成 L2/);
  await put('experiment/diagnosis.json', diagnosis({ budgetDeltaCny: 100 }));
  assert.equal((await validateGrowthDiagnosis(dir)).ok, true);

  await put('inputs/metrics-24h.json', { variants: [metricsRow('variant-a', { retention3s: 0.52, completionRate: 0.08, cpl: 40, spend: 40, leads: 2 })] });
  await put('experiment/diagnosis.json', diagnosis({ action: 'trim-middle' }, { retention3s: 0.52, completionRate: 0.08, cpl: 40, spend: 40, leads: 2 }));
  assert.equal((await validateGrowthDiagnosis(dir)).ok, true);
  await put('inputs/metrics-24h.json', { variants: [metricsRow('variant-a', { retention3s: 0.5, completionRate: 0.3, cpl: 90, spend: 40, leads: 1 })] });
  await put('experiment/diagnosis.json', diagnosis({ action: 'boost-cta' }, { retention3s: 0.5, completionRate: 0.3, cpl: 90, spend: 40, leads: 1 }));
  assert.equal((await validateGrowthDiagnosis(dir)).ok, true);
  await put('inputs/metrics-24h.json', { variants: [metricsRow('variant-a', { retention3s: 0.6, completionRate: 0.4, cpl: 0, spend: 160, leads: 0 })] });
  await put('experiment/diagnosis.json', diagnosis({ action: 'stop-loss', budgetDeltaCny: -160 }, { retention3s: 0.6, completionRate: 0.4, cpl: 0, spend: 160, leads: 0 }));
  assert.equal((await validateGrowthDiagnosis(dir)).ok, true);
  const belowStopLoss = { retention3s: 0.18, completionRate: 0.22, cpl: 0, spend: 99, leads: 0 };
  await put('inputs/metrics-24h.json', { variants: [metricsRow('variant-a', belowStopLoss)] });
  await put('experiment/diagnosis.json', diagnosis({}, belowStopLoss));
  assert.equal((await validateGrowthDiagnosis(dir)).ok, true);
  const atStopLoss = { ...belowStopLoss, spend: 100 };
  await put('inputs/metrics-24h.json', { variants: [metricsRow('variant-a', atStopLoss)] });
  await put('experiment/diagnosis.json', diagnosis({ action: 'mutate-hook' }, atStopLoss));
  assert.match(textOf(await validateGrowthDiagnosis(dir)), /应为 stop-loss/);
  await put('experiment/diagnosis.json', diagnosis({ action: 'stop-loss', budgetDeltaCny: -100 }, atStopLoss));
  assert.equal((await validateGrowthDiagnosis(dir)).ok, true);

  const winner = { retention3s: 0.62, completionRate: 0.41, cpl: 36, spend: 80, leads: 3 };
  await put('inputs/metrics-24h.json', { variants: [metricsRow('variant-a', winner)] });
  await put('experiment/diagnosis.json', diagnosis({ action: 'scale-l3', riskLevel: 'L3', budgetDeltaCny: 200 }, winner));
  await put('approvals/approval-card.json', approval());
  assert.equal((await validateGrowthDiagnosis(dir)).ok, true);
  await put('experiment/diagnosis.json', diagnosis({ action: 'scale-l3', riskLevel: 'L2', budgetDeltaCny: 200 }, winner));
  assert.match(textOf(await validateGrowthDiagnosis(dir)), /不能伪装成 L2|只能是 L3/);
  await put('experiment/diagnosis.json', diagnosis({ action: 'scale-l3', riskLevel: 'L3', budgetDeltaCny: 200 }, winner));
  for (const key of ['triggerEvidence', 'stopLossRule', 'rollbackPlan']) {
    const card = approval();
    delete card[key];
    await put('approvals/approval-card.json', card);
    assert.match(textOf(await validateGrowthDiagnosis(dir)), new RegExp(`${key}：必填`));
  }
  await put('approvals/approval-card.json', approval({ paramDiff: { before: { budgetCny: 80 } } }));
  assert.match(textOf(await validateGrowthDiagnosis(dir)), /paramDiff/);
  await rm(path.join(dir, 'approvals/approval-card.json'));
  assert.match(textOf(await validateGrowthDiagnosis(dir)), /approval-card\.json：文件不存在/);
  await rm(path.join(dir, 'inputs/metrics-24h.json'));
  await put('experiment/metrics-24h.json', { variants: [metricsRow('variant-a')] });
  await put('experiment/diagnosis.json', diagnosis());
  assert.equal((await validateGrowthDiagnosis(dir)).ok, true);
}));

test('运行时按产物路径分发增长验证器，files 验证器保持原行为', () => fixture(async (dir, put) => {
  await put('out/blueprint.json', blueprint());
  await put('out/shot-checklist.md', checklist());
  const pack = { manifest: { artifacts: [
    { id: 'blueprint', path: 'out/blueprint.json', format: 'json', minBytes: 2, requiredKeys: [] },
    { id: 'checklist', path: 'out/shot-checklist.md', format: 'markdown', minBytes: 2, requiredKeys: [] },
    { id: 'note', path: 'out/note.json', format: 'json', minBytes: 2, requiredKeys: [] },
  ] } };
  assert.equal(await validateOutputs(pack, { validator: 'growth-blueprint', outputs: ['blueprint', 'checklist'] }, dir), 'next');
  await put('out/blueprint.json', blueprint({ slots: [] }));
  await assert.rejects(() => validateOutputs(pack, { validator: 'growth-blueprint', outputs: ['blueprint', 'checklist'] }, dir), /必须正好 4 个镜头/);
  await put('out/note.json', { ok: true });
  assert.equal(await validateOutputs(pack, { validator: 'files', outputs: ['note'] }, dir), 'next');
  assert.equal((await validateGrowthBlueprint(dir)).ok, false);
}));
