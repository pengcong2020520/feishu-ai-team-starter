import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cp, mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPackageEngine } from '../src/packages/engine.mjs';
import { validateGrowthDiagnosis } from '../src/packages/growth-validators.mjs';
import { installPackage, loadPackage, lockedPackage, validateDistribution, exportPackage } from '../src/packages/store.mjs';
import { initializeWorkspace, roleDefinition, validateOutputs, branchWrites, producedArtifactIds, currentArtifacts } from '../src/packages/runtime.mjs';
import { validateDefinition } from '../src/packages/schema.mjs';
import { piWorkTools, runPiWork } from '../src/agents/pi-work.mjs';
import { createRecorder } from '../src/workbench/recorder.mjs';
import { startPreview } from '../src/preview.mjs';
import { fakeDelivery } from './helpers/delivery.mjs';

const repo = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const packageDir = path.join(repo, 'team-packages/short-video-growth');
const stats = { turns: 1, durationMs: 1, inputTokens: 1, outputTokens: 1 };
const ids = ['variant-a', 'variant-b', 'variant-c'];
const readJson = async file => JSON.parse(await readFile(file, 'utf8'));
const put = async (directory, relative, value) => {
  const file = path.join(directory, relative);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, typeof value === 'string' ? value : JSON.stringify(value, null, 2) + '\n');
};
const get = (directory, relative) => readJson(path.join(directory, relative));

async function fixture(fn) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'short-video-growth-pack-'));
  try { return await fn(root); }
  finally { await rm(root, { recursive: true, force: true }); }
}

function renderPreview(variants, status) {
  const safeData = JSON.stringify(variants).replaceAll('<', '\\u003c');
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>四镜竖屏分镜预览</title>
<style>
:root{color-scheme:dark;font-family:system-ui,sans-serif;background:#111827;color:#fff}
*{box-sizing:border-box}body{margin:0;padding:24px}.layout{max-width:1060px;margin:auto;display:grid;grid-template-columns:minmax(320px,420px) 1fr;gap:28px}
h1{font-size:24px;margin:0 0 8px}p{line-height:1.55}.tabs{display:flex;gap:8px;margin:20px 0}.tabs button{border:2px solid #6b7280;background:#1f2937;color:#fff;border-radius:12px;padding:12px 16px;font-size:17px;cursor:pointer}.tabs button[aria-selected="true"]{background:#fbbf24;color:#111827;border-color:#fbbf24;font-weight:800}
.phone{position:relative;width:min(100%,300px);aspect-ratio:9/16;border:8px solid #050505;border-radius:34px;margin:auto;overflow:hidden;background:linear-gradient(155deg,#334155,#0f766e 60%,#111827);box-shadow:0 24px 60px #0008}
.safe-area{position:absolute;inset:10% 8% 18%;border:2px dashed #ff5252;border-radius:14px;pointer-events:none;z-index:5}.safe-label{position:absolute;top:10%;right:9%;font:700 12px system-ui;color:#fff;background:#a11a1a;padding:3px 6px;z-index:6}
.storyboard{position:absolute;inset:14% 12% 45%;display:grid;grid-template-rows:repeat(4,1fr);gap:6px}.shot{border:1px solid #fff9;border-radius:10px;background:#0006;padding:6px;display:flex;flex-direction:column;justify-content:center}.shot b{font-size:12px;color:#fde68a}.shot span{font-size:16px;font-weight:700;line-height:1.25}
.caption{position:absolute;left:12%;right:12%;bottom:30%;padding:7px 8px;background:#050505;color:#fff;border-radius:8px;font-size:24px;font-weight:900;line-height:1.2;text-align:center;z-index:4}.cta{position:absolute;left:12%;right:12%;bottom:21%;background:#fbbf24;color:#111827;padding:7px;text-align:center;font-size:16px;font-weight:800;border-radius:9px}
.panel{background:#1f2937;border-radius:18px;padding:20px;align-self:start}.panel h2{margin-top:0;font-size:21px}.panel table{width:100%;border-collapse:collapse;font-size:15px}.panel th,.panel td{border-bottom:1px solid #4b5563;text-align:left;padding:9px 5px}.panel tr.active{background:#374151}.notice{font-size:14px;color:#d1d5db}.blocked{color:#fca5a5;font-weight:800}@media(max-width:720px){.layout{grid-template-columns:1fr}.panel{order:2}}
</style></head><body><main class="layout"><section><h1>四镜竖屏分镜预览</h1><p class="notice">结构化分镜演示，非真实视频。${status === 'blocked' ? '<span class="blocked">禁语已隐藏，等待修订。</span>' : '三条变体可切换查看。'}</p><nav class="tabs" role="tablist" aria-label="选择变体">${variants.map((v, i) => `<button type="button" role="tab" data-index="${i}" aria-selected="${i === 0}">${v.variantId}</button>`).join('')}</nav><div class="phone" role="tabpanel" aria-label="9:16 竖屏画幅"><div class="safe-area"></div><span class="safe-label">safe-area 安全区</span><div class="storyboard" id="storyboard"></div><div class="caption" id="caption"></div><div class="cta" id="cta"></div></div></section><aside class="panel"><h2>dedupSeed 指纹对比</h2><table><thead><tr><th>变体</th><th>crop</th><th>zoom</th><th>transition</th><th>lut</th><th>coverFrame</th></tr></thead><tbody>${variants.map((v, i) => `<tr data-row="${i}"><td>${v.variantId}</td><td>${v.dedupSeed.crop}</td><td>${v.dedupSeed.zoom}</td><td>${v.dedupSeed.transition}</td><td>${v.dedupSeed.lut}</td><td>${v.dedupSeed.coverFrame}</td></tr>`).join('')}</tbody></table><p id="hook"></p></aside></main>
<script>const variants=${safeData};const labels=['首屏钩子','人物反应','拍摄过程','到店动作'];function show(index){const v=variants[index];document.querySelectorAll('.tabs button').forEach((b,i)=>b.setAttribute('aria-selected',String(i===index)));document.querySelectorAll('[data-row]').forEach((r,i)=>r.classList.toggle('active',i===index));const board=document.getElementById('storyboard');board.replaceChildren(...labels.map((label,i)=>{const cell=document.createElement('div');cell.className='shot';const title=document.createElement('b');title.textContent='镜头 '+(i+1)+' · '+label;const content=document.createElement('span');content.textContent=v.storyboard[i];cell.append(title,content);return cell}));document.getElementById('caption').textContent=v.captionLines[0];document.getElementById('cta').textContent=v.ctaText;document.getElementById('hook').textContent='钩子：'+v.hookText}document.querySelectorAll('.tabs button').forEach(b=>b.addEventListener('click',()=>show(Number(b.dataset.index))));show(0)</script>
</body></html>`;
}

function variantsFor(blocked) {
  const hooks = ['今天给爸妈拍张喜欢的照片', '换个站位看看光线变化', '湖滨逛街顺路拍一张合照'];
  return ids.map((variantId, index) => ({
    variantId, storeName: '杭州湖滨银发形象摄影试点店', city: '杭州',
    hookType: ['问题开场', '反差开场', '邻里场景'][index],
    hookText: blocked && index === 0 ? '今天到店绝对免费拍照' : hooks[index],
    captionLines: ['给家人留张喜欢的照片', '柔光下看看真实的自己', '到店询问体验时段'],
    ctaText: '到店询问体验时段',
    storyboard: ['走进湖滨门店', '顾客看试拍画面', '摄影师调整柔光', '询问体验时段'],
    dedupSeed: {
      crop: ['center', 'left', 'right'][index], zoom: ['1.04', '1.08', '1.12'][index],
      transition: ['cut', 'fade', 'slide'][index], lut: ['warm', 'natural', 'soft'][index], coverFrame: variantId,
    },
  }));
}

function scriptedAgent({ calls }) {
  let variantRound = 0;
  return async args => {
    if (args.outputSchema?.properties?.artifacts) return fakeDelivery(args);
    if (args.outputSchema?.properties?.evidence) {
      const tasks = JSON.parse(args.prompt.split('文件与任务：')[1].split('。只输出审核结论')[0]);
      const artifacts = tasks.flatMap(task => task.artifacts);
      for (const artifact of artifacts) {
        await readFile(path.join(args.projectDir, artifact.path));
        args.onProgress?.({ tool: 'Read', file: path.join(args.projectDir, artifact.path), status: 'succeeded' });
      }
      return { ok: true, structured: { passed: true, summary: '已逐件核对交付', blockers: [], evidence: artifacts.map(a => ({ artifact: a.id, reason: '实际读取并核对当前文件' })) }, stats };
    }
    if (args.execution === 'pi') {
      return runPiWork({
        ...args,
        env: { MODEL_PI_BASE_URL: 'https://example.test/v1', MODEL_PI_API_KEY: 'test', MODEL_NAME: 'quick' },
        makeAgent: ({ tools }) => ({
          state: { messages: [{ role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: '已交付' }] }] },
          prompt: async () => {
            const invoke = async (tool, data) => JSON.parse((await tools.find(t => t.name === tool).execute(tool, data)).content[0].text);
            for (const skill of args.taskSkills) await invoke('load_skill', { skill });
            await work(args, async file => JSON.parse((await invoke('read_project', { file })).text),
              (file, value) => invoke('write_project', { file, content: typeof value === 'string' ? value : JSON.stringify(value) }));
          },
        }),
      });
    }
    for (const skill of args.taskSkills || []) args.onProgress?.({ tool: 'Skill', file: `team:${skill}`, status: 'succeeded' });
    await work(args, file => get(args.projectDir, file), (file, data) => put(args.projectDir, file, data));
    return { ok: true, text: '已写入本步交付', stats };
  };

  async function work(args, read, write) {
    const outputs = args.taskOutputs || [];
    if (outputs.includes('blueprint/blueprint.json')) {
      const samples = await read('inputs/benchmark-samples.json');
      assert.equal(samples.samples.length, 4);
      await write('blueprint/blueprint.json', {
        blueprintId: 'demo-four-shot', track: samples.track, status: 'draft',
        hookPatterns: ['问题开场', '反差开场', '邻里场景'],
        slots: [1, 2, 3, 4].map(slotIndex => ({ slotIndex, durationSec: slotIndex === 3 ? 4 : 3, shotType: ['中景', '近景', '半身', '中景'][slotIndex - 1], instruction: `镜头${slotIndex}对准人物与门店证据，拍清可复核的实际动作。` })),
      });
      await write('blueprint/shot-checklist.md', '# 湖滨门店四镜拍摄清单\n\n' + [1, 2, 3, 4].map(n => `## 镜头 ${n}\n- 拍清第${n}镜的人物主体、现场动作与可见证据。\n- 检查第${n}镜的光线和人物授权记录。`).join('\n\n'));
      calls.push({ stage: 'blueprint-extract', execution: args.execution });
    } else if (outputs.includes('qc/qc-report.json')) {
      const raw = await read('inputs/raw-clip.json');
      const defect = raw.slots[3].lighting === 'backlit' || raw.slots[3].sharpness === 'blurred';
      const slots = raw.slots.map(slot => ({
        slotIndex: slot.slotIndex, slotType: slot.shotType,
        status: defect && slot.slotIndex === 4 ? 'reject' : 'pass',
        reason: defect && slot.slotIndex === 4 ? '第4镜逆光且模糊，价牌与主体看不清。' : '画面与动作清楚。',
        ...(slot.slotIndex === 2 ? { highlight: slot.highlight } : {}),
      }));
      const report = {
        consentVerified: raw.customer_consent_flag === true,
        status: defect ? 'partial-reject' : 'pass', slots,
        ...(defect ? { rejectedSlots: [4], passedSlots: [1, 2, 3], reshootInstruction: '只重拍第4镜，避免逆光并拍清价牌。' } : {}),
      };
      await write('qc/qc-report.json', report);
      calls.push({ stage: 'clip-qc', execution: args.execution, report });
    } else if (outputs.includes('creative/variants.json')) {
      variantRound++;
      const blocked = variantRound === 1;
      const variants = variantsFor(blocked);
      const data = { status: blocked ? 'blocked' : 'ready', variants, ...(blocked ? { blockedReasons: ['钩子命中禁语「绝对免费」'] } : {}) };
      await write('creative/variants.json', data);
      const displayVariants = blocked ? variants.map(v => ({ ...v, hookText: v.hookText.replace('绝对免费', '待修订') })) : variants;
      await write('creative/variants-preview.html', renderPreview(displayVariants, data.status));
      calls.push({ stage: 'variants-render', execution: args.execution, status: data.status, data });
    } else if (outputs.includes('experiment/diagnosis.json')) {
      const metrics = await read('inputs/metrics-24h.json');
      assert.equal(metrics.selectedScenario, 'potential-winner');
      const data = {
        variantId: 'variant-a', action: 'scale-l3', riskLevel: 'L3',
        currentBudgetCny: 100, proposedBudgetCny: 1000, budgetDeltaCny: 900,
        variants: metrics.variants,
        evidence: '24 小时 3 秒留存、完播和线索成本均达到本团队演示放量线。',
      };
      await write('experiment/diagnosis.json', data);
      await write('approvals/approval-card.json', {
        title: '湖滨单店 24 小时放量审批', riskLevel: 'L3',
        triggerEvidence: 'variant-a 的 3 秒留存 0.53、完播 0.31、线索成本 30 元；当前 100 元，提案 1000 元。',
        impactScope: '杭州湖滨单店的演示预算，不触发真实投放。',
        paramDiff: {
          field: 'dailyBudgetCny', label: '试点日预算',
          before: { dailyBudgetCny: 100 },
          after: { dailyBudgetCny: 1000 },
          min: 100, max: 2000, unit: '元',
        },
        stopLossRule: '实际花费达到 100 元仍无线索，立即暂停新增预算并复核口径。',
        rollbackPlan: '停止新增预算，恢复到 100 元测试基线并保留原始指标。',
      });
      calls.push({ stage: 'growth-diagnose', execution: args.execution, data });
    } else if (outputs.includes('experiment/growth-report.md')) {
      const metrics = await read('inputs/metrics-24h.json');
      const decision = await read('context/last-approval-decision.json');
      const diagnosis = await read('experiment/diagnosis.json');
      assert.equal(decision.after.dailyBudgetCny, 500);
      const lines = metrics.variants.map(row => `| ${row.variantId} | ${row.retention3s} | ${row.completionRate} | ${row.cpl} | ${row.spend} | ${row.leads} |`).join('\n');
      await write('experiment/growth-report.md', `# 湖滨门店短视频增长复盘\n\n本报告使用内置模拟 24 小时剧本，不是实际投放记录。variant-a 达到潜力爆款演示阈值；原方案建议从 100 元提高到 1000 元，负责人改参为 500 元后进入下一轮试点。\n\n## 数据口径与原始证据\n\n时间窗为 24 小时。3 秒留存与完播为比例，线索成本与花费单位为元；以下五项均逐数来自 inputs/metrics-24h.json，未补造展示量、成交额或广告账单。\n\n| 变体 | 3 秒留存 | 完播 | 线索成本 | 花费 | 线索 |\n| --- | ---: | ---: | ---: | ---: | ---: |\n${lines}\n\n## 归因与反证\n\n裁决动作为 ${diagnosis.action}，风险级别 ${diagnosis.riskLevel}。variant-a 留存 ${metrics.variants[0].retention3s}、完播 ${metrics.variants[0].completionRate}、线索成本 ${metrics.variants[0].cpl}、线索 ${metrics.variants[0].leads}，符合矩阵第 4 档；其他变体没有相同证据，不应一起放量。当前数字只有单个演示窗口，下一轮仍需核查真实授权、线索质量和平台后台口径。\n\n## 审批与生效参数\n\n试点基线为 ${decision.before.dailyBudgetCny} 元，原提案为 ${diagnosis.proposedBudgetCny} 元，实际改参后为 ${decision.after.dailyBudgetCny} 元；改参理由是“${decision.reason}”。这是一项模拟项目审批决定，不代表广告平台已经扣费或执行。\n\n## 下一轮动作与止损\n\n按 500 元上限观察同口径的 3 秒留存、完播、线索成本和线索数。若实际花费达到 100 元仍无线索，暂停新增预算；若授权或价格条件变化，停止发布并复核素材。回滚时停止新增预算，恢复 100 元测试基线并保留本次原始记录。\n`);
      calls.push({ stage: 'growth-summary', execution: args.execution });
    } else throw Error(`unexpected scripted outputs: ${outputs.join(', ')}`);
  }
}

function fakeFeishu() {
  const cards = [], updates = [];
  return {
    cards, updates,
    async sendCard(chatId, card, bot) {
      cards.push({ chatId, card: structuredClone(card), bot });
      return `fake-card-${cards.length}`;
    },
    async patchCard(messageId, card, bot, chatId) { updates.push({ messageId, card: structuredClone(card), bot, chatId }); },
    async sendText() {},
  };
}

function makeEngine(root, lock, calls, feishu) {
  const recorder = createRecorder(root);
  const projects = {
    async prepare({ projectId, text }) { return { id: projectId, chatId: `fake-group-${projectId}`, name: text, dedicated: true, createdAt: new Date().toISOString() }; },
    async notice() { return ''; },
    async authorize() { return { ok: true, authority: 'administrator' }; },
    async syncContext() {},
  };
  const bindings = async () => ({ roles: { strategist: 'fake-strategist-bot', producer: 'fake-producer-bot', growth: 'fake-growth-bot' } });
  const engine = createPackageEngine({ root, recorder, feishu, projects, bindings, agent: scriptedAgent({ calls }) });
  return { engine, recorder, lock };
}

const actionValue = (project, action) => ({
  action: `package_${action}`, projectId: project.id, stage: project.stage, cardId: project.cardId,
  ...(project.approvalCard ? {
    packageId: project.approvalCard.packageId, nodeId: project.approvalCard.nodeId,
    approvalId: project.approvalCard.approvalId, checkpointId: project.approvalCard.checkpointId,
    riskLevel: project.approvalCard.riskLevel, expiresAt: project.approvalCard.expiresAt,
  } : {}),
});
const press = (engine, project, action, formValue = {}) => engine.action({
  chatId: project.chatId, value: actionValue(project, action), formValue,
  actor: '演示负责人', identity: { id: 'local-operator' }, source: 'feishu',
});

test('short-video-growth package validates and reproduces through programmatic and CLI export', async () => fixture(async root => {
  const pack = validateDistribution(await loadPackage(packageDir));
  assert.equal(pack.manifest.version, '1.1.1');
  assert.equal(pack.manifest.roles.length, 3);
  assert.equal(pack.manifest.skills.length, 5);
  assert.equal(pack.workflow.nodes.length, 10);
  assert.equal(pack.manifest.workspace.templates.length, 5);
  const exported = await exportPackage(packageDir, path.join(root, 'short-video-growth.team.json'));
  assert.equal(exported.files, pack.files.size);
  const lock = await installPackage(path.join(root, 'short-video-growth.team.json'), root);
  assert.equal((await lockedPackage(root, lock)).hash, pack.hash);
  const listing = JSON.parse(execFileSync(process.execPath, [path.join(repo, 'scripts/team-pack.mjs'), 'list'], { cwd: root, encoding: 'utf8' }));
  assert.ok(listing.some(item => item.id === 'short-video-growth' && item.hash === pack.hash));
  for (const command of ['validate', 'verify-export']) {
    const result = JSON.parse(execFileSync(process.execPath, ['scripts/team-pack.mjs', command, packageDir], { cwd: repo, encoding: 'utf8' }));
    assert.equal(result.ok, true);
    assert.equal(result.hash, pack.hash);
  }
}));

test('条件产物按枚举值、角色目录、Pi 文本类型和审批关口校验，旧包可读', async () => {
  const { manifest, workflow } = await loadPackage(packageDir);
  const route = workflow.nodes.find(n => n.id === 'growth-diagnose').route;
  const check = () => validateDefinition(manifest, workflow);
  for (const [outputs, error] of [
    [{ unknown: ['approval-card'] }, /未知分支/],
    [{ 'scale-l3': ['missing'] }, /不在角色写入范围/],
    [{ 'scale-l3': ['qc-report'] }, /不在角色写入范围/],
    [{ 'scale-l3': ['diagnosis'] }, /路径重复/],
    [{ 'scale-l3': ['growth-report'] }, /缺少审批产物/],
  ]) {
    route.outputs = outputs;
    assert.throws(check, error);
  }
  route.outputs = { 'scale-l3': ['approval-card'], 'stop-loss': ['preview'] };
  manifest.artifacts.push({ id: 'preview', name: '预览', path: 'experiment/preview.html', format: 'html' });
  assert.throws(check, /Pi 文本任务/);
  delete route.outputs;
  assert.doesNotThrow(check);
  assert.throws(() => validateDistribution(check()), /缺少审批产物/);
});

test('Pi 写入跟随本轮 JSON 分支，重试不能复用旧审批单', async () => fixture(async root => {
  const pack = await loadPackage(packageDir);
  const task = pack.workflow.nodes.find(n => n.id === 'growth-diagnose');
  const projectDir = path.join(root, 'workspace/growth-conditions');
  await initializeWorkspace(pack, projectDir);
  const definition = await roleDefinition(pack, task.role, root);
  const selector = 'experiment/diagnosis.json', card = 'approvals/approval-card.json';
  const tools = await piWorkTools({ root, projectDir, definition, allowedSkills: task.skills, allowedFiles: [selector, card] });
  const write = (file, value) => tools.find(t => t.name === 'write_project').execute('write', { file, content: JSON.stringify(value) });
  definition.branchWrites = branchWrites(pack, task, projectDir);
  await assert.rejects(write(card, {}), /当前分支/);
  await write(selector, { action: 'scale-l3' });
  await assert.rejects(write('experiment/other.json', {}), /未声明/);
  await write(card, { riskLevel: 'L3' });
  await definition.branchWrites.verify();
  await assert.rejects(validateOutputs(pack, task, projectDir), /过短/);
  assert.deepEqual(await producedArtifactIds(pack, task, projectDir), ['diagnosis', 'approval-card']);
  definition.branchWrites = branchWrites(pack, task, projectDir);
  await assert.rejects(write(card, {}), /当前分支/);
  await write(selector, { action: 'scale-l3' });
  await assert.rejects(definition.branchWrites.verify(), /未实际写入.*approval-card/);
  const { scenarios } = await get(projectDir, 'inputs/metrics-24h.json');
  const loss = scenarios.find(item => item.id === 'loss-stop');
  await put(projectDir, 'inputs/metrics-24h.json', { variants: loss.variants });
  await write(selector, { variantId: loss.focusVariantId, action: 'stop-loss', variants: loss.variants, riskLevel: 'L2' });
  await assert.rejects(write(card, {}), /当前分支/);
  await assert.rejects(tools.find(t => t.name === 'edit_project').execute('edit', { file: card, oldText: 'L3', newText: 'L2' }), /当前分支/);
  await definition.branchWrites.verify();
  const prior = { ...task, outputs: ['diagnosis', 'approval-card'] };
  assert.deepEqual(await producedArtifactIds(pack, prior, projectDir), ['diagnosis']);
  const history = [{ node: task.id, outputs: prior.outputs }, { node: task.id, outputs: ['diagnosis'] }];
  assert.equal(currentArtifacts(pack, { history }).some(a => a.id === 'approval-card'), false);
  await validateOutputs(pack, prior, projectDir);
  await write(selector, { action: 'unknown' });
  await assert.rejects(definition.branchWrites.verify(), /不在工作流声明中/);
}));

test('放量审批核对诊断的原预算、提案和增量，保留跨店与旧增量写法', async () => fixture(async root => {
  const pack = await loadPackage(packageDir);
  const task = pack.workflow.nodes.find(n => n.id === 'growth-diagnose');
  const dir = path.join(root, 'workspace/growth-budget');
  await initializeWorkspace(pack, dir);
  const { variants } = await get(dir, 'inputs/metrics-24h.json');
  const diagnosis = { variantId: 'variant-a', action: 'scale-l3', riskLevel: 'L3', variants };
  const proposal = { currentBudgetCny: 100, proposedBudgetCny: 1000 };
  const diff = { field: 'dailyBudgetCny', before: { dailyBudgetCny: 100 }, after: { dailyBudgetCny: 1000 } };
  const check = async (budget, paramDiff = diff) => {
    await put(dir, 'experiment/diagnosis.json', { ...diagnosis, ...budget });
    await put(dir, 'approvals/approval-card.json', {
      riskLevel: 'L3', triggerEvidence: '留存和完播达标', impactScope: '单店演示',
      stopLossRule: '无线索时暂停', rollbackPlan: '恢复原始预算', paramDiff,
    });
    return validateOutputs(pack, task, dir);
  };
  await assert.rejects(check({}), /没有超过 100 元/);
  await assert.rejects(check({ ...proposal, proposedBudgetCny: 500 }), /proposedBudgetCny/);
  await assert.rejects(check({ currentBudgetCny: 200, proposedBudgetCny: 1100 }), /currentBudgetCny/);
  await assert.rejects(check({ ...proposal, budgetDeltaCny: 400 }), /预算增量/);
  await assert.rejects(check({ budgetDeltaCny: 400 }), /预算增量/);
  await assert.rejects(check(proposal, { ...diff, after: { dailyBudgetCny: '1000' } }), /有限数字/);
  await assert.rejects(check(proposal, { ...diff, max: 500 }), /范围/);
  await assert.rejects(check(proposal, { ...diff, min: -10 }), /下限不得为负数/);
  await assert.rejects(check(proposal, { ...diff, min: 1000 }), /调低提议值/);
  await assert.rejects(check({ multiStore: true }), /预算/);
  const stores = { field: 'stores', before: { stores: 1 }, after: { stores: 3 } };
  assert.equal(await check({ multiStore: true }, stores), 'next');
  assert.equal(await check({ multiStore: true, budgetDeltaCny: 0 }, stores), 'next');
  await assert.rejects(check(proposal, stores), /预算字段/);
  assert.equal(await check({ budgetDeltaCny: 900 }), 'next'); // 旧诊断只记录增量。
  assert.equal(await check(proposal), 'next');
}));

test('归因角色在真实装配后只写授权目录，并按任务加载诊断和复盘规则', async () => fixture(async root => {
  const lock = await installPackage(packageDir, root);
  const pack = await lockedPackage(root, lock);
  const projectDir = path.join(root, 'workspace/growth-role');
  await initializeWorkspace(pack, projectDir);
  const definition = await roleDefinition(pack, 'growth', root);
  assert.deepEqual(definition.write, ['experiment', 'approvals']);
  const events = [];
  const tools = await piWorkTools({ root, projectDir, definition,
    allowedSkills: ['growth-diagnose', 'growth-summary'],
    allowedFiles: ['inputs/metrics-24h.json', 'experiment/diagnosis.json'],
    onProgress: event => events.push(event) });
  const loadSkill = tools.find(item => item.name === 'load_skill');
  const diagnose = JSON.parse((await loadSkill.execute('diagnose', { skill: 'growth-diagnose' })).content[0].text);
  const summary = JSON.parse((await loadSkill.execute('summary', { skill: 'growth-summary' })).content[0].text);
  assert.match(diagnose.content, /retention3s.*completionRate.*cpl.*spend.*leads/s);
  assert.match(diagnose.content, /L2.*scale-l3.*L3/s);
  assert.match(diagnose.content, /currentBudgetCny.*proposedBudgetCny.*budgetDeltaCny.*dailyBudgetCny/s);
  assert.match(summary.content, /last-approval-decision\.json/);
  assert.match(summary.content, /原提案与最终生效数值/);
  assert.deepEqual(events.filter(item => item.tool === 'Skill').map(item => item.file), ['team:growth-diagnose', 'team:growth-summary']);
  const write = tools.find(item => item.name === 'write_project');
  await assert.rejects(() => write.execute('forbidden-write', { file: 'inputs/metrics-24h.json', content: '{}' }), /不能写入/);
}));

test('offline fake Feishu workflow preserves slots, blocks forbidden copy, previews HTML and records L3 modification', async () => fixture(async root => {
  const lock = await installPackage(packageDir, root);
  const calls = [], feishu = fakeFeishu();
  const { engine } = makeEngine(root, lock, calls, feishu);
  const created = await engine.create({ package: lock, text: '用内置银发摄影资料完成四镜赛马演示', options: { channel: 'feishu', reviewMode: 'workflow' } });
  let project = await engine.waitForIdle(created.id);
  const workspace = path.join(root, 'workspace', created.id);
  assert.equal(project.stage, 'confirm-blueprint');
  assert.equal(calls.find(c => c.stage === 'blueprint-extract').execution, 'pi');
  assert.equal(feishu.cards[0].bot, 'fake-strategist-bot');

  await press(engine, project, 'confirm');
  project = await engine.waitForIdle(created.id);
  assert.equal(project.stage, 'fix-rejected-slot');
  const rejected = await get(workspace, 'qc/qc-report.json');
  assert.equal(rejected.status, 'partial-reject');
  assert.deepEqual(rejected.passedSlots, [1, 2, 3]);
  assert.deepEqual(rejected.rejectedSlots, [4]);
  assert.equal(calls.find(c => c.stage === 'clip-qc').execution, 'pi');
  assert.equal(feishu.cards.at(-1).bot, 'fake-producer-bot');
  const raw = await get(workspace, 'inputs/raw-clip.json');
  const preserved = structuredClone(raw.slots.slice(0, 3));
  raw.slots[3] = { ...raw.slots[3], lighting: 'even', sharpness: 'clear', subjectVisible: true, description: '补传的第 4 镜价牌与到店动作清楚。' };
  delete raw.slots[3].defect;
  await put(workspace, 'inputs/raw-clip.json', raw);
  assert.deepEqual((await get(workspace, 'inputs/raw-clip.json')).slots.slice(0, 3), preserved);

  await press(engine, project, 'confirm');
  project = await engine.waitForIdle(created.id);
  assert.equal(project.stage, 'approve-scale-l3');
  assert.deepEqual(project.history.at(-1).outputs, ['diagnosis', 'approval-card']);
  assert.deepEqual(project.lastReviewTasks[0].outputs, ['diagnosis', 'approval-card']);
  const passed = await get(workspace, 'qc/qc-report.json');
  assert.equal(passed.status, 'pass');
  assert.deepEqual(passed.slots.slice(0, 3), rejected.slots.slice(0, 3));
  assert.deepEqual(calls.filter(c => c.stage === 'clip-qc').map(c => c.report.status), ['partial-reject', 'pass']);
  assert.deepEqual(calls.filter(c => c.stage === 'variants-render').map(c => c.status), ['blocked', 'ready']);
  assert.equal(calls.find(c => c.stage === 'variants-render').execution, 'sdk');
  assert.match(calls.find(c => c.status === 'blocked').data.variants[0].hookText, /绝对免费/);
  const variants = await get(workspace, 'creative/variants.json');
  assert.equal(variants.status, 'ready');
  assert.equal(variants.variants.length, 3);
  assert.equal(new Set(variants.variants.map(v => JSON.stringify(v.dedupSeed))).size, 3);
  const html = await readFile(path.join(workspace, 'creative/variants-preview.html'), 'utf8');
  assert.match(html, /aspect-ratio:9\/16/);
  assert.match(html, /safe-area/);
  assert.match(html, /dedupSeed 指纹对比/);
  assert.match(html, /data-index="2"/);
  assert.doesNotMatch(html, /https?:\/\/|(?:src|href)=["']\/\//i);
  for (const id of ids) assert.ok(html.includes(id));

  const diagnosis = await get(workspace, 'experiment/diagnosis.json');
  const metrics = await get(workspace, 'inputs/metrics-24h.json');
  assert.equal(diagnosis.action, 'scale-l3');
  assert.equal(diagnosis.riskLevel, 'L3');
  assert.equal(diagnosis.currentBudgetCny, 100);
  assert.equal(diagnosis.proposedBudgetCny, 1000);
  assert.deepEqual(diagnosis.variants, metrics.variants);
  assert.deepEqual(await validateGrowthDiagnosis(workspace), { ok: true, errors: [] });
  const invented = structuredClone(diagnosis);
  invented.variants[0].cpl = 41;
  await put(workspace, 'experiment/diagnosis.json', invented);
  assert.match((await validateGrowthDiagnosis(workspace)).errors.join('；'), /与原始指标不一致/);
  await put(workspace, 'experiment/diagnosis.json', diagnosis);
  assert.equal(calls.find(c => c.stage === 'growth-diagnose').execution, 'pi');
  const approvalEvidence = await get(workspace, 'approvals/approval-card.json');
  assert.equal(approvalEvidence.paramDiff.field, 'dailyBudgetCny');
  assert.deepEqual(approvalEvidence.paramDiff.before, { dailyBudgetCny: 100 });
  assert.deepEqual(approvalEvidence.paramDiff.after, { dailyBudgetCny: 1000 });
  const snapshot = (await engine.snapshot([created.id]))[0];
  assert.equal(snapshot.approvalCard.riskLevel, 'L3');
  assert.deepEqual(snapshot.currentActions, ['confirm', 'modify', 'reject']);
  assert.equal(snapshot.approvalCard.previewUrl, `http://127.0.0.1:4871/p/${created.id}/artifact/variants-preview`);
  assert.ok(feishu.cards.some(row => row.card.schema === '2.0' && row.bot === 'fake-growth-bot'));

  // The production URL uses 4871; bind the same isolated preview handler to an ephemeral
  // port in tests so an already running local service cannot make this suite flaky.
  const server = await startPreview({ root, assetsRoot: repo, flow: { packages: engine }, modelPort: 0, workbenchPort: 0 });
  try {
    const previewPath = new URL(snapshot.approvalCard.previewUrl).pathname;
    const response = await fetch(`http://127.0.0.1:${server.modelPort}${previewPath}`);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'text/html; charset=utf-8');
    assert.match(response.headers.get('content-security-policy'), /default-src 'none'/);
    assert.match(response.headers.get('content-security-policy'), /connect-src 'none'/);
    assert.equal(await response.text(), html);
    const otherOrigin = await fetch(`http://127.0.0.1:${server.workbenchPort}/p/${created.id}/artifact/variants-preview`);
    assert.equal(otherOrigin.status, 404);
  } finally { await server.close(); }

  await press(engine, project, 'modify', { modified_value: '500', feedback_note: '先用半额验证线索质量' });
  project = await engine.waitForIdle(created.id);
  assert.equal(project.stage, 'accept');
  const approvals = await get(workspace, 'context/approvals.json');
  const decision = await get(workspace, 'context/last-approval-decision.json');
  const feedback = (await readFile(path.join(root, 'data/eval-feedback.jsonl'), 'utf8')).trim().split('\n').map(JSON.parse);
  assert.equal(approvals.length, 3);
  const modified = approvals.find(row => row.action === 'modify');
  for (const row of [modified, decision, feedback.find(row => row.kind === 'approval-modify')]) {
    assert.deepEqual(row.before, { dailyBudgetCny: 100 });
    assert.deepEqual(row.after, { dailyBudgetCny: 500 });
  }
  assert.deepEqual(await get(workspace, 'experiment/diagnosis.json'), diagnosis);
  assert.deepEqual(await get(workspace, 'approvals/approval-card.json'), approvalEvidence);
  assert.deepEqual(await validateGrowthDiagnosis(workspace), { ok: true, errors: [] });
  assert.equal(decision.reason, '先用半额验证线索质量');
  assert.equal(feedback.length, 1);
  assert.equal(feedback[0].source, 'feishu-card');
  const report = await readFile(path.join(workspace, 'experiment/growth-report.md'), 'utf8');
  assert.match(report, /试点基线为 100 元，原提案为 1000 元，实际改参后为 500 元/);
  assert.equal(calls.find(c => c.stage === 'growth-summary').execution, 'pi');
  await press(engine, project, 'confirm');
  project = await engine.waitForIdle(created.id);
  assert.equal(project.stage, 'done');
  assert.equal(project.error, null);
}));

test('all four 24-hour demo scenarios switch under the deterministic diagnosis contract', async () => fixture(async root => {
  const sample = await readJson(path.join(packageDir, 'workspace/metrics-24h-scenarios.json'));
  assert.deepEqual(sample.scenarios.map(item => item.id), ['weak-hook', 'slow-middle', 'loss-stop', 'potential-winner']);
  assert.deepEqual(sample.variants, sample.scenarios[3].variants);
  for (const scenario of sample.scenarios) {
    for (const variant of scenario.variants) {
      assert.ok(variant.spend >= 50 && variant.spend <= 100, `${scenario.id}/${variant.variantId}: spend outside 50–100 CNY pilot range`);
      assert.equal(variant.cpl, variant.leads === 0 ? 0 : variant.spend / variant.leads, `${scenario.id}/${variant.variantId}: CPL does not match spend and leads`);
    }
  }
  assert.equal(sample.scenarios.find(item => item.id === 'loss-stop').variants[0].spend, 100);
  const workspace = path.join(root, 'workspace');
  for (const scenario of sample.scenarios) {
    await put(workspace, 'inputs/metrics-24h.json', { variants: scenario.variants, selectedScenario: scenario.id });
    await put(workspace, 'experiment/diagnosis.json', {
      variantId: scenario.focusVariantId, action: scenario.expectedAction,
      riskLevel: scenario.expectedAction === 'scale-l3' ? 'L3' : 'L2',
      budgetDeltaCny: scenario.expectedAction === 'scale-l3' ? 900 : 0,
      variants: scenario.variants,
    });
    if (scenario.expectedAction === 'scale-l3') await put(workspace, 'approvals/approval-card.json', {
      riskLevel: 'L3', impactScope: '杭州湖滨单店演示预算',
      triggerEvidence: '当前留存、完播和线索成本都达到团队演示线。',
      paramDiff: { field: 'dailyBudgetCny', before: { dailyBudgetCny: 100 }, after: { dailyBudgetCny: 1000 }, min: 100, max: 2000 },
      stopLossRule: '花费达到 100 元仍无线索时暂停。',
      rollbackPlan: '停止新增预算并恢复原 100 元测试基线。',
    });
    assert.deepEqual(await validateGrowthDiagnosis(workspace), { ok: true, errors: [] }, scenario.id);
  }
}));

test('reviewMode auto still waits at the L3 approval gate', async () => fixture(async root => {
  const source = path.join(root, 'source');
  await cp(packageDir, source, { recursive: true });
  const rawPath = path.join(source, 'workspace/raw-clip-defect.json');
  const raw = await readJson(rawPath);
  raw.slots[3] = { ...raw.slots[3], lighting: 'even', sharpness: 'clear', subjectVisible: true };
  delete raw.slots[3].defect;
  await writeFile(rawPath, JSON.stringify(raw, null, 2) + '\n');
  const lock = await installPackage(source, root);
  const calls = [], feishu = fakeFeishu();
  const { engine } = makeEngine(root, lock, calls, feishu);
  const created = await engine.create({ package: lock, text: '自动审核演示仍须人工决定 L3', options: { channel: 'feishu', reviewMode: 'auto' } });
  const project = await engine.waitForIdle(created.id);
  assert.equal(project.stage, 'approve-scale-l3');
  assert.equal(project.error, null);
  assert.equal(project.approvalCard.status, 'waiting');
  assert.equal(project.approvals.some(row => row.stage === 'approve-scale-l3'), false);
  assert.equal(calls.filter(row => row.stage === 'variants-render').length, 2);
  const snapshot = (await engine.snapshot([created.id]))[0];
  assert.deepEqual(snapshot.currentActions, ['confirm', 'modify', 'reject']);
}));
