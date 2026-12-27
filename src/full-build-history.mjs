import {reconcileMode} from './full-build-reconcile.mjs';
import {digest,redact} from './sources.mjs';
import {scenarioProfile} from './scenario-extractors.mjs';
import {receiptPlan,inspectReceipts} from './full-build-evolution.mjs';

export const historyMode=m=>reconcileMode(m)||['history-search','history-guided','history-packet'].includes(m);
export const historyInstruction=`本轮复核对象的演变。草稿可能只记了要求，产物还不存在，也可能已有对象。receiptIndex.files 按实际路径分组。steps 每行第一列是 resultSeq。若有 excerpt，它是已交给你的成功写入回执原文，可直接引用，无需再查；没有 excerpt 就用 full_read_records 每次最多8个结果序号。目录本身不作证。只查这些变动，先核对创建、历次修订与最新版本。辨别多次纠正和中途改变方向，区分用户要求、实际写入、验收。保留原目标、写作要求和旧版演变，消除父任务及子项里已过期的待办和路径，不能据写入推断内容达标。没有对应关系就略过。更新后的任务摘要应能独立阅读，不能复制已失效的待办。不能从写入推断收件人已收到。
不使用 full_repair。一次提交各项，每项摘要简洁，避免重复抄写，防止漏掉其他任务的产物。本工序只交 full_save({note,deliveries:[{anchor,title,summary,results,taskSummary,requestSummary,reason,pending}],runs:[{key,parentId}]})。anchor 必须是图中对应的已有 artifact 或要求的 id，两者皆无时填所属任务 id。每份逻辑产物一项。results 使用最初创建与最后一次写入的 resultSeq，若确定多版为同一产物请合并演变，交代每版的关键变化。严禁填 userSeq、调用、未读回执或日志序号。同名异路径必须分开，只有 move 记录能连接旧址和新址；移动后旧址仅作历史。同一份文件搬移、改版都归为一项，保留需求变化的关键节点，不能把旧址当现址。summary 说明版本变化和最新可用内容，taskSummary 是保留原任务其他内容的完整更新摘要，requestSummary 是保留原要求的历史表述，pending 只列确实未确认的事项。宿主自动保留旧值和文件位置。把 runIndex 中可以定位到任务的回显用 key 和任务 parentId 指定阅读入口，数值由宿主逐次保留，不认定成功。日志不能写在 deliveries。无依据时交空数组。`;
const ensure=(v,msg)=>{if(!v)throw Error(msg);};
const uniq=a=>[...new Set(a)];
const str=v=>typeof v==='string'&&v.trim().length>0;
const instant=t=>Number.isFinite(t)&&Math.abs(t)<=8640000000000000?new Date(t).toISOString():null;
const write=/^(?:Stdout:\s*)?(successfully (?:created and wrote to new file:|edited file:)|written|wrote|updated|saved|generated|写入|已保存|已生成)\s*([^\r\n]{1,260}?\.[a-z][a-z0-9]{0,8})(?=\s|$)/i;
const sensitive=/pass|token|secret|auth|credential|key|cookie|bearer|[<>@]|:\/\//i;

// Scenario-specific log echo parsing lives in the active profile. The generic
// default recognises no structured launch/echo blocks.
export function runtimeGroups(messages, profile = scenarioProfile()) { return profile.runtimeGroups(messages); }

// Recognise only a literal, successful move followed by a listing of that
// destination in the same call. Never execute a history command.
function moveReceipt(view,r,text){
  if(!/exit code:\s*0\b/i.test(text))return;
  let command;
  try{
    const call=JSON.parse(view.get(r.call).evidence.text);
    if(!/^(bash|shell)$/i.test(call.name))return;
    const args=typeof call.arguments==='string'?JSON.parse(call.arguments):call.arguments;
    command=args.command;
  }catch{return;}
  if(typeof command!=='string'||/[\n\r`$;|<>\\]/.test(command))return;
  const match=/^(?:mkdir -p "[^"]+" && )?mv "(\/[^"]+)" "(\/[^"]+\/)" && ls -[a-zA-Z]+ "\2"$/.exec(command.trim());
  if(!match)return;
  const from=match[1],file=from.split('/').at(-1),path=match[2]+file;
  if(!file||path===from||sensitive.test(command)||!text.split(/\r?\n/).some(l=>l.trimEnd().endsWith(' '+file)))return;
  return {...r,ids:[],action:'move',file,path,from,excerpt:command+'\n'+text.split(/\r?\n/).find(l=>l.trimEnd().endsWith(' '+file)).trim().slice(-300)};
}

export function collectHistory(view,job){
  const {userSeqs,directory,target}=job;
  // Discovery must not depend on a successful first pass of object typing.
  const graph={facts:[{type:'artifact',id:'discovery',refs:userSeqs}]};
  const plan=receiptPlan({graph,userSeqs,directory});
  const receipts=[];
  for(const r of inspectReceipts(view,plan,target)){
    if(r.state!=='returned')continue;
    const text=view.get(r.seq).evidence.text.slice(0,2400).trimStart();
    const m=write.exec(text);
    if(!m){
      const move=moveReceipt(view,r,text);
      if(move&&receipts.some(p=>p.path===move.from))receipts.push(move);
      continue;
    }
    if(sensitive.test(m[2])||redact(m[2])!==m[2]||/\b(?:failed|error|not saved)\b/i.test(text.split('\n',1)[0]))continue;
    if(!/^successfully/i.test(m[1])&&!/exit(?:_| )code["']?\s*[:=]\s*0\b/i.test(text))continue;
    const path=m[2],file=path.split('/').at(-1);
    const line=text.split(/\r?\n/)[1]?.trim();
    const numbers=line&&line.length<=240&&!sensitive.test(line)&&/^\{(?:['"][\p{L}\d ._-]{1,42}['"]:\s*\d{1,9},?\s*)+\}$/u.test(line)?line:null;
    receipts.push({...r,ids:[],path,file,numbers,excerpt:m[0]+(numbers?'\n'+numbers:''),action:/edit|updated/i.test(m[1])?'edit':'write'});
  }
  for(const move of receipts.filter(r=>r.action==='move')){
    for(const r of receipts)if(r.seq<move.seq&&(r.destination??r.path)===move.from)r.destination=move.path;
  }
  const messages=userSeqs.map(seq=>view.get(seq).message).filter(Boolean);
  const runs=runtimeGroups(messages);
  return {receipts,runs,reads:[]};
}

export function historyIndex(ledger,timeline,packet=false){
  const clues=new Map();
  for(const t of timeline)for(const n of t.refs)clues.set(n,t.title.slice(0,95));
  const groups=[];
  const absoluteNames=new Set(ledger.receipts.filter(r=>r.path.startsWith('/')).map(r=>r.file));
  for(const [path,rows] of Map.groupBy(ledger.receipts,r=>r.destination??r.path)){
    // A relative reference with an ambiguous base stays in the audit ledger.
    // Never turn it into an alias of an absolute path.
    if(!path.startsWith('/')&&absoluteNames.has(rows[0].file))continue;
    const first=rows[0],last=rows.at(-1);
    const origins=[...Map.groupBy(rows,r=>r.origin).values()].map(group=>group.at(-1));
    const steps=uniq([first,...rows.filter(r=>r.action==='move'),...origins.slice(-3)]).sort((a,b)=>a.seq-b.seq).map(r=>[r.seq,r.action,r.origin,clues.get(r.origin)??'',...(packet?[r.excerpt]:[])]);
    groups.push({file:first.file,identity:digest(path).slice(0,12),last:last.seq,steps});
  }
  groups.sort((a,b)=>b.last-a.last);
  const files=[];
  for(const g of groups){if(files.flatMap(f=>f.steps).length+g.steps.length>16||JSON.stringify([...files,g]).length>9000)break;files.push(g);}
  return {columns:['resultSeq','action','userSeq','clue',...(packet?['excerpt']:[])],files,total:groups.length};
}
export function runIndex(ledger,timeline){
  return ledger.runs.slice(0,12).map(g=>({key:g.key,file:g.file,seqs:uniq(g.events.map(e=>e.seq)).slice(-12),
    clues:timeline.filter(t=>t.refs.some(n=>g.events.some(e=>e.seq===n))).slice(-2).map(t=>t.title.slice(0,95))}));
}
const snapshot=o=>o?{title:o.title,summary:o.summary,status:o.status??null,certainty:o.certainty??'inference',pending:o.pending??[],refs:o.refs}:null;
const parentOf=f=>f.taskId??f.parentId;
const stamp=(id,key)=>key+'-'+digest(id).slice(0,20);
export function historyPatch(graph,value,ledger){
  value={...value};
  for(const k of ['runs','deliveries']){
    if(value[k]===undefined)value[k]=[];
    if(typeof value[k]==='string')try{value[k]=JSON.parse(value[k]);}catch{}
  }
  ensure(str(value.note)&&Array.isArray(value.deliveries)&&Array.isArray(value.runs),'仅用 note、deliveries、runs 交稿，无变化用空数组');
  ensure(!['tasks','facts','links','remove','revisions'].some(k=>value[k]?.length),'请通过 deliveries 和 runs 提交，不能另改图');
  const patch={note:value.note,tasks:[],facts:[],links:[],remove:[],revisions:[]};
  const history=new Map(),used=new Set(),parents=new Map();
  const revise=(prior,row,events,reason)=>{
    ensure(!history.has(row.id),'同一对象只能修订一次 '+row.id);
    if(prior&&digest(prior)===digest(row))return;
    if(prior)patch.revisions.push({target:row.id,reason,refs:events.map(e=>e.seq)});
    history.set(row.id,{previous:snapshot(prior),events,reason});
  };
  for(const d of value.deliveries){
    ensure([d.anchor,d.title,d.summary,d.taskSummary,d.reason].every(str)&&Array.isArray(d.results)&&d.results.length,'产物须有 anchor、title、summary、taskSummary、reason 和写入结果 results');
    const prior=graph.facts.find(f=>f.id===d.anchor);
    const parent=graph.tasks.find(t=>t.id===(prior?parentOf(prior):d.anchor));
    ensure(parent,'找不到任务入口 '+d.anchor);
    const artifact=prior?.type==='artifact';
    ensure(!prior||artifact||['constraint','requirement','issue'].includes(prior.type),'请选择要求、产物或任务入口');
    const selected=new Set(d.results);
    for(const move of ledger.receipts.filter(r=>r.action==='move')){
      if(ledger.receipts.some(r=>selected.has(r.seq)&&r.seq<move.seq&&r.path===move.from)){
        ensure(ledger.attached?.includes(move.seq)||ledger.reads.includes(move.seq),'旧路径已移动，须读移动回执 #'+move.seq);
        selected.add(move.seq);
      }
    }
    const events=[...selected].sort((a,b)=>a-b).map(seq=>{
      const r=ledger.receipts.find(r=>r.seq===seq);
      ensure(r&&(ledger.reads.includes(seq)||ledger.attached?.includes(seq)),'#'+seq+' 不是本轮读过的成功文件写入结果');
      ensure(!used.has(seq),'写入记录不能重复用于另一产物');used.add(seq);
      const {origin,call,recordedAt,file,path,action,from}=r;
      return {origin,seq,call,recordedAt,file,path,action,...(from?{from}:{})};
    });
    const latest=events.at(-1);
    ensure(!/已验收|验收通过|用户已确认完成/u.test([d.title,d.summary,d.taskSummary].join(' ')),'写入记录不能证明用户验收');
    ensure(!/(?:仍欠|尚未交付|还欠|未产出|尚未生成|未落盘|待产出|尚未产出|仍待生成)/u.test([d.taskSummary,d.requestSummary,d.title].join(' ')),'上级或要求仍保留未产出的断言，请与写入状态同步，验收可保留未核');
    const names=new Map();
    const parentId=parent.id;
    const anchored=uniq([...(prior?.refs??[]),...parent.refs,...graph.facts.filter(f=>parentOf(f)===parentId).flatMap(f=>f.refs)]);
    // Require an existing source connection when the same user turn is explicitly
    // attached to another branch. Unanchored turns need the agent's stated basis.
    for(const e of events)if(!anchored.includes(e.origin))
      ensure(!graph.facts.some(f=>['requirement','artifact'].includes(f.type)&&parentOf(f)!==parentId&&f.refs.includes(e.origin)),'回执的原话属于另一分支，需核对入口');
    for(const e of events){
      if(e.from&&names.get(e.file)===e.from)names.delete(e.file);
      ensure(!names.has(e.file)||names.get(e.file)===e.path,'同名异路径不能自动合并');
      names.set(e.file,e.path);
      if(artifact)for(const p of (prior.summary+' '+prior.title).match(/\/[^\s"'，。；、]+\.[a-zA-Z0-9]+/g)??[])
        ensure(!p.endsWith('/'+e.file)||!e.path.startsWith('/')||p===e.path||events.some(m=>m.from===p&&m.path===e.path),'同名异路径须分开');
    }
    ensure(!ledger.receipts.some(r=>r.path===latest.path&&r.seq>latest.seq),'同一路径还有后续写入，请核对最后一条');
    const id=artifact?prior.id:stamp([parent.id,latest.path],'output');
    ensure(artifact||!graph.facts.some(f=>f.id===id),'该产物已有入口，请沿用已有 id');
    const refs=uniq(events.flatMap(e=>[e.origin,e.seq]));
    const output={...(artifact?prior:{id,type:'artifact',parentId:parent.id}),title:d.title,
      summary:d.summary+'\n最新写入记录：'+latest.path,refs:uniq([...(artifact?prior.refs:[]),...refs]),
      status:'有写入记录',certainty:'observation',pending:d.pending??[]};
    revise(artifact?prior:null,output,events,d.reason);
    patch.facts.push(output);
    if(prior&&!artifact){
      ensure(str(d.requestSummary),'保留原要求，请填写 requestSummary');
      const req={...prior,summary:d.requestSummary,status:'已关联产物',pending:d.pending??[],refs:uniq([...prior.refs,...refs])};
      revise(prior,req,events,d.reason);patch.facts.push(req);
      patch.links.push({from:id,to:prior.id,kind:'responds_to',basis:d.reason,refs});
    }
    const updates=parents.get(parent)??[];
    updates.push({d,refs,events});parents.set(parent,updates);
  }
  for(const [parent,updates] of parents){
    const row={...parent,summary:uniq(updates.map(u=>u.d.taskSummary)).join('\n')+'\n写入记录：'+updates.map(u=>u.events.at(-1).file).join('、'),refs:uniq([...parent.refs,...updates.flatMap(u=>u.refs)])};
    revise(parent,row,updates.flatMap(u=>u.events),updates.map(u=>u.d.reason).join('；'));patch.tasks.push(row);
  }
  for(const {key,parentId} of value.runs){
    const group=ledger.runs.find(g=>g.key===key);
    ensure(group&&graph.tasks.some(t=>t.id===parentId),'请用 runIndex.key 和已有任务 parentId');
    const id=stamp(key,'echo'),events=group.events;
    ensure(!history.has(id)&&!graph.facts.some(f=>f.id===id),'已有这组回显');
    const summary=events.map(e=>'#'+e.seq+' 第'+e.line+'行 '+e.clock+' '+Object.entries(e.values).map(([k,v])=>k+'='+v).join(' ')).join('\n');
    patch.facts.push({id,type:'configuration',parentId,title:group.file+' · 启动回显变化',summary:summary+'\n同路径的日志摘录，不能推定同机、运行成功或当前仍在运行。',refs:uniq(events.map(e=>e.seq)),certainty:'observation'});
    history.set(id,{previous:null,events,reason:'按原话顺序分开记录同路径日志中实际显示的不同参数。'});
  }
  return {patch,history};
}
