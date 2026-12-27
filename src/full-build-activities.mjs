// These are lookup hints, never assertions, issued evidence, or Kit operations.
export const activityReview=m=>m==='flat'||m==='activity'||m==='activity-packed';
export const activityInstruction='从接手者视角复核每个活动内部的阶段和子问题。对照线索与图，优先回查大目标下被一句概括抹掉的具体困难、思考、方案和回访。不要重复主任务清单。找出几个互相独立的缺口，先用 full_lookup 的 user 按 seq、part 核对原话再补。区分同时推进的工作、后续修正、要求和已发生的事实。若有 groups，它按候选入口列出线索 offset，null 为待分辨；仅供导航，不能按相邻位置推断归属。用 facts 的 parentId 指向已有入口，可用 phase 给同一入口下相关子对象取共同的阶段或主题名；平行疑问保持可分辨，重复可合并。仅当多处都需阅读同一对象才用 alsoUnder。可不改。调用 full_save 交变化，必须含 note 和 tasks、facts、links、remove 四个数组（无变化填 []）。只有新任务、改旧行或删除需要 revisions，新增事实不写 revisions。';

// Token overlap only breaks ties when no direct citation is available. Uncertain
// matches stay unattached. No domain lexicon, question ids or source offsets.
function terms(title){
  const out=new Set();
  for(const token of title.toLowerCase().match(/[a-z][a-z0-9_.-]+|\p{Script=Han}+/gu)??[]){
    if(/^[a-z]/.test(token))out.add(token);
    else for(let i=1;i<token.length;i++)out.add(token.slice(i-1,i+1));
  }
  return out;
}
export function activityGroups(entries,{tasks,facts}){
  const refs=new Map(),vectors=new Map(tasks.map(t=>[t.id,terms(t.title)]));
  function add(row,id){
    if(!vectors.has(id))return;
    for(const seq of row.refs){
      if(!refs.has(seq))refs.set(seq,new Set());
      refs.get(seq).add(id);
    }
    for(const term of terms(row.title))vectors.get(id).add(term);
  }
  for(const t of tasks)add(t,t.id);
  for(const f of facts)add(f,f.taskId??f.parentId);
  const posting=new Map();
  for(const [id,tokens] of vectors)for(const token of tokens){
    if(!posting.has(token))posting.set(token,[]);
    posting.get(token).push(id);
  }
  const guesses=entries.map(([,seqs,title])=>{
    const direct=new Set(seqs.flatMap(s=>[...refs.get(s)??[]]));
    if(direct.size)return direct.size===1?[...direct][0]:false;
    const scores=new Map();
    for(const term of terms(title)){
      const ids=posting.get(term)??[];
      for(const id of ids)scores.set(id,(scores.get(id)??0)+1/ids.length);
    }
    const [first,second]=[...scores].sort((a,b)=>b[1]-a[1]);
    if(!first||first[1]<1.5)return null;
    return first[1]-(second?.[1]??0)>=1?first[0]:false;
  });
  // Bridge short gaps only when both sides agree. Never cross a skipped page.
  const groups=new Map();
  for(let i=0;i<entries.length;i++){
    let id=guesses[i];
    if(id===null){
      let left=i,right=i;
      while(i-left<5&&guesses[left]===null)left--;
      while(right-i<5&&guesses[right]===null)right++;
      if(guesses[left]&&guesses[left]===guesses[right]&&right-left<=6&&
        entries[right][0]-entries[left][0]===right-left)id=guesses[left];
    }
    const key=id||null;
    if(!groups.has(key))groups.set(key,[]);
    groups.get(key).push(entries[i][0]);
  }
  return [...groups];
}

export function organize(index,graph,mode,budget){
  const view={...index,keys:index.keys.slice(0,3),entries:index.entries.map(row=>row.slice(0,3)),
    legend:'offset 为线索位置，userSeqs 才是原话序号。',groups:null};
  const groups=activityGroups(view.entries,graph);
  // Exactly the same clue sample in both arms. Never silently drop a clue
  // to accommodate a navigation hint.
  if(mode==='activity'&&JSON.stringify({...view,groups}).length<=budget)view.groups=groups;
  return view;
}

// Independent experiment. Measure the serialized candidate view before reducing
// coverage. Keep offsets and all source addresses intact, shorten only titles.
// If even short titles do not fit, preserve the bounded chronological fallback.
export function packActivities(data,budget,fallback){
  const {timeline,graph}=data;
  if(timeline.length>Math.floor(budget/10))return fallback();
  const entries=timeline.map(({refs,title},offset)=>[offset,[...new Set(refs)],title]);
  const groups=activityGroups(entries,graph);
  const build=width=>{
    let shortened=0;
    const rows=entries.map(([offset,refs,title])=>{
      const chars=Array.from(title);
      if(chars.length<=width)return [offset,refs,title];
      shortened++;
      return [offset,refs,chars.slice(0,width-1).join('')+'…'];
    });
    return {count:timeline.length,keys:['offset','userSeqs','title'],entries:rows,groups,via:'full_lookup: timeline, users, user',
      legend:'offset 仅为线索位置，userSeqs 才是原话序号。省略标题可按 offset 回查。',shortened,completeIndex:shortened===0};
  };
  let lo=20,hi=120,chosen;
  while(lo<=hi){
    const mid=Math.floor((lo+hi)/2),view=build(mid);
    if(JSON.stringify(view).length<=budget){
      chosen=view;if(view.completeIndex)break;
      lo=mid+1;
    }else hi=mid-1;
  }
  return chosen??fallback();
}
