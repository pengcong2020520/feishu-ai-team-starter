import { deliveryReceipt } from '../review-receipt.mjs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { readArtifact, roleDefinition } from './runtime.mjs';
import { validatePublishedDocument } from '../document-format.mjs';

export const contentIssues = validatePublishedDocument;
export async function inspectDelivery({root,p,pack,task,agent,control,onQueued}) {
  const files=[];
  for(const id of task.outputs||[])files.push(await readArtifact(pack,path.join(root,'workspace',p.id),id));
  const stamp=createHash('sha256').update(JSON.stringify(files.map(a=>[a.id,a.text]))).digest('hex');
  const blockers=files.filter(a=>a.format==='markdown').flatMap(a=>contentIssues(a.text).map(s=>`${a.path}：${s}`));
  if(blockers.length)return {passed:false,summary:'成品结构需要修正',blockers,stamp};
  const definition=await roleDefinition(pack,pack.workflow.coordinator,root);
  definition.read=[...new Set(['context/',...pack.manifest.workspace.directories])];definition.write=[];definition.tools=['Read','Glob'];
  const reads=new Set();
  const result=await agent({role:pack.workflow.coordinator,projectDir:path.join(root,'workspace',p.id),runtimeRoot:root,definition,mode:'review',isolateSession:true,timeoutMs:Math.min(task.timeoutMinutes||10,10)*60000,control,onQueued,
    onProgress:e=>{if(e.tool==='Read'&&e.status==='succeeded')reads.add(path.resolve(root,'workspace',p.id,e.file||''));},
    prompt:reviewReferences(pack, [task]) + `这是成品质量检查，不是流程批准。原始目标：${p.demand}。正式修改记录：${JSON.stringify(p.approvals||[])}；已确认补充：${JSON.stringify(p.confirmedInputs||[])}。必须实际读取 ${files.map(a=>a.path).join('、')}，并核对项目讨论和相关上游材料。按专业Skill原有文档契约判断：读者能否直接使用这份交付，是否只是过程汇总、待办、待填写模板，是否重复正文，逻辑和事实依据是否足够，有没有把已具备材料的工作推给用户重做。文章必须是可阅读的正文；研究保留真实风险和证据缺口，不能为“成熟”编造数据。用户最终确认、对外发布授权不属于内容缺陷。仅列影响使用的实质问题，不要求无关润色。不要因为有文件或作者说完成就通过。每个文件用artifacts列出id和具体检查依据。文件清单：${JSON.stringify(files.map(a=>({id:a.id,path:a.path})))}`,
    outputSchema: deliveryReceipt.schema,
  });
  if (!result?.ok) throw Error(`成品检查未完成：${result?.error || '模型未返回结果'}`);
  const v = deliveryReceipt.check(result.structured, files.map(file => file.id));
  if (!v) throw Error('成品检查未返回完整依据');
  if(!files.every(a=>reads.has(path.resolve(root,'workspace',p.id,a.path))))throw Error('成品检查未实际读取全部文件');
  const latest=[];for(const a of files)latest.push([a.id,(await readArtifact(pack,path.join(root,'workspace',p.id),a.id)).text]);
  if(createHash('sha256').update(JSON.stringify(latest)).digest('hex')!==stamp)throw Error('成品检查期间文件发生变化，请重试');
  return {...v,passed:v.passed&&!v.blockers.length,stamp};
}

// Use the locked author's references without giving the reviewer the author's
// tools, workspace or session. One reference may cover several deliverables.
export function reviewReferences(pack, tasks) {
  const sources = new Map();
  for (const task of tasks) {
    for (const id of task.outputs || []) {
      const file = pack.manifest.artifacts.find(a => a.id === id);
      if (file?.format !== 'markdown') continue;
      const skills = task.documentHints?.outputs.includes(id) ? task.documentHints.skills : task.skills;
      for (const key of skills || []) {
        const owner = pack.manifest.skills.find(skill => skill.id === key);
        if (!owner?.outputs.includes(file.path)) continue;
        for (const ref of owner.resources || []) {
          if (!ref.endsWith('/references/document-profile.md') || sources.has(ref)) continue;
          const body = pack.files.get(ref)?.toString();
          if (body?.includes(file.path)) sources.set(ref, body.trim());
        }
      }
    }
  }
  if (!sources.size) return '';
  // Keep the entire batch bounded, including packages with many optional tasks.
  const limit = Math.floor(8000 / sources.size);
  const excerpts = [...sources.values()].map(text => text.length <= limit ? text :
    text.slice(0, limit - 1) + '…');
  return '\n本轮交付的专业写作参考（仅用于核对正文，省略号表示节选）：\n' +
    excerpts.join('\n\n') + '\n';
}
