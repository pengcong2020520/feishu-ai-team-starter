import test from 'node:test';import assert from 'node:assert/strict';
import {mkdtemp,rm,mkdir,writeFile} from 'node:fs/promises';import os from 'node:os';import path from 'node:path';
import {installPackage} from '../src/packages/store.mjs';import {createPackageEngine} from '../src/packages/engine.mjs';import {createRecorder} from '../src/workbench/recorder.mjs';import {createDirectory} from '../src/projects/directory.mjs';
import {replyReference} from '../src/packages/group-routing.mjs';
const fixture=async fn=>{const root=await mkdtemp(path.join(os.tmpdir(),'group-routing-'));try{await fn(root);}finally{await rm(root,{recursive:true,force:true});}};
async function setup(root,behavior={}){const lock=await installPackage('examples/team-package',root),recorder=createRecorder(root),directory=createDirectory(root),calls=[];await directory.observe({unionId:'alice'},'甲');await directory.observe({unionId:'bob'},'乙');
const projects={directory,prepare:async({projectId})=>({id:projectId,chatId:`web:${projectId}`,name:'本项目'}),authorize:async({identity,action})=>({ok:action==='discuss'||!behavior.strict||identity?.unionId==='alice',reason:'只有负责人可确认'}),syncContext:async()=>{},notice:async()=>''};
const agent=async a=>{calls.push(a);if(a.mode==='route')return {ok:true,structured:{role:behavior.role||'reviewer',kind:behavior.kind||'reply',reason:'检查内容事实'}};if(a.mode==='chat')return {ok:true,structured:{reply:'已核对本项目内容',proposal:{action:'none',detail:''}}};if(behavior.blockWork){a.control.steer=async text=>{behavior.steered=text;return true;};await behavior.blockWork;}for(const s of a.definition.skills)a.onProgress?.({tool:'Skill',file:s,status:'succeeded'});await mkdir(path.join(a.projectDir,'drafts'),{recursive:true});await writeFile(path.join(a.projectDir,'drafts/brief.md'),'# 简报\n目标、事实、待确认内容');return{ok:true,text:'完成',stats:{}};};
const make=()=>createPackageEngine({root,recorder,projects,agent});const engine=make();const p=await engine.waitForIdle((await engine.create({package:lock,text:'只属于甲项目的需求'})).id);
const event=(text,id='m1',extra={})=>({chatId:p.chatId,chatType:'group',senderType:'user',source:'feishu',identity:{unionId:'alice'},actor:'甲',messageId:id,text,...extra});return{engine,p,event,calls,recorder,make,lock};}
test('未点名问题由协调者路由，携带本群引用，不能让聊天批准关口，重启重复消息不重答',()=>fixture(async root=>{const {engine,p,event,calls,recorder,make}=await setup(root);await recorder.add(p.chatId,{kind:'card',messageId:'parent',role:'writer',card:{title:'讨论主题',text:['本群信息']}});await engine.groupMessage(event('这个事实有来源吗','m1',{replyToMessageId:'parent'}));await engine.waitForIdle(p.id);assert.equal(calls.find(a=>a.mode==='route').role,'writer');assert.equal(calls.find(a=>a.mode==='chat').role,'reviewer');assert.match(calls.find(a=>a.mode==='chat').prompt,/本群信息/);assert.equal((await engine.get(p.id)).stage,'scope');assert.equal((await engine.get(p.id)).cardId,p.cardId);await engine.groupMessage(event('这个事实有来源吗'));assert.equal(calls.filter(a=>a.mode==='route').length,1);const restored=make();await restored.groupMessage(event('重复'));await restored.waitForIdle(p.id);assert.equal(calls.filter(a=>a.mode==='route').length,1);await engine.groupMessage(event('好的','m2'));assert.equal(calls.filter(a=>a.mode==='route').length,1);}));
test('明确点名优先，多人点名逐个答；关闭后静默，重新点名才恢复；机器人忽略',()=>fixture(async root=>{const {engine,p,event,calls}=await setup(root);await engine.groupMessage(event('讨论','multi',{role:'writer',mentionCount:2}));await engine.groupMessage(event('讨论','multi',{role:'reviewer',mentionCount:2}));await engine.waitForIdle(p.id);assert.equal(calls.filter(a=>a.mode==='chat').length,2);await engine.groupMessage(event('不用回复了','close'));await engine.groupMessage(event('新问题','muted'));await engine.groupMessage(event('新问题','bot',{senderType:'app'}));await engine.waitForIdle(p.id);assert.equal(calls.filter(a=>a.mode==='chat').length,2);await engine.groupMessage(event('新问题','reopen',{role:'reviewer',mentionCount:1}));await engine.waitForIdle(p.id);assert.equal(calls.filter(a=>a.mode==='chat').length,3);}));
test('引用只能在给定本群记录中查找；缺少引用不猜测',()=>{assert.equal(replyReference([],{replyToMessageId:'other-chat'},[{id:'chief'}]),null);});

test('早于近期窗口的本项目发言通过事件进入路由和回复上下文',()=>fixture(async root=>{
 const {engine,p,event,calls,recorder}=await setup(root);
 await recorder.add(p.chatId,{kind:'user',messageId:'old',actor:'负责人',text:'蓝色海豚是本项目代号'});
 await engine.ingestDiscussion({chatId:p.chatId,messageId:'old',source:'feishu',actor:'负责人',text:'蓝色海豚是本项目代号'});
 for(let i=0;i<9;i++)await recorder.add(p.chatId,{kind:'user',messageId:`f${i}`,actor:'成员',text:`第 ${i} 条无关讨论`});
 await engine.groupMessage(event('蓝色海豚的代号是什么','new'));
 await engine.waitForIdle(p.id);
 assert.match(calls.find(a=>a.mode==='route').prompt,/蓝色海豚是本项目代号/);
 assert.match(calls.find(a=>a.mode==='chat').prompt,/蓝色海豚是本项目代号/);
}));

const settle=async fn=>{for(let i=0;i<200;i++){const r=await fn();if(r)return r;await new Promise(r=>setTimeout(r,5));}throw Error('等待条件超时');};
const apply=(engine,p,who='alice')=>engine.action({chatId:p.chatId,identity:{unionId:who},source:'feishu',actor:who,value:{action:'package_context_apply',projectId:p.id,stage:p.stage,cardId:p.contextProposal.cardId}});
test('修改建议单独确认；非负责人不能执行；确认后通过原打回流程且旧补充卡失效',()=>fixture(async root=>{
 const behavior={kind:'change',strict:true};const {engine,p,event,calls}=await setup(root,behavior);
 await engine.groupMessage(event('把简报读者调整为新同事'));let after=await engine.waitForIdle(p.id);assert.ok(after.contextProposal);assert.equal(after.stage,p.stage);assert.equal(after.cardId,p.cardId);assert.equal(calls.filter(a=>a.mode==='work').length,1);
 await assert.rejects(apply(engine,after,'bob'),/负责人/);await apply(engine,after);const revised=await engine.waitForIdle(p.id);assert.equal(revised.stage,'scope');assert.equal(calls.filter(a=>a.mode==='work').length,2);assert.match(calls.filter(a=>a.mode==='work').at(-1).prompt,/读者调整为新同事/);await assert.rejects(apply(engine,after),/过期/);
}));
test('执行中先捕捉并生成补充卡；负责人确认后才 steer 当前任务',()=>fixture(async root=>{
 const behavior={kind:'supplement',role:'writer',strict:true};const {engine,p,event}=await setup(root,behavior);let release;behavior.blockWork=new Promise(r=>{release=r;});
 await engine.action({chatId:p.chatId,identity:{unionId:'alice'},source:'feishu',value:{action:'package_reject',projectId:p.id,stage:p.stage,cardId:p.cardId},feedback:'补充说明'});
 try{await settle(async()=> (await engine.get(p.id)).activities?.writer?.status==='running');await engine.groupMessage(event('补充事实：这是内部演示'));const waiting=await settle(async()=>{const v=await engine.get(p.id);return v.contextProposal&&v;});assert.equal(behavior.steered,undefined);const result=await apply(engine,waiting);assert.equal(result.steered,true);assert.match(behavior.steered,/内部演示/);assert.equal((await engine.get(p.id)).confirmedInputs[0].actor,'甲');}finally{release();await engine.waitForIdle(p.id);}
}));
