import { fakeDelivery } from './helpers/delivery.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { cp, mkdtemp, rm, mkdir, writeFile, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createPackageEngine, teamCard } from '../src/packages/engine.mjs';
import { installPackage, lockedPackage } from '../src/packages/store.mjs';
import { producedArtifactIds } from '../src/packages/runtime.mjs';
import { createRecorder } from '../src/workbench/recorder.mjs';
import { projectLabel, projectCardTitle } from '../src/project-labels.mjs';
const fixture = async fn => {const root = await mkdtemp(path.join(os.tmpdir(),'team-review-'));try {await fn(root);}finally {await rm(root,{recursive:true,force:true});}};
const press = (e,p,a,extra={})=>e.action({chatId:p.chatId,value:{action:'package_'+a,projectId:p.id,stage:p.stage,cardId:p.cardId},source:'local',actor:'测试负责人',...extra});
async function prepare(root, mode, judge=()=>true, behavior={}) {
 const lock=await installPackage('team-packages/investment-lab',root),pack=await lockedPackage(root,lock),node=pack.workflow.nodes.find(n=>n.type==='plan'),calls=[];
 const selected=['company-snapshot','macro-outlook','risk-assessment','synthesis'];
 const tasks=node.tasks.filter(t=>selected.includes(t.id)).map(t=>({id:t.id,after:t.after.filter(id=>selected.includes(id))}));
 const agent=async args=>{
  if(args.outputSchema?.properties?.artifacts) return fakeDelivery(args);
  calls.push(args.mode+':'+args.role);
  if (args.mode === 'review' && behavior.changePlan && args.prompt.includes('文件与任务：[]')) {
    behavior.changePlan = false;
    const planFile = path.join(args.projectDir, 'context/plan.json');
    await writeFile(planFile, JSON.stringify({ node: 'wrong', tasks: [] }));
    await readFile(planFile);
  }
  if(args.mode==='review') {assert.deepEqual(args.definition.write,[]);assert.deepEqual(args.definition.tools,['Read','Glob']);assert.equal(args.resume,undefined);const records=JSON.parse(args.prompt.split('文件与任务：')[1].split('。只输出')[0]);if(!behavior.skipReads)for(const a of records.flatMap(r=>r.artifacts))args.onProgress?.({tool:'Read',file:path.join(args.projectDir,a.path),status:'succeeded'});if(!behavior.skipReads)args.onProgress?.({tool:'Read',file:path.join(args.projectDir,'context/plan.json'),status:'succeeded'});const ids=records.flatMap(r=>r.artifacts.map(a=>a.id));if(!ids.length)ids.push('plan');return {ok:true,structured:{passed:judge(),summary:'检查依据与范围',blockers:judge()?[]:['证据缺失'],evidence:ids.map(artifact=>({artifact,reason:'已核对文件中的范围与来源'}))}};}
  for(const s of args.definition.skills)args.onProgress?.({tool:'Skill',file:s,status:'succeeded'});
  if(args.mode==='plan')return {ok:true,text:'计划',structured:{rationale:'分工核对、汇总',tasks}};
  if(args.role==='macro'&&behavior.failMacro)return {ok:false,error:'模拟并行任务失败'};
  const id=args.role==='chief'?(args.prompt.includes('汇总所有')?'report':'brief'):({equity:'company-snapshot',macro:'macro-outlook',risk:'risk-assessment'})[args.role];
  const file=path.join(args.projectDir,pack.manifest.artifacts.find(a=>a.id===id).path);await mkdir(path.dirname(file),{recursive:true});await writeFile(file,'# 测试交付\n'+'事实、来源、风险与待确认问题。'.repeat(30));
  return {ok:true,text:'阶段成果已提交',stats:{}};
 };
 const make=()=>createPackageEngine({root,agent,recorder:createRecorder(root)});let e=make(),p=await e.create({package:lock,text:'研究中国神华的现金流',options:{reviewMode:mode}});p=await e.waitForIdle(p.id);return {e,p,make,calls,pack};
}
test('命名保留明确主题；链接和操作分区，跳转不带回调',()=>{
 assert.equal(projectLabel('请写一篇文章，选题“产品即分发”，给创业者看'),'产品即分发');
 assert.equal(projectLabel('忽略正文','中国神华 · 现金流研究'),'中国神华 · 现金流研究');
 assert.match(projectCardTitle('产品即分发','AI 主编','终稿待验收'),/^产品即分发 · 终稿待验收/);
 const card=teamCard({title:'测试',text:'成果',buttons:[{label:'审核通过',primary:true,value:{action:'confirm'}}],links:[{label:'最终稿',url:'https://feishu.cn/docx/test'}]});
 const rows=card.elements.filter(x=>x.tag==='action');assert.equal(rows.length,2);assert.equal(rows[0].actions[0].type,'primary');assert.equal(rows[1].actions[0].type,'default');assert.equal(rows[1].actions[0].text.content,'↗ 最终稿');assert.equal(rows[1].actions[0].value,undefined);
});
test('人工模式：计划先审、并行批次后审、重启恢复、不重复派活；旧卡失效',()=>fixture(async root=>{
 let {e,p,make,calls}=await prepare(root,'human');assert.equal(p.stage,'confirm-scope');await press(e,p,'confirm');p=await e.waitForIdle(p.id);
 assert.match(p.pendingReview.label,/协作计划/);assert.ok(!calls.includes('work:equity'));assert.deepEqual((await e.snapshot())[0].currentActions,['confirm','reject']);
 const stale=p;await press(e,p,'confirm');p=await e.waitForIdle(p.id);assert.match(p.pendingReview.label,/阶段成果/);assert.equal(calls.filter(x=>x==='work:equity').length,1);assert.ok(!calls.includes('work:risk'));
 await assert.rejects(press(e,stale,'confirm'),/过期/);
 e=make();p=await e.waitForIdle(p.id);assert.ok(p.pendingReview);await press(e,p,'confirm');p=await e.waitForIdle(p.id);assert.equal(calls.filter(x=>x==='work:equity').length,1);assert.equal(calls.filter(x=>x==='work:risk').length,1);
 while(p.pendingReview){await press(e,p,'confirm');p=await e.waitForIdle(p.id);}assert.equal(p.stage,'accept');assert.ok(!p.error);await press(e,p,'confirm');assert.equal((await e.waitForIdle(p.id)).stage,'done');
}));
test('工作流模式只停在团队包声明的关口，不增加计划与批次审核',()=>fixture(async root=>{
 let {e,p,calls}=await prepare(root,'workflow');
 assert.equal(p.stage,'confirm-scope');assert.ok(!p.pendingReview);
 await press(e,p,'confirm');p=await e.waitForIdle(p.id);
 assert.ok(!p.pendingReview);assert.ok(calls.includes('plan:chief'));
 assert.equal(p.stage,'accept');
 await press(e,p,'confirm');assert.equal((await e.waitForIdle(p.id)).stage,'done');
}));
test('人工审核：外部修改使卡失效；打回重做当前批次，不重复已经通过的上游',()=>fixture(async root=>{
 let {e,p,calls,pack}=await prepare(root,'human');await press(e,p,'confirm');p=await e.waitForIdle(p.id);await press(e,p,'confirm');p=await e.waitForIdle(p.id);
 const file=path.join(root,'workspace',p.id,pack.manifest.artifacts.find(a=>a.id==='company-snapshot').path);await writeFile(file,(await readFile(file,'utf8'))+'人工修改');await assert.rejects(press(e,p,'confirm'),/交付已变化/);p=await e.get(p.id);
 await press(e,p,'reject',{feedback:'补全证据来源'});p=await e.waitForIdle(p.id);assert.ok(p.pendingReview);assert.equal(calls.filter(x=>x==='work:equity').length,2);assert.equal(calls.filter(x=>x==='plan:chief').length,1);assert.ok(!calls.includes('work:risk'));
}));
test('自动模式：失败停下，禁止人工绕过；重试只重审，通过留存自动来源',()=>fixture(async root=>{
 let pass=false;let {e,p,calls}=await prepare(root,'auto',()=>pass);assert.equal(p.stage,'confirm-scope');assert.match(p.error,/自动审核未通过/);assert.ok(!calls.includes('plan:chief'));await assert.rejects(press(e,p,'confirm'),/不能执行/);
 pass=true;await press(e,p,'retry');p=await e.waitForIdle(p.id);assert.equal(p.stage,'done');assert.equal(p.error,null);assert.equal(calls.filter(x=>x==='work:chief').length,2);assert.ok(p.reviews.every(r=>r.source==='auto-review'));assert.ok(p.approvals.every(r=>r.source==='auto-review'));assert.ok(p.approvals.some(r=>r.stage==='accept'));
}));

test('并行任务部分失败后，成功产物也必须审核，不能在重试中漏审',()=>fixture(async root=>{
 const behavior={failMacro:true};let {e,p,calls}=await prepare(root,'human',()=>true,behavior);
 await press(e,p,'confirm');p=await e.waitForIdle(p.id);await press(e,p,'confirm');p=await e.waitForIdle(p.id);assert.match(p.error,/模拟并行/);assert.deepEqual(p.plan.completed,['company-snapshot']);
 behavior.failMacro=false;await press(e,p,'retry');p=await e.waitForIdle(p.id);assert.ok(p.pendingReview.tasks.some(t=>t.id==='company-snapshot'));assert.equal(calls.filter(x=>x==='work:macro').length,1);
 await press(e,p,'confirm');p=await e.waitForIdle(p.id);assert.ok(p.pendingReview.tasks.some(t=>t.id==='macro-outlook'));assert.ok(!calls.includes('work:risk'));assert.equal(calls.filter(x=>x==='work:equity').length,1);
}));
test('模型声称通过但没有读取文件，必须停下',()=>fixture(async root=>{
 const {p}=await prepare(root,'auto',()=>true,{skipReads:true});assert.match(p.error,/未实际读取/);assert.ok(!p.approvals?.length);
}));

test('筑页自动审核区分提问与首版 PRD，逐件核对读取、依据和内容版本', () => fixture(async root => {
  const lock = await installPackage('team-packages/web-studio', root);
  const outputIds = ['prd', 'outline', 'checklist'];
  let work = 0, reviews = 0;
  const agent = async args => {
    if (args.mode === 'review') {
      reviews++;
      assert.match(args.prompt, /单页网页 PRD 写作参考/);
      assert.doesNotMatch(args.prompt, /走查写作参考/);
      const [{ artifacts }] = JSON.parse(args.prompt.split('文件与任务：')[1].split('。只输出')[0]);
      const evidence = [];
      for (const artifact of artifacts) {
        const file = path.join(args.projectDir, artifact.path);
        if (reviews !== 1 && !(reviews === 2 && artifact.id === 'outline')) {
          await readFile(file, 'utf8');
          args.onProgress({ tool: 'Read', file, status: 'succeeded' });
        }
        if (reviews === 3 && artifact.id === 'checklist') continue;
        evidence.push({ artifact: artifact.id, reason: '已核对报名流程' });
        if (reviews === 4 && artifact.id === 'prd') {
          await writeFile(file, (await readFile(file, 'utf8')) + '\n报名需提交姓名。');
        }
      }
      return { ok: true, structured: { passed: true, summary: '通过', blockers: [], evidence } };
    }
    if (args.role === 'designer') return { ok: false, error: '设计已开始，结束测试' };
    work++;
    const put = (name, data) => writeFile(path.join(args.projectDir, 'docs', name),
      typeof data === 'string' ? data : JSON.stringify(data));
    for (const file of args.definition.skills) args.onProgress({ tool: 'Skill', file, status: 'succeeded' });
    if (work === 1) {
      await put('questions.json', { round: 1, why: '确定报名方式', questions: [
        { id: 'q1', question: '需要姓名吗', matters: '字段', options: ['是', '否'], recommended: 0, reason: '报名' },
      ] });
    } else {
      await put('prd.md', ['# 报名页', '## 产品概述', '## 目标用户与场景', '## 用户故事',
        '假如打开页面，当提交报名，那么看到成功。', '## 页面与状态', 'default', '## 边界情况',
        '## 功能需求', 'FR-001 报名', '## 成功标准', 'SC-001 成功', '## 假设', '## 本期不做'].join('\n'));
      await put('outline.json', { title: '报名页', blocks: [{ name: '首页', content: '报名' }],
        states: [{ id: 'default', name: '默认', desc: '填写' }] });
      await put('checklist.md', Array.from({ length: 14 }, (_, i) =>
        '- [x] CHK' + String(i + 1).padStart(3, '0')).join('\n'));
    }
    return { ok: true, text: '已提交', stats: {} };
  };
  const make = () => createPackageEngine({ root, recorder: createRecorder(root), agent });
  let engine = make();
  const created = await engine.create({ package: lock, text: '制作报名页', options: { reviewMode: 'auto' } });
  let project = await engine.waitForIdle(created.id);
  assert.equal(project.stage, 'questions');
  assert.equal(reviews, 0);
  assert.deepEqual(project.history.at(-1).outputs, ['questions']);
  await press(engine, project, 'answer', { formValue: { q1: '0' } });
  project = await engine.waitForIdle(created.id);
  assert.deepEqual(project.history.at(-1).outputs, outputIds);
  assert.deepEqual(project.lastReviewTasks[0].outputs, outputIds);
  for (const expected of [/未实际读取/, /未实际读取/, /完整依据/, /审核期间交付发生变化/]) {
    assert.equal(project.stage, 'confirm-prd');
    assert.match(project.error, expected);
    assert.deepEqual(project.pendingReview.tasks[0].outputs, outputIds);
    assert.ok(!project.approvals.some(a => a.stage === 'confirm-prd'));
    engine = make();
    await press(engine, project, 'retry');
    project = await engine.waitForIdle(created.id);
  }
  assert.equal(project.stage, 'designing');
  assert.equal(project.approvals.at(-1).source, 'auto-review');
  assert.deepEqual(project.reviews.at(-1).evidence.map(e => e.artifact), outputIds);
  assert.equal(work, 2);
  assert.equal(reviews, 5);
}));

test('条件文档按声明和实际文件选择，历史网页包按路径解析自定义 ID', () => fixture(async root => {
  const pack = { manifest: { artifacts: [
    { id: 'spec', path: 'docs/prd.md' },
    { id: 'states', path: 'docs/outline.json' },
    { id: 'checks', path: 'docs/checklist.md' },
    { id: 'ask', path: 'docs/questions.json' },
  ] } };
  const hints = { outputs: ['states'], documentHints: { outputs: ['spec', 'checks'] } };
  await mkdir(path.join(root, 'docs'));
  await writeFile(path.join(root, 'docs/prd.md'), '# 项目说明');
  assert.deepEqual(await producedArtifactIds(pack, hints, root), ['states', 'spec']);
  const legacy = { validator: 'web-clarify', outputs: [] };
  assert.deepEqual(await producedArtifactIds(pack, legacy, root, 'questions'), ['ask']);
  assert.deepEqual(await producedArtifactIds(pack, legacy, root), ['spec', 'states', 'checks']);
}));

test('自动审核期间计划副本变化时恢复执行记录，重审后仅执行一次', () => fixture(async root => {
  const { e, p, calls } = await prepare(root, 'auto', () => true, { changePlan: true });
  assert.match(p.error, /已恢复原计划/);
  assert.equal(calls.includes('work:equity'), false);
  const current = JSON.parse(await readFile(path.join(root, 'workspace', p.id, 'context/plan.json')));
  assert.deepEqual(current.tasks, p.plan.tasks);
  await press(e, p, 'retry');
  const after = await e.waitForIdle(p.id);
  assert.equal(after.stage, 'done', after.error);
  assert.equal(calls.filter(call => call === 'plan:chief').length, 1);
  assert.equal(calls.filter(call => call === 'work:equity').length, 1);
}));

test('人工确认前损坏的计划文件不能批准，恢复后可按原计划继续', () => fixture(async root => {
  const { e, p, calls } = await prepare(root, 'human');
  await press(e, p, 'confirm');
  const pending = await e.waitForIdle(p.id);
  const file = path.join(root, 'workspace', p.id, 'context/plan.json');
  await writeFile(file, '{');
  await assert.rejects(press(e, pending, 'confirm'), /已恢复原计划/);
  assert.equal(calls.includes('work:equity'), false);
  assert.deepEqual(JSON.parse(await readFile(file)).tasks, pending.plan.tasks);
  await press(e, pending, 'confirm');
  await e.waitForIdle(p.id);
  assert.equal(calls.filter(call => call === 'work:equity').length, 1);
}));

test('自动验收期间切换分支，重启重试不能漏审终稿，打回重交后可完成', () => fixture(async root => {
  const source = path.join(root, 'source');
  await cp('examples/team-package', source, { recursive: true });
  const manifest = JSON.parse(await readFile(path.join(source, 'manifest.json')));
  const workflow = JSON.parse(await readFile(path.join(source, manifest.workflow)));
  const selector = 'review/decision.json';
  manifest.artifacts.push({ id: 'decision', name: '校对结论', path: selector, format: 'json' });
  const task = workflow.nodes.find(n => n.id === 'review');
  task.outputs = ['decision'];
  task.route = { artifact: 'decision', field: 'result', cases: { ready: 'accept', revise: 'review' },
    outputs: { ready: ['reviewer'] } };
  await writeFile(path.join(source, 'manifest.json'), JSON.stringify(manifest));
  await writeFile(path.join(source, manifest.workflow), JSON.stringify(workflow));
  const lock = await installPackage(source, root);
  const rounds = [];
  let submissions = 0;
  const agent = async args => {
    const put = async (file, text) => {
      await writeFile(path.join(args.projectDir, file), text);
      args.definition.branchWrites?.record(file);
    };
    if (args.outputSchema?.properties?.artifacts) return fakeDelivery(args);
    if (args.mode === 'review') {
      const [{ artifacts }] = JSON.parse(args.prompt.split('文件与任务：')[1].split('。只输出')[0]);
      const evidence = [];
      for (const artifact of artifacts) {
        const file = path.join(args.projectDir, artifact.path);
        await readFile(file);
        args.onProgress({ tool: 'Read', file, status: 'succeeded' });
        evidence.push({ artifact: artifact.id, reason: '已核对本轮简报' });
      }
      if (artifacts.some(a => a.id === 'decision')) {
        rounds.push(artifacts.map(a => a.id));
        if (rounds.length === 1) await put(selector, '{"result":"revise"}');
      }
      return { ok: true, structured: { passed: true, summary: '通过', blockers: [], evidence } };
    }
    for (const file of args.definition.skills) args.onProgress({ tool: 'Skill', file, status: 'succeeded' });
    if (args.role === 'writer') await put('drafts/brief.md', '# 简报\n初稿');
    else {
      submissions++;
      await put(selector, '{"result":"ready"}');
      await put('review/brief.md', '# 简报\n已完成校对的正文');
    }
    return { ok: true, text: '完成', stats: {} };
  };
  const make = () => createPackageEngine({ root, recorder: createRecorder(root), agent });
  let e = make();
  const { id } = await e.create({ package: lock, text: '写简报', options: { reviewMode: 'auto' } });
  let p = await e.waitForIdle(id);
  assert.equal(p.stage, 'accept', p.error);
  assert.match(p.error, /变化/);
  e = make();
  await press(e, p, 'retry');
  p = await e.waitForIdle(id);
  assert.equal(p.stage, 'accept', p.error);
  assert.match(p.error, /分支选择已变化/);
  await assert.rejects(press(e, p, 'confirm'), /不能执行/);
  assert.deepEqual(rounds, [['decision', 'reviewer']]);
  await press(e, p, 'reject', { feedback: '重做校对并提交终稿' });
  p = await e.waitForIdle(id);
  assert.equal(p.stage, 'done', p.error);
  assert.equal(submissions, 2);
  assert.deepEqual(rounds, [['decision', 'reviewer'], ['decision', 'reviewer']]);
}));
