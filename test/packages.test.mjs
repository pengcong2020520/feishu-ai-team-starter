import { fakeDelivery } from './helpers/delivery.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile, writeFile, mkdir, cp, symlink } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { loadPackage, validateDocumentProfiles, installPackage, exportPackage, lockedPackage, latestPackages } from '../src/packages/store.mjs';
import { createProjectState } from '../src/packages/project-state.mjs';
import { validateDefinition, validatePlan } from '../src/packages/schema.mjs';
import { createPackageEngine, isFinalDocument } from '../src/packages/engine.mjs';
import { createRecorder } from '../src/workbench/recorder.mjs';
import { createProjectManager } from '../src/projects/manager.mjs';
import { createRunAgent } from '../src/agents/run.mjs';
import { piWorkTools } from '../src/agents/pi-work.mjs';
import { roleDefinition } from '../src/packages/runtime.mjs';
import { installNewtype } from '../src/packages/newtype.mjs';
import { saveResearchEvidence, readResearchEvidence } from '../src/packages/evidence.mjs';
import { publicAddress, extractText } from '../src/packages/research.mjs';
import { bindRole, extraCredentials } from '../src/packages/bindings.mjs';
import { createTeam } from '../src/team.mjs';
import { startPreview } from '../src/preview.mjs';
import { createPackageLobby } from '../src/packages/lobby.mjs';
import { createDirectory } from '../src/projects/directory.mjs';

const stats = { turns: 1, durationMs: 1, inputTokens: 1, outputTokens: 1 };
const fixture = async fn => { const root = await mkdtemp(path.join(os.tmpdir(), 'team-package-test-')); try { return await fn(root); } finally { await rm(root, { recursive: true, force: true }); } };
function assertTaskDocumentProfiles(pack) {
  const tasks = pack.workflow.nodes.flatMap(node => node.type === 'plan' ? node.tasks : node.type === 'task' ? [node] : []);
  for (const task of tasks) for (const id of [...task.outputs, ...(task.documentHints?.outputs || [])]) {
    const artifact = pack.manifest.artifacts.find(item => item.id === id);
    if (artifact?.format !== 'markdown') continue;
    const skills = task.documentHints?.outputs.includes(id) ? task.documentHints.skills : task.skills;
    const profiles = skills.flatMap(skillId => pack.manifest.skills.find(skill => skill.id === skillId)?.resources || [])
      .filter(file => file.endsWith('/references/document-profile.md'));
    assert.ok(profiles.length, `${pack.manifest.id}: ${task.id} 缺少 ${artifact.path} 的 Skill 写作参考`);
    assert.ok(profiles.some(file => pack.files.get(file)?.toString().includes(artifact.path)), `${pack.manifest.id}: ${artifact.path} 未出现在专属参考中`);
  }
}
test('当前内置团队包的 Markdown 交付逐项引用自己的 Skill 写作参考', async () => {
  for (const id of ['web-studio', 'app-studio', 'investment-lab'])
    assertTaskDocumentProfiles(await loadPackage(`team-packages/${id}`));
});
test('新安装和分享拒绝缺少专属写作参考的包，旧包仍可只读加载', () => fixture(async root => {
  const source = path.join(root, 'old-source');
  await cp('examples/team-package', source, { recursive: true });
  const file = path.join(source, 'manifest.json');
  const manifest = JSON.parse(await readFile(file, 'utf8'));
  manifest.skills.find(skill => skill.id === 'writer-method').resources = [];
  await writeFile(file, JSON.stringify(manifest));
  const old = await loadPackage(source);
  assert.throws(() => validateDocumentProfiles(old), /drafts\/brief\.md.*写作参考/);
  await assert.rejects(installPackage(source, root), /drafts\/brief\.md.*写作参考/);
  await assert.rejects(exportPackage(source, path.join(root, 'share.team.json')), /drafts\/brief\.md.*写作参考/);
}));
test('安装时拒绝空白或超过运行时上限的文档写作参考', () => fixture(async root => {
  const source = path.join(root, 'bad-profile');
  await cp('examples/team-package', source, { recursive: true });
  const profile = path.join(source, 'skills/writer-method/references/document-profile.md');
  for (const content of ['  \n', `${'正文'.repeat(4001)}\n`]) {
    await writeFile(profile, content);
    await assert.rejects(installPackage(source, root), /文档写作参考必须为 1～8000 字符/);
  }
}));
test('必交和条件 Markdown 同处一个节点时，两种 Skill 写作参考都传给角色', () => fixture(async root => {
  const source = path.join(root, 'web-source');
  await cp('team-packages/web-studio', source, { recursive: true });
  const file = path.join(source, 'collaboration/workflow.json');
  const workflow = JSON.parse(await readFile(file, 'utf8'));
  const clarify = workflow.nodes.find(node => node.id === 'clarifying');
  clarify.skills = ['prd-spec'];
  clarify.outputs = ['prd'];
  clarify.documentHints = { skills: ['spec-checklist'], outputs: ['checklist'] };
  await writeFile(file, JSON.stringify(workflow));
  const lock = await installPackage(source, root), calls = [];
  const engine = createPackageEngine({ root, agent: async args => {
    if (args.mode === 'work') calls.push(args);
    return { ok: false, error: '测试到此停止', stats };
  } });
  const project = await engine.create({ package: lock, text: '验证文档参考选择' });
  await engine.waitForIdle(project.id);
  assert.deepEqual(calls[0].documentSkills, ['prd-spec', 'spec-checklist']);
  assert.deepEqual(calls[0].documentOutputs, ['docs/prd.md', 'docs/checklist.md']);
  assert.deepEqual(calls[0].taskOutputs, ['docs/prd.md']);
}));
test('最终飞书文档按声明的交付物识别，不依赖 report 目录', async () => {
  const pack = await loadPackage('team-packages/web-studio');
  assert.equal(isFinalDocument(pack, { artifactId: 'site' }), true);
  assert.equal(isFinalDocument(pack, { artifactId: 'prd' }), false);
});
const put = async (dir, file, value) => { await mkdir(path.dirname(path.join(dir, file)), { recursive: true }); await writeFile(path.join(dir, file), typeof value === 'string' ? value : JSON.stringify(value)); };
const fake = async args => {
  if(args.outputSchema?.properties?.artifacts) return fakeDelivery(args);
  if (args.mode === 'chat') return { ok: true, text: '只读讨论', structured: { reply: '只读讨论', proposal: { action: 'none', detail: '' } }, stats };
  for (const s of args.definition.skills) args.onProgress?.({ tool: 'Skill', file: s, status: 'succeeded' });
  const out = args.role === 'writer' ? 'drafts/brief.md' : 'review/brief.md';
  await put(args.projectDir, out, `# 简报\n${path.basename(args.projectDir)}\n目标、事实、待确认事项`);
  return { ok: true, text: '完成', sessionId: `${path.basename(args.projectDir)}-${args.role}`, stats };
};
const press = async (engine, p, action, extra = {}) => engine.action({ chatId: p.chatId, value: { action: `package_${action}`, projectId: p.id, stage: p.stage, cardId: p.cardId }, ...extra });

test('团队包引擎把正式任务与阶段变化记入项目事件账本', () => fixture(async root => {
  const lock = await installPackage('examples/team-package', root);
  const engine = createPackageEngine({ root, recorder: createRecorder(root), agent: fake });
  let project = await engine.create({ package: lock, text: '编写简报' });
  project = await engine.waitForIdle(project.id);
  const events = await engine.events(project.id);
  assert.ok(events.some(event => event.type === 'project.created'));
  assert.ok(events.some(event => event.type === 'task.completed' && event.actor === 'writer'));
  assert.ok(events.some(event => event.type === 'stage.changed'));
  assert.ok(events.every(event => event.projectId === project.id));
}));

test('飞书入站事件按消息 ID 去重，并只进入所属项目', () => fixture(async root => {
  const lock = await installPackage('examples/team-package', root);
  const engine = createPackageEngine({ root, recorder: createRecorder(root), agent: fake });
  const first = await engine.create({ package: lock, text: '甲项目' });
  const second = await engine.create({ package: lock, text: '乙项目' });
  await engine.waitForIdle(first.id);
  await engine.waitForIdle(second.id);
  const event = { chatId: first.chatId, source: 'feishu', messageId: 'm1',
    actor: '负责人', authority: 'administrator', text: '把甲项目标题改短' };
  assert.equal(await engine.ingestDiscussion(event), true);
  assert.equal(await engine.ingestDiscussion(event), false);
  assert.equal((await engine.events(first.id)).filter(item => item.type === 'message.received').length, 1);
  assert.equal((await engine.events(second.id)).filter(item => item.type === 'message.received').length, 0);
}));

test('正式角色先读取本任务简报，完整讨论仍在项目工作区', () => fixture(async root => {
  const lock = await installPackage('examples/team-package', root);
  let workPrompt = '';
  const engine = createPackageEngine({ root, recorder: createRecorder(root), agent: async args => {
    if (args.mode === 'work') workPrompt = args.prompt;
    return fake(args);
  } });
  const project = await engine.create({ package: lock, text: '为海豚项目写简报' });
  await engine.waitForIdle(project.id);
  const brief = await readFile(path.join(root, 'workspace', project.id, 'context/current-writer.md'), 'utf8');
  assert.match(brief, /为海豚项目写简报/);
  assert.match(workPrompt, /先读 context\/current-writer.md/);
  assert.doesNotMatch(workPrompt, /先读 context\/discussion.md/);
  assert.match(await readFile(path.join(root, 'workspace', project.id, 'context/discussion.md'), 'utf8'), /海豚项目/);
}));

test('看板复用已校验的包，工作流动作仍重新核对锁定摘要', () => fixture(async root => {
  const lock = await installPackage('examples/team-package', root);
  const engine = createPackageEngine({ root, agent: fake });
  let project = await engine.create({ package: lock, text: '缓存与锁定验证' });
  project = await engine.waitForIdle(project.id);
  assert.equal((await engine.snapshot())[0].definition.hash, lock.hash);
  const workflow = path.join(lock.directory, 'collaboration/workflow.json');
  await writeFile(workflow, `${await readFile(workflow, 'utf8')}\n`);
  assert.equal((await engine.snapshot())[0].definition.hash, lock.hash);
  await assert.rejects(() => press(engine, project, 'confirm'), /团队包内容已变化/);
  await assert.rejects(() => createPackageEngine({ root, agent: fake }).snapshot(), /团队包内容已变化/);
}));

test('服务恢复仅接续崩溃前任务，不批准待审、恢复手工停下或反复重启的项目',()=>fixture(async root=>{
 const lock=await installPackage('examples/team-package',root),initial=createPackageEngine({root,agent:fake});
 const created=await initial.create({package:lock,text:'恢复验证'});await initial.waitForIdle(created.id);
 const store=createProjectState(root),base=await store.load();
 for(const scenario of ['gate','interrupted','startup-failure','stopped','failed','cooldown']){
  const state=structuredClone(base),p=state.projects[0];let calls=0;
  if(scenario!=='gate'){p.stage='review';p.busy=true;p.error=scenario==='failed'?'业务错误':null;}
  if(scenario==='stopped')p.stopRequested=true;if(scenario==='cooldown')p.lastAutoRecovery=new Date().toISOString();
  store.put(p);
  const create=()=>createPackageEngine({root,agent:async args=>{
  if(args.outputSchema?.properties?.artifacts) return fakeDelivery(args);calls++;return fake(args);}});
  let engine=create();if(scenario==='startup-failure'){await engine.list();engine=create();}
  await engine.resumeInterrupted();await engine.resumeInterrupted();const end=await engine.waitForIdle(p.id);
  assert.equal(calls,['interrupted','startup-failure'].includes(scenario)?1:0,scenario);assert.equal(end.approvals?.length||0,0);
  if(['interrupted','startup-failure'].includes(scenario)){assert.equal(end.stage,'accept');assert.ok(end.lastAutoRecovery);assert.equal(end.recoveryPending,false);}
  if(scenario==='gate')assert.equal(end.stage,'scope');
 }
}));

test('十分钟接续按真人和项目隔离，只有单角色点名建立上下文，不能把好的当批准',()=>fixture(async root=>{
  const lock=await installPackage('examples/team-package',root),directory=createDirectory(root),calls=[];
  const alice=await directory.observe({unionId:'alice'},'甲');await directory.observe({unionId:'bob'},'乙');
  const projects={directory,prepare:async({projectId})=>({id:projectId,chatId:`web:${projectId}`,name:'测试'}),authorize:async()=>({ok:true}),syncContext:async()=>{},notice:async()=>''};
  const engine=createPackageEngine({root,projects,recorder:createRecorder(root),agent:async args=>{
  if(args.outputSchema?.properties?.artifacts) return fakeDelivery(args);if(args.mode==='chat')calls.push(args.prompt);return fake(args);}});
  let p=await engine.create({package:lock,text:'甲项目'});p=await engine.waitForIdle(p.id);
  let other=await engine.create({package:lock,text:'乙项目'});other=await engine.waitForIdle(other.id);
  const base={chatId:p.chatId,chatType:'group',source:'feishu',senderType:'user',identity:{unionId:'alice'}};
  await engine.message({...base,role:'writer',mentionCount:1,messageId:'m1',text:'先讨论'});await engine.waitForIdle(p.id);
  await engine.followup({...base,messageId:'m2',text:'好的'});await engine.waitForIdle(p.id);assert.equal(calls.length,2);assert.equal((await engine.get(p.id)).stage,'scope');
  assert.equal((await engine.followup({...base,chatId:other.chatId,messageId:'m3',text:'别混项目'})).ignored,true);
  assert.equal((await engine.followup({...base,identity:{unionId:'bob'},messageId:'m4',text:'别接他人'})).ignored,true);
  await engine.followup({...base,text:'结束对话'});assert.equal((await engine.followup({...base,messageId:'m5',text:'不再接续'})).ignored,true);
  await engine.message({...base,role:'writer',mentionCount:2,messageId:'m6',text:'多人讨论'});await engine.waitForIdle(p.id);assert.equal((await engine.followup({...base,text:'接给谁'})).ignored,true);
  await engine.message({...base,role:'writer',mentionCount:1,messageId:'m7',text:'重新点名'});await engine.waitForIdle(p.id);
  const store=createProjectState(root),saved=await store.load();saved.projects.find(x=>x.id===p.id).conversationFocus[alice.id].at=Date.now()-600001;store.put(saved.projects.find(x=>x.id===p.id));
  const restarted=createPackageEngine({root,projects,agent:fake});assert.equal((await restarted.followup({...base,text:'已过期'})).ignored,true);
}));

test('完成项目中的新写作目标与后续补充可提出开工卡，仍由原关口确认且不污染旧流程', () => fixture(async root => {
  const lock=await installPackage('examples/team-package',root),recorder=createRecorder(root),requests=[];let chats=0;
  const engine=createPackageEngine({root,recorder,agent:async args=>{
  if(args.outputSchema?.properties?.artifacts) return fakeDelivery(args);
    if(args.mode!=='chat')return fake(args);
    chats++;assert.match(args.prompt,/AI 爱好者/);assert.doesNotMatch(args.prompt,/先读 context\/discussion/);
    return {ok:true,structured:{reply:'信息已齐，确认后建新项目。',proposal:{action:'start',detail:'产品即分发；AI 爱好者；2000字以内；联网核实。'}},stats};
  }});
  engine.newProject=async event=>{requests.push(event);return true;};
  let p=await engine.create({package:lock,text:'旧项目'});p=await engine.waitForIdle(p.id);
  await press(engine,p,'confirm');p=await engine.waitForIdle(p.id);await press(engine,p,'confirm');p=await engine.waitForIdle(p.id);
  await engine.message({chatId:p.chatId,role:'writer',text:'好的，我现在想写一篇关于产品即分发的文章',source:'local'});
  assert.equal(requests.length,1);assert.equal(chats,0);assert.equal(requests[0].sourceProjectId,p.id);
  await recorder.add(p.chatId,{kind:'user',text:'主要读者是 AI 爱好者，2000 字以内，需要联网。'});
  await engine.message({chatId:p.chatId,role:'writer',text:'按刚才补充的继续',source:'local'});await engine.waitForIdle(p.id);
  assert.equal(requests.length,2);assert.match(requests[1].text,/2000/);assert.equal((await engine.get(p.id)).stage,'done');
  await engine.message({chatId:p.chatId,role:'reviewer',text:'按刚才补充的继续'});await engine.waitForIdle(p.id);assert.equal(requests.length,2);
}));

test('同群出现新项目讨论后，旧项目问答仍收到原始目标和已落地成品标题', () => fixture(async root => {
  const lock = await installPackage('examples/team-package', root), recorder = createRecorder(root);
  let prompt;
  const engine = createPackageEngine({ root, recorder, agent: async args => {
    if (args.mode === 'chat') { prompt = args.prompt; return fake(args); }
    return fake(args);
  } });
  let p = await engine.create({ package: lock, text: '青禾软件演示简报' });
  p = await engine.waitForIdle(p.id);
  await press(engine, p, 'confirm'); p = await engine.waitForIdle(p.id);
  await press(engine, p, 'confirm'); p = await engine.waitForIdle(p.id);
  assert.equal(p.stage, 'done');
  await writeFile(path.join(root, 'workspace', p.id, 'review/brief.md'), '# 简报\n仅使用青禾演示材料，没有外部来源或页码。');
  await recorder.add(p.chatId, { kind: 'user', text: '另起一个中国神华研究项目' });
  await engine.message({ chatId: p.chatId, role: 'writer', text: '当前这个项目最终交付了什么？' });
  await engine.waitForIdle(p.id);
  assert.match(prompt, /当前项目的原始目标：青禾软件演示简报/);
  assert.match(prompt, /当前项目已落地的最终产物证据[\s\S]*AI 校对员交付：简报/);
  assert.match(prompt, /仅使用青禾演示材料，没有外部来源或页码/);
  assert.match(prompt, /另起一个中国神华研究项目/);
  assert.match(prompt, /群内后来提起的其他新项目不属于本项目/);
}));

test('群聊排队与超时有独立回执，重试只重答原问题，不改变任务阶段或确认卡', () => fixture(async root => {
  const lock=await installPackage('examples/team-package',root),recorder=createRecorder(root);let chats=0,work=0;
  const engine=createPackageEngine({root,recorder,agent:async args=>{
  if(args.outputSchema?.properties?.artifacts) return fakeDelivery(args);
    if(args.mode!=='chat'){work++;return fake(args);}
    chats++;assert.equal(args.prompt.includes('读者怎么定'),true);assert.equal(args.queueTimeoutMs,300000);
    args.onQueued?.(true);
    assert.equal((await engine.snapshot())[0].liveActivities[0].status,'queued');
    if(chats===1)return {ok:false,queueTimedOut:true,error:'等待执行名额超时',stats};
    args.onQueued?.(false);assert.equal((await engine.snapshot())[0].liveActivities[0].status,'running');return {ok:true,structured:{reply:'建议面向 AI 爱好者。',proposal:{action:'none',detail:''}},stats};
  }});
  let p=await engine.create({package:lock,text:'当前项目'});p=await engine.waitForIdle(p.id);const cardId=p.cardId;
  await engine.message({chatId:p.chatId,role:'writer',text:'读者怎么定'});p=await engine.waitForIdle(p.id);
  assert.equal(p.lastChatFailure.queueTimedOut,true);assert.equal(p.stage,'scope');assert.equal(p.cardId,cardId);assert.equal(p.error,null);
  const cards=(await recorder.list(p.chatId)).filter(r=>r.card);assert.ok(cards.some(r=>r.card.title.includes('排队')));assert.match(cards.at(-1).card.text.join(''),/尚未开始回答/);
  await engine.message({chatId:p.chatId,role:'writer',text:'重试'});p=await engine.waitForIdle(p.id);
  assert.deepEqual((await engine.snapshot())[0].liveActivities,[]);assert.equal(chats,2);assert.equal(work,1);assert.equal(p.lastChatFailure,undefined);assert.equal(p.cardId,cardId);
}));

test('冗长模型交付保留完整工作区交接，群聊与确认卡只显示可读摘要', () => fixture(async root => {
  const lock = await installPackage('examples/team-package', root), recorder = createRecorder(root);
  const raw = '# 实际结果\n已整理好简报。\n调用 SDK Skill team:writer-method 并写入 drafts/brief.md。\n关键数据仍待核实。';
  const engine = createPackageEngine({ root, recorder, agent: async args => ({ ...await fake(args), text: raw }) });
  const initial = await engine.create({ package: lock, text: '简报' }), p = await engine.waitForIdle(initial.id);
  assert.equal(p.stage,'scope');assert.match(p.lastReply,/关键数据仍待核实/);assert.doesNotMatch(p.lastReply,/SDK|drafts\/|team:/);
  assert.equal(p.history[0].result,raw);
  const history=JSON.parse(await readFile(path.join(root,'workspace',p.id,'context/task-history.json'),'utf8'));assert.equal(history[0].result,raw);
  const discussion=await readFile(path.join(root,'workspace',p.id,'context/discussion.md'),'utf8');assert.doesNotMatch(discussion,/调用 SDK|drafts\/brief.md/);
  const cards=(await recorder.list(p.chatId)).filter(r=>r.card);assert.match(cards.at(-1).card.text.join(' '),/待核实/);assert.doesNotMatch(cards.at(-1).card.text.join(' '),/SDK|drafts\//);
}));

test('进入后续任务后，进度卡不复用上一任务等待验收的回复', () => fixture(async root => {
  const lock = await installPackage('examples/team-package', root), recorder = createRecorder(root);
  let started, release;
  const running = new Promise(resolve => { started = resolve; });
  const held = new Promise(resolve => { release = resolve; });
  const engine = createPackageEngine({ root, recorder, agent: async args => {
  if(args.outputSchema?.properties?.artifacts) return fakeDelivery(args);
    if (args.role === 'reviewer') { started(); await held; }
    return { ...await fake(args), text: '上一任务成果已提交，现在等待你验收。' };
  } });
  let p = await engine.create({ package: lock, text: '检查进度状态' }); p = await engine.waitForIdle(p.id);
  await press(engine, p, 'confirm'); await running;
  try {
    const card = (await recorder.list(p.chatId)).filter(row => row.card).at(-1).card;
    assert.match(card.text.join('\n'), /正在进行/);
    assert.doesNotMatch(card.text.join('\n'), /上一任务|等待你验收/);
    assert.ok(card.buttons.some(button => button.label === '停下'));
  } finally { release(); await engine.waitForIdle(p.id); }
}));

test('Skill 只有尝试没有成功结果，即使交付文件有效也停下，重试成功后放行', () => fixture(async root => {
  const lock = await installPackage('examples/team-package', root);
  let calls = 0;
  const engine = createPackageEngine({ root, recorder: createRecorder(root), agent: async args => {
  if(args.outputSchema?.properties?.artifacts) return fakeDelivery(args);
    calls++;
    for (const s of args.definition.skills) args.onProgress?.({ tool: 'Skill', file: s, ...(calls > 1 ? { status: 'succeeded' } : {}) });
    await put(args.projectDir, 'drafts/brief.md', '# 有效简报\n目标、事实、待确认事项均已交付。');
    return { ok: true, text: '已交付', sessionId: 'same-role-session', stats };
  } });
  let p = await engine.create({ package: lock, text: '检验实际技能调用' });
  p = await engine.waitForIdle(p.id);
  assert.equal(p.stage, 'draft');
  assert.match(p.error, /本步必需技能未加载成功/);
  await press(engine, p, 'retry');
  p = await engine.waitForIdle(p.id);
  assert.equal(p.stage, 'scope');
  assert.equal(p.error, null);
  assert.equal(calls, 2);
}));

test('重试执行时显示进度和停下按钮，同时将上次错误传给 Agent', () => fixture(async root => {
  const lock = await installPackage('examples/team-package', root);
  const recorder = createRecorder(root);
  let calls = 0, started, release;
  const running = new Promise(resolve => { started = resolve; });
  const held = new Promise(resolve => { release = resolve; });
  const engine = createPackageEngine({ root, recorder, agent: async args => {
  if(args.outputSchema?.properties?.artifacts) return fakeDelivery(args);
    if (++calls === 1) return { ok: false, text: '', error: '原始交付错误', stats };
    assert.match(args.prompt, /上次未通过：原始交付错误/);
    args.control.stop = release;
    started(); await held;
    return { ok: false, text: '', error: '用户让它停下了', stopped: true, stats };
  } });
  let p = await engine.create({ package: lock, text: '失败后重试再停下' });
  p = await engine.waitForIdle(p.id);
  await press(engine, p, 'retry'); await running;
  const active = (await engine.snapshot())[0];
  assert.equal(active.busy, true); assert.equal(active.error, null);
  assert.deepEqual(active.currentActions, ['stop']);
  const cards = (await recorder.list(p.chatId)).filter(r => r.card);
  assert.doesNotMatch(cards.at(-1).card.title, /停下了/);
  await press(engine, active, 'stop');
  assert.match((await engine.waitForIdle(p.id)).error, /停下/);
}));

test('标准包校验拒绝未知角色/技能、越权产物、额外工具及无出口循环', async () => {
  const p = await loadPackage('examples/team-package');
  const mutate = fn => { const m = structuredClone(p.manifest), w = structuredClone(p.workflow); fn(m, w); return () => validateDefinition(m, w); };
  assert.throws(mutate((m,w) => w.nodes[0].role = 'missing'));
  assert.throws(mutate((m,w) => w.nodes[0].skills = ['reviewer-method']));
  assert.throws(mutate((m,w) => w.nodes[0].outputs = ['reviewer']));
  assert.throws(mutate(m => m.roles[0].tools.push('Bash')));
  assert.throws(mutate((m,w) => w.nodes[3].next = 'review'));
  assert.throws(mutate(m => m.roles[0].write = ['context']));
});

test('允许清单导出与干净安装：源目录移走后仍可加载，摘要被改就拒绝', () => fixture(async root => {
  const source = path.join(root, 'source'); await cp('examples/team-package', source, { recursive: true });
  await put(source, '.env', 'do-not-export'); await put(source, 'data/session.json', { private: true });
  const bundle = path.join(root, 'team.team.json'); const result = await exportPackage(source, bundle);
  assert.doesNotMatch(await readFile(bundle, 'utf8'), /do-not-export|session.json/);
  await rm(source, { recursive: true }); const lock = await installPackage(bundle, root);
  assert.equal((await lockedPackage(root, lock)).hash, result.hash);
  await writeFile(path.join(lock.directory, 'agents/writer.md'), 'changed');
  await assert.rejects(lockedPackage(root, lock), /内容已变化/);
}));

test('包导入拒绝路径穿越、软链接、凭据和摘要篡改', () => fixture(async root => {
  const source = path.join(root, 'source'); await cp('examples/team-package', source, { recursive: true });
  await rm(path.join(source, 'agents/writer.md')); await symlink(path.resolve('README.md'), path.join(source, 'agents/writer.md'));
  await assert.rejects(loadPackage(source), /软链接/);
  await rm(path.join(source, 'agents/writer.md')); await put(source, 'agents/writer.md', 'API_KEY=' + 'A'.repeat(30));
  await assert.rejects(loadPackage(source), /凭据/);
  await cp('examples/team-package/agents/writer.md', path.join(source, 'agents/writer.md'));
  const file = path.join(root, 'bundle.json'); await exportPackage(source, file);
  const value = JSON.parse(await readFile(file)); value.files['../escape'] = value.files['LICENSE']; await put(root, 'bundle.json', value);
  await assert.rejects(installPackage(file, root));
  delete value.files['../escape']; value.files['LICENSE'].base64 = Buffer.from('changed').toString('base64'); await put(root, 'bundle.json', value);
  await assert.rejects(installPackage(file, root), /摘要/);
}));

test('动态计划必须保留任务依赖、必做汇总且不能让同一角色并行', async () => {
  const p = await loadPackage('team-packages/investment-lab'), n = p.workflow.nodes.find(n => n.type === 'plan');
  const plan = { rationale: '先来源，再独立分析与审查', tasks: n.tasks.map(t => ({ id:t.id,after:t.after })) };
  assert.equal(validatePlan(n, plan, p.manifest).tasks.length, 16);
  const broken=structuredClone(plan);broken.tasks.find(t=>t.id==='risk-assessment').after=[];assert.throws(()=>validatePlan(n,broken,p.manifest),/交接/);
  assert.throws(()=>validatePlan(n,{...plan,tasks:plan.tasks.filter(t=>t.id!=='synthesis')},p.manifest),/必做/);
  const cycle=structuredClone(plan);cycle.tasks[0].after=['synthesis'];assert.throws(()=>validatePlan(n,cycle,p.manifest),/成环/);
});

test('自定义第四包并行项目从导入到验收：项目、会话、卡片与确认人互相隔离', () => fixture(async root => {
  const bundle=path.join(root,'share.team.json');await exportPackage('examples/team-package',bundle);const lock=await installPackage(bundle,root);
  const recorder=createRecorder(root),projects=createProjectManager({root,recorder});
  const owner=await projects.directory.upsert({name:'负责人',responsibilities:[]});const reviewer=await projects.directory.upsert({name:'确认人',responsibilities:[]});await projects.directory.settings({ownerId:owner.id});
  const engine=createPackageEngine({root,recorder,projects,agent:fake});
  const a=await engine.create({package:lock,text:'甲项目',options:{channel:'local',memberIds:[reviewer.id],approvers:{accept:reviewer.id}}});
  const b=await engine.create({package:lock,text:'乙项目',options:{channel:'local'}});
  const [pa,pb]=await Promise.all([engine.waitForIdle(a.id),engine.waitForIdle(b.id)]);assert.equal(pa.stage,'scope');assert.equal(pb.stage,'scope');
  assert.notEqual(pa.sessions.writer,pb.sessions.writer);
  await assert.rejects(engine.action({chatId:pb.chatId,value:{action:'package_confirm',projectId:pa.id,stage:pa.stage,cardId:pa.cardId}}),/过期/);
  const ownerEvent={identity:{localPersonId:owner.id},source:'local'};
  await press(engine,pa,'confirm',ownerEvent);await assert.rejects(press(engine,pa,'confirm',ownerEvent),/过期/);
  const gate=await engine.waitForIdle(pa.id);assert.equal(gate.stage,'accept');
  const guest=await projects.directory.upsert({name:'旁观者',responsibilities:[]});
  await assert.rejects(press(engine,gate,'confirm',{identity:{localPersonId:guest.id},source:'local'}),/人员分工/);
  await press(engine,gate,'confirm',{identity:{localPersonId:reviewer.id},source:'local'});assert.equal((await engine.waitForIdle(pa.id)).stage,'done');
  assert.equal((await engine.get(pb.id)).stage,'scope');
  assert.match(await readFile(path.join(root,'workspace',pa.id,'review/brief.md'),'utf8'),new RegExp(pa.id));
  assert.doesNotMatch(await readFile(path.join(root,'workspace',pb.id,'context/discussion.md'),'utf8'),/甲项目/);
}));

test('失败交付停下、重试原节点；打回需意见且会重新验收', () => fixture(async root => {
  const lock=await installPackage('examples/team-package',root);let fail=true,calls=0;
  const engine=createPackageEngine({root,recorder:createRecorder(root),agent:async args=>{
  if(args.outputSchema?.properties?.artifacts) return fakeDelivery(args);calls++;if(fail)return{ok:false,text:'',error:'模拟工具失败',stats};return fake(args);}});
  const p=await engine.create({package:lock,text:'简报'});let gate=await engine.waitForIdle(p.id);assert.match(gate.error,/模拟/);assert.equal(gate.stage,'draft');
  fail=false;await press(engine,gate,'retry');gate=await engine.waitForIdle(p.id);assert.equal(gate.stage,'scope');assert.equal(calls,2);
  await press(engine,gate,'reject');gate=await engine.get(p.id);assert.equal(gate.waitingFeedback,true);assert.equal(calls,2);
  await engine.message({chatId:p.chatId,role:'writer',text:'缩短成两句',senderType:'user'});gate=await engine.waitForIdle(p.id);assert.equal(gate.stage,'scope');assert.equal(gate.feedback,'缩短成两句');
}));

test('SDK 团队角色读写、Skill、网络能力与结构化输出按声明限制', () => fixture(async root => {
  const lock=await installPackage('examples/team-package',root),pack=await lockedPackage(root,lock);const dir=path.join(root,'workspace','one');await mkdir(dir,{recursive:true});
  await put(root,'.env','MODEL_BASE_URL=https://example.invalid\nMODEL_API_KEY=test-placeholder\nMODEL_NAME=test\n');
  let options;const query=async function* (args){options=args.options;yield{type:'result',subtype:'success',result:'完成',structured_output:{a:1}};};
  const definition=await roleDefinition(pack,'writer',root);
  const result=await createRunAgent(query)({role:'writer',definition,projectDir:dir,runtimeRoot:root,prompt:'写简报',isolateSession:true,outputSchema:{type:'object'}});assert.equal(result.ok,true);assert.deepEqual(result.structured,{a:1});
  for(const [tool,input,expected]of [['Write',{file_path:'drafts/x.md'},'allow'],['Write',{file_path:'review/x.md'},'deny'],['Read',{file_path:'context/project.json'},'allow'],['Read',{file_path:'../other/secret'},'deny'],['Glob',{pattern:'**/*'},'deny'],['Skill',{skill:'team:reviewer-method'},'deny'],['mcp__research__search',{},'deny'],['StructuredOutput',{},'allow'],['Bash',{command:'pwd'},'deny']])assert.equal((await options.canUseTool(tool,input)).behavior,expected);
  assert.equal(options.env.FEISHU_PRODUCT_APP_SECRET,undefined);assert.equal(options.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY,'1');
}));

test('Newtype 安装适配器保留八角色、上游声明与最小编辑路由，未运行宿主安装器', () => fixture(async root => {
  const fetchImpl=async url=>({ok:true,text:async()=>url.endsWith('plugin.json')?JSON.stringify({license:'SUL-1.0',version:'0.2.2'}):url.endsWith('.toml')?'developer_instructions = """Read the assigned source, then perform your role."""':'upstream source'});
  const lock=await installNewtype(root,fetchImpl),p=await lockedPackage(root,lock);assert.equal(p.manifest.roles.length,8);assert.equal(p.manifest.license,'SUL-1.0');
  assert.equal(p.manifest.version,'1.0.3');
  assertTaskDocumentProfiles(p);
  for(const role of p.manifest.roles){
    const skill=p.manifest.skills.find(skill=>skill.id===role.id+'-method');
    assert.ok(skill.resources.some(file=>p.files.has(file)),role.id);
    const definition=await roleDefinition(p,role.id,root);
    const loaded=p.files.get(skill.path).toString();
    const marker='Read the assigned source, then perform your role.';
    assert.match(definition.promptText, /Read the assigned source, then perform your role\./,`${role.id} 默认提示缺上游方法`);
    assert.match(definition.promptText, /## 飞书适配（本平台修改）/,`${role.id} 默认提示缺平台适配`);
    assert.match(definition.promptText, /来源审计：/,`${role.id} 默认提示缺来源证据要求`);
    assert.match(definition.promptText, /确认审计：/,`${role.id} 默认提示缺审批证据要求`);
    assert.deepEqual(definition.skills,[`team:${skill.id}`]);
    assert.ok(!loaded.includes(marker) && !loaded.includes('来源审计：'),`${role.id} 的 Skill 重复了默认方法`);
    assert.match(loaded,/references\/document-profile\.md/,`${role.id} 的 Skill 丢失写作参考`);
  }
  const projectDir=path.join(root,'workspace/newtype-probe');await mkdir(projectDir,{recursive:true});
  const writer=await roleDefinition(p,'writer',root),events=[];
  const tools=await piWorkTools({root,projectDir,definition:writer,allowedSkills:['writer-method'],allowedFiles:[],onProgress:event=>events.push(event)});
  const result=await tools.find(tool=>tool.name==='load_skill').execute('load-writer',{skill:'writer-method'});
  const loaded=JSON.parse(result.content[0].text);
  assert.equal(loaded.skill,'writer-method');
  assert.match(loaded.content,/以本次任务列出的文件为交付契约/);
  assert.ok(loaded.resources.some(file=>file.endsWith('writer-method/references/document-profile.md')));
  assert.deepEqual(events,[{tool:'Skill',file:'team:writer-method',status:'succeeded'}]);
  const plan=p.workflow.nodes[0];assert.deepEqual(validatePlan(plan,{rationale:'只改已有稿',tasks:[{id:'edit',after:[]},{id:'synthesis',after:['edit']}]},p.manifest).tasks.map(t=>t.id),['edit','synthesis']);
  assert.ok(p.files.has('upstream/chief.toml'));assert.match(p.files.get('THIRD_PARTY_NOTICES.md').toString(),/未提供 LICENSE/);
}));

test('研究能力拒绝内网地址，网页提取不执行脚本', () => {
  for(const ip of ['127.0.0.1','10.0.1.2','169.254.169.254','172.16.1.2','192.168.0.1','::1','::ffff:127.0.0.1','fe80::1','fc00::1'])assert.equal(publicAddress(ip),false,ip);
  assert.equal(publicAddress('8.8.8.8'),true);assert.equal(extractText('<script>secret()</script><p>Hello &amp; world</p>'),'Hello & world');
});

test('角色机器人一对一绑定、跨团队复用；同应用不能重复连接', () => fixture(async root => {
  await installPackage('examples/team-package',root);const env={FEISHU_PRODUCT_APP_ID:'one',FEISHU_PRODUCT_APP_SECRET:'fake'};
  await bindRole(root,'brief-demo','writer','product',env);
  await assert.rejects(bindRole(root,'brief-demo','reviewer','product',env),/独立机器人/);
  assert.throws(()=>extraCredentials({...env,FEISHU_OTHER_APP_ID:'one',FEISHU_OTHER_APP_SECRET:'fake'},{}),/多个机器人/);
}));

test('团队包模式不把旧模板占位符连接为三个同名机器人', () => {
  const credentials = extraCredentials({
    FEISHU_PRODUCT_APP_ID: 'cli_xxx', FEISHU_PRODUCT_APP_SECRET: 'xxx',
    FEISHU_DESIGNER_APP_ID: 'cli_xxx', FEISHU_DESIGNER_APP_SECRET: 'xxx',
    FEISHU_DEVELOPER_APP_ID: 'cli_xxx', FEISHU_DEVELOPER_APP_SECRET: 'xxx',
  }, {});
  assert.deepEqual(credentials, {});
});

test('真实装配与 HTTP 工作台：动态团队建项、同源保护和安全产物接口', () => fixture(async root => {
  const lock=await installPackage('examples/team-package',root);
  const transport=()=>({sendText:async()=>{},sendCard:async()=>{},patchCard:async()=>{},listChats:async()=>[]});
  const {flow,feishu,recorder}=createTeam({root,env:{TEAM_MODE:'basic'},credentials:{},agent:fake,transport});
  const server=await startPreview({root,assetsRoot:process.cwd(),flow,feishu,recorder,workbenchPort:0,modelPort:0});
  try{
    const base=`http://127.0.0.1:${server.workbenchPort}`;
    assert.equal((await fetch(base+'/teams')).status,200);
    const headers={'Content-Type':'application/json','X-Workbench':'1'};
    const body=JSON.stringify({package:lock,text:'端到端简报',requestId:'request-one',channel:'local'});
    assert.equal((await fetch(base+'/api/packages/projects',{method:'POST',headers:{...headers,Origin:'http://evil.invalid'},body})).status,403);
    const r=await fetch(base+'/api/packages/projects',{method:'POST',headers,body});assert.equal(r.status,200,await r.clone().text());const p=await r.json();await flow.packages.waitForIdle(p.id);
    const snapshot=await(await fetch(base+'/api/state')).json();assert.equal(snapshot.projects.length,1);assert.equal(snapshot.projects[0].stageType,'gate');
    assert.equal((await fetch(base+'/api/packages/artifact?projectId='+p.id+'&artifactId=../.env')).status,400);
    const artifact=await(await fetch(base+'/api/packages/artifact?projectId='+p.id+'&artifactId=writer')).json();assert.match(artifact.text,/目标/);
  }finally{await server.close();}
}));

test('计划并行失败后保留成功任务，重启后重试只补失败项', () => fixture(async root => {
  const lock=await installPackage('team-packages/investment-lab',root),pack=await lockedPackage(root,lock),node=pack.workflow.nodes.find(n=>n.type==='plan');
  const selected=['company-snapshot','macro-outlook','risk-assessment','synthesis'];
  const tasks=node.tasks.filter(t=>selected.includes(t.id)).map(t=>({id:t.id,after:t.after.filter(id=>selected.includes(id))}));
  const calls=[];let fails=true,active=0,peak=0;
  const peers=Promise.withResolvers(),started=new Set();
  const agent=async args=>{
  if(args.outputSchema?.properties?.artifacts) return fakeDelivery(args);
    calls.push(args.role+(args.outputSchema?':plan':''));for(const s of args.definition.skills)args.onProgress?.({tool:'Skill',file:s,status:'succeeded'});
    if(args.outputSchema)return{ok:true,text:JSON.stringify({rationale:'公司与宏观并行，风险综合评审。每类须保留来源。',tasks}),structured:{rationale:'公司与宏观并行，风险综合评审',tasks},stats};
    active++;peak=Math.max(active,peak);
    try {
      if(fails&&['equity','macro'].includes(args.role)) {
        started.add(args.role);if(started.size===2)peers.resolve();
        let timer;
        try {await Promise.race([peers.promise,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('两个并行任务未同时启动')),5000);})]);}
        finally {clearTimeout(timer);}
      }
    } finally {active--;}
    if(args.role==='macro'&&fails)return{ok:false,text:'',error:'模拟评审失败',stats};
    const id=args.role==='chief'?(args.prompt.includes('汇总所有')?'report':'brief'):({'equity':'company-snapshot','macro':'macro-outlook','risk':'risk-assessment'})[args.role];
    await put(args.projectDir,pack.manifest.artifacts.find(a=>a.id===id).path,'# 模拟交付\n'+ '基于证据说明风险与缺口。'.repeat(20));return{ok:true,text:'完成',sessionId:args.role,stats};
  };
  let engine=createPackageEngine({root,agent,recorder:createRecorder(root)});
  let p=await engine.create({package:lock,text:'模拟研究'});p=await engine.waitForIdle(p.id);await press(engine,p,'confirm');p=await engine.waitForIdle(p.id);
  assert.match(p.error,/评审失败/);assert.ok(p.plan.completed.includes('company-snapshot'));assert.equal(peak,2);
  const planHistory=p.history.find(h=>h.task==='plan');assert.match(planHistory.result,/rationale/);assert.equal(planHistory.summary,'协作方案已提交，核对后将按步骤继续。');
  const discussion=await readFile(path.join(root,'workspace',p.id,'context/discussion.md'),'utf8');assert.doesNotMatch(discussion,/"rationale"|"after"|"tasks"/);
  engine=createPackageEngine({root,agent,recorder:createRecorder(root)});fails=false;await press(engine,await engine.get(p.id),'retry');p=await engine.waitForIdle(p.id);assert.equal(p.stage,'accept');
  assert.deepEqual([...p.plans.research.completed].sort(),[...selected].sort());
  const view=(await engine.snapshot()).find(x=>x.id===p.id);assert.equal(view.definition.hash,lock.hash);assert.ok(view.history.every(h=>h.skills.length));assert.ok(view.completedNodes.includes('research'));
  assert.equal(calls.filter(x=>x==='equity').length,1);assert.equal(calls.filter(x=>x==='macro').length,2);
  await press(engine,p,'confirm');assert.equal((await engine.waitForIdle(p.id)).stage,'done');
}));

test('第三方 JSON 分支与自定义确认职责在同一引擎执行', () => fixture(async root => {
  const source=path.join(root,'source');await cp('examples/team-package',source,{recursive:true});
  const m=JSON.parse(await readFile(path.join(source,'manifest.json'))),w=JSON.parse(await readFile(path.join(source,m.workflow)));
  m.artifacts.push({id:'decision',name:'结果选择',path:'drafts/decision.json',format:'json',requiredKeys:['result']});
  w.nodes[0].outputs.push('decision');w.nodes[0].route={artifact:'decision',field:'result',cases:{ready:'scope',revise:'draft'}};w.nodes[1].approval='editorial-review';
  await put(source,'manifest.json',m);await put(source,m.workflow,w);const lock=await installPackage(source,root);
  const recorder=createRecorder(root),projects=createProjectManager({root,recorder});
  const owner=await projects.directory.upsert({name:'发起人',responsibilities:[]});const reviewer=await projects.directory.upsert({name:'编辑负责人',responsibilities:[{job:'编辑',scope:'内容',approvals:['editorial-review']}]});await projects.directory.settings({ownerId:owner.id});
  const engine=createPackageEngine({root,recorder,projects,agent:async args=>{
  if(args.outputSchema?.properties?.artifacts) return fakeDelivery(args);const result=await fake(args);if(args.role==='writer')await put(args.projectDir,'drafts/decision.json',{result:'ready'});return result;}});
  let p=await engine.create({package:lock,text:'内容项目',options:{memberIds:[owner.id,reviewer.id],approvers:{'editorial-review':reviewer.id}}});p=await engine.waitForIdle(p.id);assert.equal(p.team.approvers['editorial-review'],reviewer.id);
  const guest=await projects.directory.upsert({name:'旁观者',responsibilities:[]});
  await assert.rejects(press(engine,p,'confirm',{source:'local',identity:{localPersonId:guest.id}}),/人员分工/);
  await press(engine,p,'confirm',{source:'local',identity:{localPersonId:reviewer.id}});assert.equal((await engine.waitForIdle(p.id)).stage,'accept');
}));

test('停止会中断当前 Agent，服务重启时未完成任务不会自动执行', () => fixture(async root => {
  const lock=await installPackage('examples/team-package',root);let start,stop,calls=0;
  const started=new Promise(r=>start=r);
  const engine=createPackageEngine({root,recorder:createRecorder(root),agent:async args=>{
  if(args.outputSchema?.properties?.artifacts) return fakeDelivery(args);calls++;const promise=new Promise(r=>stop=()=>r({ok:false,error:'用户停下',stats}));args.control.stop=async()=>stop();start();return promise;}});
  const p=await engine.create({package:lock,text:'测试停下'});await started;await press(engine,await engine.get(p.id),'stop');assert.match((await engine.waitForIdle(p.id)).error,/停下/);
  const store=createProjectState(root),state=await store.load();state.projects[0].busy=true;store.put(state.projects[0]);
  const restarted=createPackageEngine({root,recorder:createRecorder(root),agent:async()=>{calls++;throw Error('不应自动执行');}});assert.match((await restarted.get(p.id)).error,/重启/);assert.equal(calls,1);
  await press(restarted,await restarted.get(p.id),'end');
  const ended=(await restarted.snapshot())[0];assert.equal(ended.ended,true);assert.equal(ended.stageName,'已结束');assert.deepEqual(ended.currentActions,[]);
  const records=await createRecorder(root).list(p.chatId);assert.ok(records.some(row=>row.card?.title?.includes('项目已结束')));
}));

test('标准网页包完整澄清、设计、开发、走查、验收与打回保持顺序', () => fixture(async root => {
  const lock=await installPackage('team-packages/web-studio',root);const stages=[];
  const agent=async args=>{
  if(args.outputSchema?.properties?.artifacts) return fakeDelivery(args);
    for(const s of args.definition.skills)args.onProgress?.({tool:'Skill',file:s,status:'succeeded'});stages.push(args.role);
    if(args.role==='product'){
      if(!args.taskOutputs.length){assert.deepEqual(args.documentSkills,['prd-spec','spec-checklist']);assert.deepEqual(args.documentOutputs,['docs/prd.md','docs/checklist.md']);}
      if(!args.resume)await put(args.projectDir,'docs/questions.json',{round:1,why:'确认报名方式',questions:[{id:'q1',question:'是否报名',matters:'字段',options:['是','否'],recommended:0,reason:'按目标'}]});
      else{
        await put(args.projectDir,'docs/prd.md',['# 模拟报名页','## 产品概述','## 目标用户与场景','## 用户故事','假如打开页面，当提交报名，那么看到成功。','## 页面与状态','default','## 边界情况','## 功能需求','FR-001 报名','## 成功标准','SC-001 成功','## 假设','## 本期不做'].join('\n'));
        await put(args.projectDir,'docs/outline.json',{title:'模拟报名页',blocks:[{name:'首页',content:'报名'}],states:[{id:'default',name:'默认',desc:'填写'}]});
        await put(args.projectDir,'docs/checklist.md',Array.from({length:14},(_,i)=>`- [x] CHK${String(i+1).padStart(3,'0')}`).join('\n'));
      }
    }else if(args.role==='designer'&&args.prompt.includes('轮走查')){
      assert.equal(args.resume,undefined);await put(args.projectDir,'design/walkthrough.json',{round:1,conclusion:'通过',summary:'完成',coverage:[],findings:[],groups:[{title:'报名',flowNote:'填写',screens:[{title:'报名页',state:'default',reproduce:'打开',mark:'可以',note:'显示表单'}]}]});
    }else if(args.role==='designer'){
      await put(args.projectDir,'design/wireframe.html','<html><section data-screen="page" data-state="default"></section><script type="application/json" id="design-outline">{"groups":[{"id":"signup","title":"报名","screens":[{"id":"page","title":"报名页","states":["default"]}]}]}</script><script>addEventListener("hashchange",()=>{}); // #screen=page&state=default</script></html>');
      const colors=Object.fromEntries(['background','surface','text','muted','border','primary','onPrimary','accent','success','warning','error','disabled'].map(x=>[x,'#123456']));
      await put(args.projectDir,'design/theme.json',{preset:'modern',name:'现代',reason:'清楚',tokens:{colors,typography:{body:'system'},radii:{sm:4},spacing:{sm:8},shadows:{none:'none'}}});
    }else await put(args.projectDir,'site/index.html','<html><style></style><script>const states=["default"];addEventListener("hashchange",()=>location.hash.includes("state="));</script></html>');
    return{ok:true,text:'模拟完成',sessionId:args.role,stats};
  };
  const engine=createPackageEngine({root,recorder:createRecorder(root),agent});let p=await engine.create({package:lock,text:'报名页'});p=await engine.waitForIdle(p.id);assert.equal(p.stage,'questions');
  await press(engine,p,'answer',{formValue:{q1:'0'}});p=await engine.waitForIdle(p.id);assert.equal(p.stage,'confirm-prd');
  await press(engine,p,'confirm');p=await engine.waitForIdle(p.id);assert.equal(p.stage,'confirm-design');
  await press(engine,p,'confirm');p=await engine.waitForIdle(p.id);assert.equal(p.stage,'accept');
  await press(engine,p,'reject',{feedback:'调整报名提示'});p=await engine.waitForIdle(p.id);assert.equal(p.stage,'accept');assert.deepEqual(stages.slice(-2),['developer','designer']);
  await press(engine,p,'confirm');assert.equal((await engine.waitForIdle(p.id)).stage,'done');
}));

test('筑页写出条件 PRD 时必须加载对应的全部 Skill', () => fixture(async root => {
  const lock = await installPackage('team-packages/web-studio', root);
  const engine = createPackageEngine({ root, recorder: createRecorder(root), agent: async args => {
    await put(args.projectDir, 'docs/prd.md', ['# 模拟报名页', '## 产品概述', '## 目标用户与场景', '## 用户故事', '假如打开页面，当提交报名，那么看到成功。', '## 页面与状态', 'default', '## 边界情况', '## 功能需求', 'FR-001 报名', '## 成功标准', 'SC-001 成功', '## 假设', '## 本期不做'].join('\n'));
    await put(args.projectDir, 'docs/outline.json', { title: '模拟报名页', blocks: [{ name: '首页', content: '报名' }], states: [{ id: 'default', name: '默认', desc: '填写' }] });
    await put(args.projectDir, 'docs/checklist.md', '# 需求检查清单\n\n' + Array.from({ length: 14 }, (_, i) => `- [x] CHK${String(i + 1).padStart(3, '0')} 已检查`).join('\n'));
    args.onProgress?.({ tool: 'Skill', file: 'team:prd-spec', status: 'succeeded' });
    return { ok: true, text: '完成', stats };
  } });
  const project = await engine.create({ package: lock, text: '报名页' });
  const current = await engine.waitForIdle(project.id);
  assert.match(current.error, /条件文档 docs\/checklist.md 的写作技能未加载成功：spec-checklist/);
}));

test('新团队入口由发起人确认后建群，并按项目切分建项前讨论', () => fixture(async root => {
  await installPackage('examples/team-package',root);
  await bindRole(root,'brief-demo','writer','brief-writer',{FEISHU_BRIEF_WRITER_APP_ID:'fake-app',FEISHU_BRIEF_WRITER_APP_SECRET:'fake-secret'});
  const recorder=createRecorder(root),projects=createProjectManager({root,recorder});
  const creator=await projects.observe({unionId:'synthetic-owner'},'发起人');await projects.directory.settings({ownerId:creator.id});await projects.observe({unionId:'synthetic-other'},'其他人');
  const cards=[],created=[];
  const feishu={sendCard:async(chat,card)=>{cards.push(card);},sendText:async()=>{}};
  const engine={create:async input=>{created.push(input);return{name:'项目',chatId:'oc_simulated',chatLink:''};}};
  const lobby=createPackageLobby({root,engine,projects,feishu,recorder});
  const event={chatId:'oc_lobby',role:'brief-writer',text:'第一件事',identity:{unionId:'synthetic-owner'},senderType:'user'};
  await recorder.add(event.chatId,{kind:'user',text:'第一轮讨论'});await lobby.message(event);
  const value=cards.at(-1).elements.at(-1).actions[0].value;
  await assert.rejects(lobby.action({...event,value,identity:{unionId:'synthetic-other'}}),/提出需求的人/);
  await lobby.action({...event,value});assert.equal(created.length,1);assert.equal(created[0].intake[0].text,'第一轮讨论');
  await assert.rejects(lobby.action({...event,value}),/过期/);
  await recorder.add(event.chatId,{kind:'user',text:'第二轮讨论'});await lobby.message({...event,text:'第二件事'});
  await lobby.action({...event,value:cards.at(-1).elements.at(-1).actions[0].value});
  assert.deepEqual(created[1].intake.map(x=>x.text),['第二轮讨论']);
  assert.equal(await lobby.message({...event,role:'product'}),false);
  await recorder.add(event.chatId,{kind:'text',text:'上个项目的私有材料，不得带入新项目'});
  const local={...event,source:'local',identity:{localPersonId:creator.id},sourceProjectId:'old-project',text:'研究中国神华'};
  await lobby.message(local);const next=cards.at(-1).elements.at(-1).actions[0].value;
  await assert.rejects(lobby.action({...local,value:next,identity:{localPersonId:'stranger'}}),/提出需求的人/);
  await lobby.action({...local,value:next});assert.equal(created[2].intake.length,0);assert.equal(created[2].source,'local');

}));

test('新项目选择最新语义版本，同时保留同版不同摘要', () => {
  const values=[{id:'one',version:'2.9.0',hash:'a'},{id:'one',version:'2.10.0',hash:'b'},{id:'one',version:'2.10.0',hash:'c'},{id:'two',version:'1.0.0',hash:'d'}];
  assert.deepEqual(latestPackages(values).map(x=>x.hash),['b','c','d']);
});
test('来源证据并行落盘、缓存可核对，跨项目不共享，拒绝软链接', () => fixture(async root => {
  const a=path.join(root,'a'),b=path.join(root,'b');await mkdir(a);await mkdir(b);
  const rows=await Promise.all(['equity','macro'].map(role=>saveResearchEvidence(a,role,'read_url',{url:'https://example.com/'+role,text:'source '+role,fetchedAt:'2026-11-27T00:00:00.000Z'})));
  const evidence=await readResearchEvidence(a);assert.equal(evidence.sources.length,2);
  for(const row of rows)assert.equal(await readFile(path.join(a,row.cachedPath),'utf8'),'source '+evidence.sources.find(x=>x.sourceId===row.sourceId).role);
  assert.deepEqual(await readResearchEvidence(b),{sources:[],approvals:[]});
  await rm(path.join(b,'context'),{recursive:true});await symlink(path.join(a,'context'),path.join(b,'context'));
  await assert.rejects(saveResearchEvidence(b,'risk','read_url',{text:'bad'}),/软链接/);
  const c=path.join(root,'c');await mkdir(path.join(c,'context'),{recursive:true});const outside=path.join(root,'outside');await writeFile(outside,'unchanged');await symlink(outside,path.join(c,'context/source-ledger.jsonl'));await assert.rejects(saveResearchEvidence(c,'risk','read_url',{text:'bad'}));assert.equal(await readFile(outside,'utf8'),'unchanged');
}));
test('确认记录保留真实入口和关口，不生成真人已阅读声明', () => fixture(async root => {
  const lock=await installPackage('examples/team-package',root);
  const engine=createPackageEngine({root,recorder:createRecorder(root),agent:fake});
  let p=await engine.create({package:lock,text:'确认来源'});p=await engine.waitForIdle(p.id);
  await press(engine,p,'confirm',{source:'admin',actor:'AI 管理员助手（代你）',feedback:'上一个关口的修改草稿'});p=await engine.waitForIdle(p.id);
  const evidence=await engine.evidence(p.id);assert.equal(evidence.approvals.length,1);assert.equal(evidence.approvals[0].stage,'scope');assert.equal(evidence.approvals[0].source,'admin');assert.equal(evidence.approvals[0].action,'confirm');assert.ok(evidence.approvals[0].at);
  assert.equal(evidence.approvals[0].feedback,'');
  assert.equal(evidence.approvals[0].humanReviewed,undefined);
}));
test('TradingAgents 的五角色十六技能保留上游许可及原文，角色插件均可构建', () => fixture(async root => {
  const pack=await loadPackage('team-packages/investment-lab');assert.equal(pack.manifest.roles.length,5);assert.equal(pack.manifest.skills.length,16);assert.equal(pack.manifest.license,'Apache-2.0');
  assert.equal(pack.manifest.sources[0].revision,'121265d18d467ac717f7af99cb0d669c15d2e73c');
  for(const role of pack.manifest.roles){const definition=await roleDefinition(pack,role.id,root);assert.equal(definition.skills.length,role.skills.length);}
  for(const skill of pack.manifest.skills)assert.ok(pack.files.has('upstream/skills/'+skill.id+'/SKILL.md'));
}));

test('角色升级可复用已退役角色的机器人，新项目仅锁定当前角色', () => fixture(async root => {
  const lock=await installPackage('examples/team-package',root),env={FEISHU_PRODUCT_APP_ID:'one',FEISHU_PRODUCT_APP_SECRET:'fake'};
  await put(root,'data/team-bindings.json',{'brief-demo':{roles:{retired:'product'}}});
  await bindRole(root,'brief-demo','writer','product',env);
  const engine=createPackageEngine({root,recorder:createRecorder(root),agent:fake,bindings:async()=>({roles:{writer:'product',retired:'product'}})});
  const p=await engine.create({package:lock,text:'新版角色'});await engine.waitForIdle(p.id);assert.deepEqual(p.botBindings,{writer:'product'});
}));

test('SDK Skill 成功钩子才发成功证据，失败响应不伪报成功', () => fixture(async root => {
  const pack=await loadPackage('examples/team-package'),definition=await roleDefinition(pack,'writer',root),dir=path.join(root,'workspace','probe');await mkdir(dir,{recursive:true});await put(root,'.env','MODEL_BASE_URL=https://example.invalid\nMODEL_API_KEY=test-placeholder\nMODEL_NAME=test\n');
  const events=[];
  const query=async function*({options}){const hook=options.hooks.PostToolUse[0].hooks[0];await hook({tool_name:'Skill',tool_input:{skill:'team:writer-method'},tool_response:{isError:true}});assert.equal(events.length,0);await hook({tool_name:'Skill',tool_input:{skill:'team:writer-method'},tool_response:{success:true}});yield{type:'result',subtype:'success',result:'loaded'};};
  const r=await createRunAgent(query)({role:'writer',definition,projectDir:dir,runtimeRoot:root,prompt:'加载技能',onProgress:e=>events.push(e)});assert.equal(r.ok,true);assert.deepEqual(events,[{tool:'Skill',file:'team:writer-method',status:'succeeded'}]);
}));

test('执行名额释放后工作台由排队恢复执行，完成后不保留虚假运行状态',()=>fixture(async root=>{
  const lock=await installPackage('examples/team-package',root);
  const queued=Promise.withResolvers(),resume=Promise.withResolvers(),running=Promise.withResolvers(),finish=Promise.withResolvers();
  const engine=createPackageEngine({root,agent:async args=>{
  if(args.outputSchema?.properties?.artifacts) return fakeDelivery(args);
    args.onQueued(true);queued.resolve();await resume.promise;
    args.onQueued(false);running.resolve();await finish.promise;
    return fake(args);
  }});
  const p=await engine.create({package:lock,text:'队列状态显示'});await queued.promise;
  try {
    assert.equal((await engine.snapshot())[0].activities.writer.status,'queued');
    resume.resolve();await running.promise;
    assert.equal((await engine.snapshot())[0].activities.writer.status,'running');
  } finally {resume.resolve();finish.resolve();await engine.waitForIdle(p.id);}
  const completed=(await engine.snapshot())[0];assert.equal(completed.activities.writer.status,'done');assert.deepEqual(completed.running,[]);assert.equal(completed.stage,'scope');
}));

test('写入回执后选择文件被改动，暂停在原任务，重试按新交付推进', () => fixture(async root => {
  const source = path.join(root, 'source');
  await cp('examples/team-package', source, { recursive: true });
  const manifest = JSON.parse(await readFile(path.join(source, 'manifest.json')));
  const workflow = JSON.parse(await readFile(path.join(source, manifest.workflow)));
  const file = 'drafts/decision.json';
  manifest.artifacts.push({ id: 'choice', name: '分支', format: 'json', path: file });
  workflow.nodes[0].outputs.push('choice');
  workflow.nodes[0].route = { artifact: 'choice', field: 'result', cases: { ready: 'scope', revise: 'draft' } };
  await put(source, 'manifest.json', manifest);
  await put(source, manifest.workflow, workflow);
  const lock = await installPackage(source, root);
  const recorder = createRecorder(root);
  const add = recorder.add;
  let changed = false, delivered = false;
  recorder.add = async (chat, row) => {
    if (delivered && !changed && row.kind === 'text' && row.role === 'writer') {
      changed = true;
      await put(path.join(root, 'workspace', row.projectId), file, { result: 'ready' });
    }
    return add(chat, row);
  };
  const engine = createPackageEngine({ root, recorder, agent: async args => {
    await put(args.projectDir, file, { result: changed ? 'ready' : 'revise' });
    delivered = true;
    return fake(args);
  } });
  const { id } = await engine.create({ package: lock, text: '分支回验' });
  const paused = await engine.waitForIdle(id);
  assert.equal(paused.stage, 'draft');
  assert.match(paused.error, /分支选择已变化/);
  await press(engine, paused, 'retry');
  const current = await engine.waitForIdle(id);
  assert.equal(current.stage, 'scope', current.error);
  assert.deepEqual(current.history.map(row => row.next), ['draft', 'scope']);
}));
