import {runtimeGroups,historyPatch} from './full-build-history.mjs';
import {digest} from './sources.mjs';

const amounts=s=>[...s.matchAll(/(?<![\w.])\d+(?:\.\d+)?(?:[a-z]{1,5}|%|秒|分钟|天|人|个)(?![\w.])/gi)].map(m=>m[0]);
const unit=v=>v.replace(/^[\d.]+/,'').toLowerCase();

// Conflicts are shown as such. Keep the title as evidence of the earlier
// interpretation and never infer that the later value was deployed.
export function titleConflict(title,requests,turns){
 const matches=[];
 for(const q of turns){
  const values=amounts(q.text);
  if(values.length!==2||/[?？]|如果|假设|是否|例如|举例/.test(q.text))continue;
  for(const old of values){
   if(!amounts(title).includes(old)||!/(?:不是|并非|有误|写错|不再是)\s*$/.test(q.text.split(old)[0]))continue;
   const next=values.find(v=>v!==old&&unit(v)===unit(old));
   if(!next)continue;
   const preceding=requests.filter(r=>r.seq<q.seq&&amounts(r.text).includes(old));
   if(preceding.length!==1)continue;
   matches.push({old,next,previous:preceding[0].seq,seq:q.seq,text:q.text});
  }
 }
 if(matches.length!==1)return;
 const c=matches[0];
 if([...requests,...turns].some(r=>r.seq>c.seq&&amounts(r.text).some(a=>unit(a)===unit(c.old))))return;
 return c;
}

export function supplement(view,job,sourceId,draft){
 const {graph,audit}=draft,ops=[...draft.operations],facts=[...graph.facts],tasks=[...graph.tasks];
 const sessionEchoes=[];
 const issued=new Set(job.issued),user=new Set(job.userSeqs);
 const parents=new Map(),objects=new Map(),owners=new Map(),anchors=new Map();
 for(const [i,op] of ops.entries()){
  if(op.type==='object.create'){objects.set(op.object.id,op.object);if(op.object.type==='task')parents.set(op.object.id,i);}
  if(op.type==='placement.put'&&op.placement.sourceId===sourceId&&op.placement.id==='node-'+op.placement.objectId)
   owners.set(op.placement.objectId,op.placement.parentId);
 }
 const owns=(o,n)=>issued.has(n)&&user.has(n)&&o?.evidence?.some(e=>e.sourceId===sourceId&&e.seq===n);
 audit.corrections=[];audit.echoes=[];
 for(const [i,t] of tasks.entries()){
  const parent=objects.get(t.id);
  if(!parents.has(t.id)||!owners.has(t.id))continue;
  for(const seq of new Set(t.refs))anchors.set(seq,anchors.has(seq)||!owns(parent,seq)?null:t.id);
  const requests=[],turns=[];
  for(const o of objects.values()){
   if(owners.get(o.id)!=='node-'+t.id)continue;
   const literal=q=>owns(o,q.seq)&&typeof q.text==='string'&&view.get(q.seq)?.message?.text?.trim()===q.text.trim();
   for(const q of o.fields.conditionTurns??[])if(q.assessment?.basis==='requested'&&literal(q))requests.push(q);
   for(const q of o.fields.userHistory??[])if(literal(q))turns.push(q);
  }
  const c=titleConflict(parent.title,requests,turns);
  if(!c||parent.fields.titleConflict)continue;
  const title=parent.title.replace(c.old,'原 '+c.old)+' · 用户更正为 '+c.next+'（#'+c.seq+'）';
  if(title.length>200)continue;
  const k=parents.get(t.id);
  const evidence=[...parent.evidence];
  for(const seq of [c.previous,c.seq])if(!owns(parent,seq))evidence.push({sourceId,seq});
  if(evidence.length>100)continue;
  const fields={...parent.fields,titleConflict:{...c,previousTitle:parent.title}};
  ops[k]={...ops[k],object:{...parent,title,evidence,fields}};
  tasks[i]={...t,title,refs:[...new Set([...t.refs,c.previous,c.seq])]};
  audit.corrections.push({task:t.id,refs:[c.previous,c.seq]});
 }
 // A path groups log excerpts for reading only. Missing or shared task anchors
 // do not prevent keeping the observation, and never establish task ownership.
 const eventKey=({seq,line,through})=>seq+'/'+line+'/'+through;
 const ledger=job.evolution?.runs??[];
 const signature=(file,event)=>digest([file,event]);
 const covered=new Set(),counts=new Map();
 for(const group of ledger)for(const e of group.events){
  const key=signature(group.file,e);
  counts.set(key,(counts.get(key)??0)+1);
 }
 for(const o of objects.values()){
  const indexed=o.fields.echoIndex?.key;
  const legacy=o.type==='configuration'&&o.id.startsWith('echo-')&&o.title.endsWith(' · 启动回显变化');
  if(!indexed&&!legacy)continue;
  const file=legacy?o.title.slice(0,-' · 启动回显变化'.length):null;
  for(const e of o.fields.evolution?.events??[]){
   if(!e.values||!owns(o,e.seq))continue;
   const key=indexed?digest([indexed,e]):signature(file,e);
   if(indexed||counts.get(key)===1)covered.add(key);
  }
 }
 const ids=new Set(objects.keys());
 for(const group of ledger){
  const seqs=[...new Set(group.events.map(e=>e.seq))];
  if(seqs.length>64||seqs.length<2||seqs.some(n=>!user.has(n)||!issued.has(n)||n>(job.target?.cursor??Infinity)))continue;
  const messages=seqs.map(n=>{
   const row=view.get(n);
   return row?.user&&row.message?.seq===n?row.message:null;
  });
  if(messages.some(m=>!m))continue;
  const fresh=runtimeGroups(messages).find(r=>r.key===group.key);
  if(!fresh||digest(fresh)!==digest(group))continue;
  const recorded=e=>covered.has(signature(fresh.file,e))||covered.has(digest([fresh.key,e]));
  const destinations=new Set(seqs.map(n=>anchors.get(n)).filter(Boolean));
  if(destinations.size===1&&audit.echoes.length<8){
   const [parentId]=destinations;
   const linked=seqs.filter(n=>anchors.get(n)===parentId);
   const events=fresh.events.filter(e=>linked.includes(e.seq));
   if(linked.length>=2&&events.length<=24&&!events.some(recorded)&&
     new Set(events.map(e=>digest(e.values))).size>=2){
    const key=digest([sourceId,parentId,fresh.key,linked]);
    const {patch,history}=historyPatch(graph,{note:'已回读同一任务直接引用的启动回显',runs:[{key,parentId}]},{runs:[{...fresh,events,key}]});
    const fact=patch.facts[0],{id,title,type,summary,certainty,refs}=fact;
    if(title.length<=200&&summary.length<=4000&&!ids.has(id)){
     ids.add(id);
     facts.push(fact);
     ops.push({type:'object.create',object:{id,type,title,certainty,fields:{summary,evolution:history.get(id)},
       evidence:refs.map(seq=>({sourceId,seq}))}},
      {type:'placement.put',placement:{id:'node-'+id,objectId:id,parentId:'node-'+parentId,sourceId,order:ops.length}});
     for(const e of events)covered.add(digest([fresh.key,e]));
     audit.echoes.push({id,parentId,refs});
    }
   }
  }
  const remainder=fresh.events.filter(e=>!recorded(e));
  if(!remainder.length)continue;
  // Page observations, not model work. Each entry stays within the evidence
  // limits and keeps the original sequence and line span for every excerpt.
  for(let i=0;i<remainder.length;i+=24){
   const events=remainder.slice(i,i+24);
   const refs=[...new Set(events.map(e=>e.seq))];
   const id='echo-source-'+digest([sourceId,fresh.key,events.map(eventKey)]).slice(0,24);
   if(ids.has(id))continue;
   ids.add(id);
   const title=fresh.file.slice(0,175)+' · 启动回显（归属待核）';
   const fields={summary:'用户贴出的启动回显。仅按日志中的配置路径索引；不判定任务归属、实例身份、配置生效或运行结果。',
    echoIndex:{key:fresh.key},evolution:{previous:null,events,reason:'从固定来源回读并分开保存各次回显。'}};
   sessionEchoes.push({id,refs,object:{id,type:'observation',title,certainty:'observation',
    fields,evidence:refs.map(seq=>({sourceId,seq}))},sourceId});
  }
 }
 return {graph:{...graph,tasks,facts},operations:ops,audit,sessionEchoes};
}

// Unowned observations are not eligible for storage inside someone else's
// task. If room runs out, record what remained audit-only without blocking Kit.
export function retainSessionEchoes(operations,rows){
 let result=operations;
 let chars=rows.length?JSON.stringify(operations).length:0;
 const audit=[];
 for(const {id,refs,object,sourceId} of rows){
  const pair=[{type:'object.create',object},
   {type:'placement.put',placement:{id:'node-'+id,objectId:id,sourceId,parentId:null,order:result.length}}];
  const nextChars=chars+JSON.stringify(pair).length-2+Number(result.length>0);
  const state=result.length+pair.length>298||nextChars>180000?'capacity':'ready';
  if(state==='ready'){
   if(result===operations)result=[...operations];
   result.push(...pair);
   chars=nextChars;
  }
  audit.push({id,refs,state});
 }
 return {operations:result,audit};
}
