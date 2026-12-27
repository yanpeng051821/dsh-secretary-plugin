import {quoteAt} from './full-build-reconcile.mjs';

// Project only human evidence already attached to that task. A source excerpt
// is a navigation aid, not a new claim, a guessed owner or a time of execution.
export function taskTurns(view,job,graph,quotes){
 const users=new Set(job.userSeqs);
 const shown=new Map(graph.tasks.map(t=>[t.id,new Set()]));
 for(const f of graph.facts){
   if(f.type!=='event'||!f.id.startsWith('change-')||!f.refs.every(n=>quotes?.has(n)))continue;
   for(const n of f.refs)shown.get(f.parentId)?.add(n);
 }
 const extra=new Map(),cache=new Map();
 for(const t of graph.tasks){
  const rows=[],seen=new Set();
  for(const n of [...new Set(t.refs)].sort((a,b)=>a-b)){
   if(!users.has(n)||shown.get(t.id).has(n))continue;
   if(!cache.has(n)){
    const m=view.get(n)?.message;
    cache.set(n,!m||m.role&&m.role!=='user'||m.truncated?null:quoteAt(view,n));
   }
   const q=cache.get(n);
   if(!q||q.text.length<7||seen.has(q.text)||/^(?:[>{[]|\$ |\d\d:\d\d:\d\d)|\b(?:ERROR|WARN|INFO|DEBUG|sshpass|curl|ssh)\b|cookie|credential|访问令牌|访问密钥/iu.test(q.text))continue;
   if(t.summary.includes(q.text))continue;
   seen.add(q.text);rows.push(q);
  }
  if(rows.length){
   const clipped=rows.length>8;
   const items=clipped?Array.from({length:8},(_,i)=>rows[Math.round(i*(rows.length-1)/7)]):rows;
   extra.set(t.id,{items,omitted:rows.length-items.length});
  }
 }
 return extra;
}
