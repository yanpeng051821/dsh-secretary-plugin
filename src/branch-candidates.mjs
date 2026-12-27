function atOrAfter(rows, seq, key) {
  let lo=0, hi=rows.length;
  while(lo<hi){
    const mid=lo+Math.floor((hi-lo)/2);
    if(key(rows[mid])<seq)lo=mid+1;else hi=mid;
  }
  return lo;
}

// The next user message bounds a search window, not an event's business owner.
// The directory is ordered and contains no bodies or restored-context copies.
export function windowCandidates(order, job) {
  const chosen=order.candidates??[];
  const selected=new Set(chosen);
  const anchors=[...new Set([...chosen.flatMap(address=>{
    const item=order.pool[address];
    return item?.kind==='user'?[item.seq]:[];
  }),...order.refs])];
  const suggestions=new Map();
  for(const anchor of anchors){
    const i=atOrAfter(job.userSeqs,anchor,n=>n);
    if(job.userSeqs[i]!==anchor)continue;
    const end=Math.min(job.target.cursor+1,job.userSeqs[i+1]??Infinity,anchor+49);
    const kinds=new Set();
    for(let j=atOrAfter(job.directory,anchor+1,row=>row.seq);j<job.directory.length;j++){
      const {seq,type}=job.directory[j];
      if(seq>=end)break;
      const kind=type==='assistant'?'reply':type==='tool-result'?'record':null;
      if(!kind||kinds.has(kind))continue;
      kinds.add(kind);
      const address=`${kind}:${seq}`;
      if(!selected.has(address)&&!suggestions.has(address))suggestions.set(address,{address,kind,seq,anchor});
      if(suggestions.size===3)return [...suggestions.values()];
    }
  }
  return [...suggestions.values()];
}
