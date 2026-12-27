// Show later artifact evidence beside the earlier open question. This is
// cross-referencing, never an answer about intent or an acceptance decision.
const parent=o=>o.taskId??o.parentId;
const counts=text=>new Set(Array.from(text.matchAll(/:\s*(\d+)\s*(?=[,}])/gu),m=>m[1]));
export function linkPendingResults(graph,patch,job,grounded=false){
 const history=new Map(Object.entries(job.timeFields??{}));
 const ledger=job.evolution;
 if(!ledger?.attached?.length)return history;
 const assigned=new Set(patch.facts.map(o=>o.id));
 const artifacts=graph.facts.filter(o=>o.type==='artifact'&&parent(o));
 for(const issue of graph.facts){
   if(issue.type!=='unresolved'||!parent(issue)||!issue.pending?.length||assigned.has(issue.id)||history.has(issue.id))continue;
   if(issue.status!=null&&issue.status!=='open')continue;
   const origin=issue.refs.reduce((a,b)=>Math.max(a,b),-1);
   if(!job.userSeqs.includes(origin))continue;
   const owners=artifacts.filter(a=>parent(a)===parent(issue)&&a.refs.includes(origin));
   if(owners.length!==1)continue;
   const artifact=owners[0],event=history.get(artifact.id)?.events?.at(-1);
   if(!event||event.origin!==origin||!artifact.refs.includes(event.seq)||!ledger.attached.includes(event.seq))continue;
   const receipts=ledger.receipts.filter(r=>r.seq===event.seq);
   if(receipts.length!==1)continue;
   const r=receipts[0];
   if(r.origin!==origin||r.call!==event.call||!(origin<r.call&&r.call<r.seq)||r.state!=='returned'||
      r.path!==event.path||r.file!==event.file||r.action!=='write'||event.action!==r.action||!r.numbers)continue;
   // A relative edit after an absolute write is not proof of identity.
   // Preserve the dated write only, without citing or merging that edit.
   const other=ledger.receipts.filter(x=>x.seq!==r.seq&&x.origin===origin&&x.path!==r.path);
   if(other.some(x=>!(r.path.startsWith('/')&&x.action==='edit'&&x.seq>r.seq&&x.file===r.file&&
     !x.path.startsWith('/')&&r.path.endsWith('/'+x.path))))continue;
   const caution=other.length?'另有同名相对路径的编辑线索，未合并，不能据此断言文件现状。':'';
   if(ledger.receipts.some(x=>x.seq>r.seq&&(x.path===r.path||x.from===r.path)))continue;
   const keys=counts(r.numbers);
   if(!Array.from((issue.title+' '+issue.summary).matchAll(/(?<![\d.])\d+(?![\d.])/gu),m=>m[0]).some(n=>keys.has(n)))continue;
   const reason='同一任务下，疑问的最后一条原话直接对应唯一产物的后续写入。并列展示回执，保留未解释的原意。';
   const previous={title:issue.title,summary:issue.summary,status:issue.status??null,certainty:issue.certainty??'inference',refs:issue.refs,pending:issue.pending};
   history.set(issue.id,{previous,events:[event],reason,artifactId:artifact.id,reported:r.numbers});
   if(grounded){
     // Do not let a former unknown continue to read like a current finding.
     // Keep the exact old text in history.previous and the question open.
     patch.facts.push({...issue,title:'写入结果与原问题 · '+issue.title,
       summary:'文件 '+r.file+' 在 #'+r.seq+' 的写入结果为 '+r.numbers+'。'+caution+
         '\n此前的疑问（截至 #'+origin+'）：'+issue.pending.join('、')+'。写入记录不能证明此前表述的原意或用户验收。',
       pending:issue.pending.map(p=>'历史问题 · '+p),refs:[...issue.refs,r.seq]});
   }else patch.facts.push({...issue,title:'原问题与后续写入 · '+issue.title,
     summary:'截至 #'+origin+' 的疑问：'+issue.summary+'\n后续 #'+r.seq+' 写入 '+r.file+'，工具返回 '+r.numbers+
       '。这是该次写入记录，不能据此确认此前表述的原意或用户验收。'+caution,
     pending:issue.pending.map(p=>'原待核项（请对照后续写入记录） · '+p),refs:[...issue.refs,r.seq]});
   patch.revisions.push({target:issue.id,reason,refs:[origin,r.seq]});
 }
 return history;
}
