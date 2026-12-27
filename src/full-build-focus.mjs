// Keep the source preview unchanged. Flag a small, diverse sample of
// uncited turns. Signals are routing hints, never evidence of an event.
const signals=[
 /更正|纠正|记错|搞错|弄错|错了|不对|改口|有误|其实是|并非|而非|不是.+(?:是|而)|\b(?:correction|mistake|instead)\b/iu,
 /改[为用成到]|改一下|换[个成用回]|切换|放弃|重新|撤销|回到|恢复|沿用|还是|之前|原来|\b(?:switch|revert|resume|previously)\b/iu,
 /同时|并行|依然|仍然|保持|继续|不用|暂时|先.{1,20}(?:再|后)|逐[一项个]|一个个|分别|\b(?:while|keep|first|then)\b/iu,
 /目标|最初|打算|准备|需要|希望|想要|计划|方案|能否|怎么|如何|为什么|\b(?:goal|plan|why|how)\b/iu
];
export const focusRules='sequence.focus 每行是待检查的 [用户序号,原话摘录]。大任务存在不等于保留了这处变化。先核对每条所处阶段、前后原话和具体对象。适宜保留且有上下文的变化用 episodes 按任务合并，refs 含该序号及相关原话，跨段也可。确实没有新增、已具体表达、归属不清或证据不足，可以不写入，在对应范围 checks 的 omit 数组逐条填 {seq,reason} 简述具体理由。每个候选只需入图或说明省略之一，不要凑引用。也请检查候选以外的内容。';
export function focusSequence(sequence,job,graph,quoteAt,view){
 const used=new Set([...graph.tasks,...graph.facts,...graph.links].flatMap(o=>[...o.refs,...o.ownerRefs??[]]));
 const clues=new Set(job.timeline.flatMap(t=>t.refs));
 const candidates=[],seen=new Set();
 for(const n of job.userSeqs){
  if(used.has(n)||!clues.has(n))continue;
  const text=quoteAt(view,n)?.text;
  if(!text||text.length<7||seen.has(text)||/^(?:[>{[]|\$ |\d\d:\d\d:\d\d)|\b(?:ERROR|WARN|INFO|DEBUG)\b/u.test(text))continue;
  seen.add(text);
  const tags=signals.flatMap((pattern,i)=>pattern.test(text)?[i]:[]);
  if(!tags.length)continue;
  candidates.push({n,text,tags,score:tags.length*2+Number(!text.endsWith('…'))+Number(tags.includes(0))});
 }
 const batches=[];
 for(const [start,end] of sequence.ranges){
  const rows=candidates.filter(r=>start<=r.n&&r.n<=end).sort((a,b)=>b.score-a.score||a.n-b.n);
  const selected=new Set();
  for(let i=0;i<signals.length;i++){
   const entry=rows.find(r=>r.tags.includes(i)&&!selected.has(r));
   if(entry)selected.add(entry);
  }
  for(const r of rows)if(selected.size<4)selected.add(r);
  batches.push([...selected]);
 }
 const focus=[];
 let size=2;
 for(let i=0;i<4;i++)for(const batch of batches){
  const r=batch[i];
  if(!r)continue;
  const row=[r.n,r.text.slice(0,98)+(r.text.length>98?'…':'')];
  const cost=JSON.stringify(row).length+1;
  if(size+cost<=3200){focus.push(row);size+=cost;}
 }
 focus.sort((a,b)=>a[0]-b[0]);
 return {...sequence,focus};
}

// Run against the projected operations, after redaction and de-duplication.
// An episode supplied by the model can disappear during that projection.
export function verifyFocus(sequence,checks,operations){
 const excerpts=new Set(operations.flatMap(op=>(op.object?.fields.userHistory??[]).map(q=>q.seq)));
 const pending=new Set(sequence.focus.map(([n])=>n));
 const skipped=new Map();
 for(const c of checks){
  if(c.omit!==undefined&&!Array.isArray(c.omit))throw Error('omit 应为数组');
  for(const o of c.omit??[]){
   if(!pending.has(o?.seq)||o.seq<c.start||o.seq>c.end||skipped.has(o.seq)||excerpts.has(o.seq)||
     typeof o.reason!=='string'||!o.reason.trim()||o.reason.length>160)
     throw Error('omit 只填本段未进变化摘录的 focus 序号，各一次，说明理由（不超过160字）。核对 #'+Number(o?.seq));
   skipped.set(o.seq,o.reason.trim());
  }
 }
 const missing=[...pending].filter(n=>!excerpts.has(n)&&!skipped.has(n));
 if(missing.length)throw Error('尚未进入变化摘录的 focus 序号 '+missing.join('、')+'，请保留其余内容，在对应段补 omit 及理由，或提供有依据的演变。');
 return [...pending].map(seq=>skipped.has(seq)?{seq,kept:false,reason:skipped.get(seq)}:{seq,kept:true});
}
