import {digest} from './sources.mjs';

// The host controls record identity, sequence and read receipts. Only the
// secretary can decide whether two mentions concern the same deliverable.
export const evolutionMode=m=>m==='state-plain'||m==='state-indexed';
export const evolutionInstruction='本轮只复核草图中已有产物的状态和版本。查看原话之后的工具结果，区分要求、尝试、实际产出、后续修订和仍未验证的内容。若有 receiptIndex，它只给查找方向，不能证明对象归属或成功。也可用 full_list_evidence 查 record 目录。用 full_read_records 按结果序号读正文，核对路径、对象、版本和结果内容，必要时回查 user。不能把同名文件、另一个任务的结果、失败的更新或助手自述当成成功。不要抹掉旧版本。只在证据成立时修订已有 artifact 的同一 id，完整保留原归属字段；标题、summary、pending 与新状态一致。refs 和 revisions.refs 都要含新读到的有效工具结果序号。保存时仅用 full_save，含 note、tasks:[]、facts、links:[]、remove:[]、revisions:[{target,reason,refs}]。没有可核实变化就交空数组。';
export const evolutionPin=m=>digest(['evolution/1',m,evolutionInstruction]);
const requireThat=(ok,message)=>{if(!ok)throw Error(message);};
const fileLike=/\.(?:[a-z][a-z0-9]{0,8})(?=$|[\s"'。，、）)\]:,])/iu;
const failed=/(?:exit(?:_| )code["']?\s*[:=]\s*(?!0\b)-?\d+|traceback \(most recent call last\)|permission denied|no such file or directory|写入失败|保存失败)/iu;
// Compare only explicit absolute paths. Do not treat a bare basename as identity.
// Hash before saving local diagnostics. A different version can have a new name.
function fileKeys(text){
  return [...text.matchAll(/(?:^|[\s"'：:=(])((?:\/[^\s\/"'<>]+)+\/([^\s\/"'<>]+\.[a-zA-Z][a-zA-Z0-9]{0,8}))(?=$|[\s"'。，、）)\]:,])/gu)]
    .map(([,path,name])=>[digest(name),digest(path)]);
}
const writes=/^(?:write|edit|multiedit|save|create[_-]?file|apply[_-]?patch)$/i;
const instant=t=>{
  if(typeof t!=='number'&&typeof t!=='string')return null;
  const ms=typeof t==='number'?t:Date.parse(t);
  return Number.isFinite(ms)&&Math.abs(ms)<=8640000000000000?new Date(ms).toISOString():null;
};

export function receiptPlan({graph,userSeqs,directory,includeRequirements=false}){
  const users=new Set(userSeqs),windows=new Map(),rows=[];
  for(const obj of graph.facts.filter(f=>f.type==='artifact'||(includeRequirements&&f.type==='requirement'))){
    const origins=obj.refs.filter(n=>users.has(n));
    for(const n of origins){
      if(!windows.has(n))windows.set(n,new Set());
      windows.get(n).add(obj.id);
    }
  }
  let i=0;
  for(const row of directory){
    if(row.type!=='tool-result')continue;
    while(i<userSeqs.length&&userSeqs[i]<row.seq)i++;
    const origin=userSeqs[i-1],ids=windows.get(origin);
    if(ids)rows.push({seq:row.seq,origin,ids:[...ids]});
  }
  return rows;
}
export function inspectReceipts(view,plan,target){
  const result=[],seen=new Set();
  for(const {seq,origin,ids} of plan){
    if(seq>target.cursor||seq<=origin||seen.has(seq))continue;
    seen.add(seq);
    const row=view.get(seq);
    if(row.tool?.type!=='tool-result'||!row.toolKey)continue;
    const call=view.priorCall(row.toolKey,seq);
    if(call.match!=='matched'||call.callSeq<=origin)continue;
    const body=row.evidence?.text??'';
    const hint=writes.test(call.callTool)?'write':fileLike.test(body.slice(0,2400))?'file':'other';
    const state=row.tool.isError===true||failed.test(body)?'failed':
      row.tool.isError===false&&body.trim()?'returned':'unknown';
    result.push({seq,origin,ids,call:call.callSeq,recordedAt:instant(row.tool.time),hint,state,files:fileKeys(body.slice(0,2400))});
  }
  return result;
}
export function receiptIndex(receipts){
  const entries=[];
  for(const r of receipts){
    if(r.hint==='other')continue;
    entries.push([r.origin,r.call,r.seq,r.hint,r.state]);
  }
  return {keys:['userSeq','callSeq','resultSeq','hint','transport'],count:entries.length,
    entries:entries.slice(-64),complete:entries.length<=64};
}

// A host-side inspection does not issue an address. Require a fresh tool delivery
// and a revision tied to that result. Keep the old summary for as-of reading.
export function recordEvolution(graph,patch,ledger){
  requireThat(!patch.tasks.length&&!patch.links.length&&!patch.remove.length,'本轮仅复核已有产物');
  const history=new Map(),reads=new Set(ledger.reads);
  for(const f of patch.facts){
    const prior=graph.facts.find(x=>x.id===f.id&&x.type==='artifact');
    requireThat(prior&&f.type==='artifact','须沿用已有产物及类型');
    for(const key of ['taskId','parentId','ownerRefs','ownerBasis','alsoUnder','phase'])
      requireThat(JSON.stringify(f[key])===JSON.stringify(prior[key]),'状态修订不能改变原入口或归属 '+key);
    requireThat(Array.isArray(f.refs),'产物修订需要引用');
    const decision=patch.revisions?.find(d=>d.target===f.id);
    const newRecords=ledger.receipts.filter(r=>r.ids.includes(f.id)&&f.refs.includes(r.seq)&&!prior.refs.includes(r.seq));
    for(const n of f.refs)if(!prior.refs.includes(n)&&!ledger.users.has(n))
      requireThat(newRecords.some(r=>r.seq===n)&&reads.has(n),'只能新增当前对象范围内已回读的结果');
    const support=newRecords.filter(r=>r.state==='returned'&&reads.has(r.seq)&&decision?.refs.includes(r.seq));
    requireThat(support.length,'缺少本次读过且未报错的匹配结果，须同时列入事实与修订依据');
    const known=fileKeys([prior.title,prior.summary].join(' '));
    for(const r of support)for(const [name,path] of r.files??[]){
      const paths=known.filter(([key])=>key===name);
      requireThat(!paths.length||paths.some(([,p])=>p===path),'同名文件的路径不同，不能自动合为一个产物');
    }
    const events=support.map(({seq,origin,call,recordedAt})=>({seq,origin,call,recordedAt}));
    history.set(f.id,{previous:{title:prior.title,summary:prior.summary,status:prior.status??null,
      pending:prior.pending??[],certainty:prior.certainty??'inference',refs:prior.refs},events,reason:decision.reason});
  }
  return history;
}

// Offline experiment only. Visit the latest turn of each object first, then
// older turns. Within a turn show a direct write first and favour later results.
// Returning a candidate never grants a read or changes the type of a requirement.
export function followUpIndex(receipts){
  const grouped=new Map();
  for(const r of receipts){
    if(r.hint==='other')continue;
    for(const id of r.ids){
      if(!grouped.has(id))grouped.set(id,new Map());
      const byOrigin=grouped.get(id);
      if(!byOrigin.has(r.origin))byOrigin.set(r.origin,[]);
      byOrigin.get(r.origin).push(r);
    }
  }
  const priority=r=>r.hint==='write'?0:1;
  const windows=[...grouped.values()].map(byOrigin=>[...byOrigin.entries()].sort(([a],[b])=>b-a)
    .map(([,rows])=>rows.sort((a,b)=>priority(a)-priority(b)||b.seq-a.seq)));
  const queues=[];
  for(let i=0;windows.some(w=>i<w.length);i++)for(const w of windows)if(w[i])queues.push(w[i]);
  const ordered=new Map();
  for(let i=0;queues.some(q=>i<q.length)&&ordered.size<64;i++)
    for(const q of queues)if(q[i]&&ordered.size<64)ordered.set(q[i].seq,q[i]);
  const index=receiptIndex([...ordered.values()]);
  const count=new Set(receipts.filter(r=>r.hint!=='other').map(r=>r.seq)).size;
  return {...index,count,complete:count===ordered.size};
}
