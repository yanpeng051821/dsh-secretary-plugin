// Qualify only a value already present in a task, an owned requirement and its
// own source. Shared placement, similar wording, and a file receipt are not proof.
import {quoteAt} from './full-build-reconcile.mjs';

const quantities=text=>[...String(text).matchAll(/(?<![\w./+-])(?:\d+(?:\.\d+)?\/)*\d+(?:\.\d+)?[ \t]*(?:[kKmMgGtT](?:i?[bB])?(?:\/s|bps)?|[mμn]?s|Hz|%|秒|分钟|小时|条|份|页|台)(?![\w/])/gu)].map(m=>m[0]);
const directive=/应该|应当|请|需要|要求|希望|建议|改为|改成|设为|改到|想要|调整到|\b(?:please|should|must|target)\b/iu;
const observed=/实测|已经|已生效|监控显示|当前值|实际为|观测到|测速|测得|\b(?:measured|observed|actual)\b/iu;
const contains=(text,value)=>quantities(text).includes(value);
const unique=list=>[...new Set(list)];
const prefix='〔用户要求 #';

export function qualifyRequirements(graph,patch,job,view){
 const bounds=new Map(), users=new Set(job.userSeqs);
 const facts=graph.facts.map(f=>patch.facts.find(x=>x.id===f.id)??f);
 for(const original of graph.tasks){
  const existing=patch.tasks.find(o=>o.id===original.id);
  const task=existing??original;
  const claims=[];
  for(const f of facts){
   // A display-only parent or mentions of the same quantity elsewhere are
   // insufficient. A concurrent measurement wins over this conservative note.
   if(f.type!=='requirement'||f.taskId!==task.id||f.refs.length!==1)continue;
   const seq=f.refs[0];
   if(!users.has(seq)||!f.ownerRefs?.includes(seq)||!task.refs.includes(seq))continue;
   const q=quoteAt(view,seq);
   if(!q||q.text.endsWith('…')||view.get(seq).message.truncated||
      !directive.test(q.text)||observed.test(q.text)||observed.test(f.summary))continue;
   const values=unique(quantities(q.text));
   if(values.length!==1)continue;
   const value=values[0];
   if(!contains(f.summary,value)||quantities(task.summary).filter(v=>v===value).length!==1)continue;
   const at=task.summary.indexOf(value);
   if(at<0||task.summary.indexOf(value,at+1)!==-1)continue;
   const clause=task.summary.slice(0,at).split(/[，。；\n]/u).at(-1);
   const suffix=task.summary.slice(at+value.length).split(/[，。；\n]/u)[0];
   if(directive.test(clause)||observed.test(clause)||observed.test(suffix)||task.summary.includes(prefix+seq+'，'))continue;
   if(facts.some(o=>o.id!==f.id&&(o.taskId??o.parentId)===task.id&&o.type!=='event'&&contains(o.summary,value)))continue;
   // Read nothing new. Look only at the other original source references
   // already attached to this task. Incomplete material is not negative evidence.
   const conflict=task.refs.some(n=>{
    if(n===seq)return false;
    const row=view.get(n);
    const piece=users.has(n)?row?.message:row?.evidence;
    return !piece||typeof piece.text!=='string'||!piece.text.trim()||piece.truncated||contains(piece.text,value);
   });
   if(!conflict)claims.push({seq,requirementId:f.id,value,recordedAt:q.recordedAt,kind:'requirement'});
  }
  if(!claims.length)continue;
  const summary=claims.reduce((s,c)=>s.replace(c.value,()=>c.value+prefix+c.seq+'，执行情况未核实〕'),task.summary);
  const reason='这项数值只在关联的用户要求中有依据，保留原值并标注证据范围。';
  const revision=patch.revisions.find(r=>r.target===task.id);
  const refs=claims.map(c=>c.seq);
  if(existing){
    if(!revision)throw Error('缺少原任务修订说明');
    existing.summary=summary;
    revision.reason+=' '+reason;revision.refs=unique([...revision.refs,...refs]);
  }else{
    patch.tasks.push({...task,summary});
    patch.revisions.push({target:task.id,reason,refs});
  }
  bounds.set(task.id,claims);
 }
 return bounds;
}
