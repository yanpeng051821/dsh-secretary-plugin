import {shortReviewInstruction,conditionMode} from './full-build-conditions.mjs';
import {usesBatches,batchInstruction} from './full-build-batches.mjs';
import {timeTrial,windowInstruction,focusInstruction,routeInstruction} from './full-build-windows.mjs';
import {reconcileMode,reconcileInstruction,orderedMode,orderedInstruction} from './full-build-reconcile.mjs';
import {historyMode,historyInstruction} from './full-build-history.mjs';
// Coverage is an address cross-check. A reference is neither a semantic match nor
// proof that the cited source supports the claim. Never issue evidence here.
import {activityInstruction,activityReview,organize,packActivities} from './full-build-activities.mjs';
import {evolutionMode,evolutionPin} from './full-build-evolution.mjs';
import {digest} from './sources.mjs';

export const coverageInstruction='请检查草图是否漏掉可独立接续的任务、对象、疑问、约束或重要修订。按实际内容归组，重复或已概括的无需再记。引用重合不保证意思完整，没有同号引用也可能已合并。线索只用于定位，先用 full_lookup 的 user 按 seq、part 核对新增依据，必要时续读。区分要求、实际发生和未决。只修正证据充分的少量缺口，不为增加覆盖率添节点。用 full_save 提交 note、tasks、facts、links、remove，只交变化，允许全部为空数组；新增入口、替换、删除需 revisions。';
export const coverageModes=['index','trace'];
export function coveragePin(mode){
  if(mode==null)return null;
  if(conditionMode(mode))return digest([mode==="reconcile-owners"?"owners/6":"conditions/1",mode,historyInstruction,batchInstruction,shortReviewInstruction(mode)]);
  if(usesBatches(mode))return digest(['review-batches/2',mode,historyInstruction,batchInstruction]);
  if(mode==='reconcile-route')return digest(['route/2',mode,historyInstruction,routeInstruction]);
  if(mode==='reconcile-focus')return digest(['focus/2',mode,historyInstruction,focusInstruction]);
  if(mode==='reconcile-grounded')return digest(['evidence-basis/2',mode,historyInstruction,windowInstruction]);
  if(timeTrial(mode))return digest(['time-windows/5',mode,historyInstruction,windowInstruction]);
  if(reconcileMode(mode))return digest(['reconcile/4',mode,historyInstruction,orderedMode(mode)?orderedInstruction:reconcileInstruction]);
  if(historyMode(mode))return digest(['history/1',mode,historyInstruction]);
  if(evolutionMode(mode))return evolutionPin(mode);
  if(activityReview(mode))return digest(['activities/1',mode,activityInstruction]);
  if(!coverageModes.includes(mode))throw Error('未知覆盖复核条件');
  return digest(['coverage/1',mode,coverageInstruction]);
}

const seqs=values=>[...new Set(values)];
function refsOf(rows){
  const index=new Map();
  for(const [id,refs] of rows)for(const n of refs??[]){
    if(!Number.isSafeInteger(n)||n<0)throw Error('来源序号无效');
    if(!index.has(n))index.set(n,new Set());
    index.get(n).add(id);
  }
  return index;
}

export function traceCoverage({timeline,userSeqs,skeleton,graph}){
  const users=new Set(userSeqs);
  if(users.size!==userSeqs.length||userSeqs.some(n=>!Number.isSafeInteger(n)||n<0))throw Error('用户序号清单无效');
  const anchors=refsOf(skeleton.tasks.map(t=>[t.id,t.refs]));
  const objects=refsOf([...graph.tasks,...graph.facts].map(t=>[t.id,t.refs]));
  const edges=refsOf([...graph.links.map(l=>[[l.from,l.kind,l.to].join('/'),l.refs]),
    ...graph.facts.filter(f=>f.taskId).map(f=>[[f.id,'belongs_to',f.taskId].join('/'),f.ownerRefs])]);
  const clues=refsOf(timeline.map((row,i)=>[i,row.refs]));
  for(const n of clues.keys())if(!users.has(n))throw Error('线索超出已读用户原话范围');
  const paths=userSeqs.map(seq=>({seq,clues:[...clues.get(seq)??[]],anchors:[...anchors.get(seq)??[]],
    objects:[...objects.get(seq)??[]],relations:[...edges.get(seq)??[]]}));
  const hit=n=>objects.has(n)||edges.has(n);
  const rows=timeline.map((row,offset)=>{
    const refs=seqs(row.refs);
    if(!refs.length)throw Error('线索缺少来源');
    const linked=refs.filter(hit);
    return {offset,refs,linked,state:!linked.length?'none':linked.length===refs.length?'all':'some'};
  });
  const count=predicate=>paths.filter(predicate).length;
  return {rows,paths,summary:{users:users.size,clues:rows.length,
    all:rows.filter(r=>r.state==='all').length,some:rows.filter(r=>r.state==='some').length,
    none:rows.filter(r=>r.state==='none').length,withoutClue:count(r=>!r.clues.length),
    withoutClueOrGraph:count(r=>!r.clues.length&&!hit(r.seq)),
    anchorNotRetained:count(r=>r.anchors.length&&!hit(r.seq)),
    graphUsers:count(r=>hit(r.seq)),relationOnly:count(r=>!r.objects.length&&r.relations.length)}};
}

// Same chronological sample in both arms. Reserve space for the graph, manual and repair diagnostics.
export function coverageHandoff(data,mode,budget=22000){
  if(activityReview(mode)){
    if(!Number.isSafeInteger(budget)||budget<1024)throw Error('活动交接参数无效');
    if(mode==='activity-packed'){
      traceCoverage(data);
      return packActivities(data,budget,()=>coverageHandoff(data,'activity',budget));
    }
    return organize(coverageHandoff(data,'index',Math.floor(budget*0.84)),data.graph,mode,budget);
  }
  if(!coverageModes.includes(mode)||!Number.isSafeInteger(budget)||budget<512)throw Error('覆盖交接参数无效');
  const trace=traceCoverage(data);
  const heading={count:trace.rows.length,keys:['offset','userSeqs','title','graphRefs'],via:'full_lookup: timeline, users, user',
    legend:'graphRefs 为图中直接引用到的原话序号，null 表示未提供比对。只表示地址重合。'};
  const entries=trace.rows.map(({offset,refs,linked})=>[offset,refs.slice(0,12),data.timeline[offset].title.slice(0,100),linked.filter(n=>refs.slice(0,12).includes(n))]);
  const result={...heading,completeIndex:true,entries:[]};
  let spent=JSON.stringify(result).length+2;
  const sizes=entries.map(e=>Math.max(JSON.stringify(e).length,JSON.stringify([...e.slice(0,3),null]).length)+1);
  let stride=1;
  while(stride<entries.length&&sizes.reduce((a,n,i)=>a+(i%stride===0||i===entries.length-1?n:0),spent)>budget)stride*=2;
  for(const [i,e] of entries.entries()){
    if(i%stride!==0&&i!==entries.length-1||spent+sizes[i]>budget){result.completeIndex=false;continue;}
    spent+=sizes[i];
    if(trace.rows[i].refs.length>12||data.timeline[i].title.length>100)result.completeIndex=false;
    if(mode==='index')e[3]=null;
    result.entries.push(e);
  }
  return result;
}

// A range note does not establish that the graph contains its material.
// Keep source positions only; do not infer omitted facts or copy user content.
export function traceChecks(job,graph,operations,checks){
 const {paths}=traceCoverage({timeline:job.timeline,userSeqs:job.userSeqs,skeleton:job.skeleton,graph});
 const excerpts=new Set();
 for(const {object:o} of operations){
  for(const q of o?.fields.userHistory??[]){
   if(!o.evidence.some(e=>e.seq===q.seq))throw Error('原话摘录缺少对象引用');
   excerpts.add(q.seq);
  }
 }
 let offset=0;
 const rows=checks.map(({start,end})=>{
   const segment={start,end,unlinked:[],cited:[],quoted:[]};
   if(paths[offset]?.seq!==start||end<start)throw Error('检查范围起点不连续');
   while(offset<paths.length&&paths[offset].seq<=end){
     const p=paths[offset++];
     if(!p.clues.length)continue;
     if(excerpts.has(p.seq))segment.quoted.push(p.seq);
     else if(p.objects.length||p.relations.length)segment.cited.push(p.seq);
     else segment.unlinked.push(p.seq);
   }
   if(paths[offset-1]?.seq!==end)throw Error('检查范围终点超界');
   return segment;
 });
 if(offset!==paths.length)throw Error('检查范围未覆盖全部发言');
 return rows;
}
