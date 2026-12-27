import { isDeepStrictEqual } from 'node:util';
import { windowCandidates } from './branch-candidates.mjs';
import { digest, redact } from './sources.mjs';

const requireThat=(ok,why)=>{if(!ok)throw Error(why);};
const brief=(s,limit=600)=>typeof s==='string' && !!s.trim() && s.length<=limit;
export const noteLimit=2400;
const key=(kind,seq,part=0)=>kind==='user'?`user:${seq}:${part}`:`${kind}:${seq}`;
const idOf=r=>r.id??[r.from,r.kind,r.to].join('/');
const parent=f=>f.taskId??f.parentId;
const access=(f,id)=>parent(f)===id || f.alsoUnder?.includes(id);
const locate='只定位与本问题有关的少量材料。已有直接地址优先使用，不必搜索。也可查 full_lookup 的 find-user、timeline 或 full_list_evidence。图中用户引用从第 0 片开始，用户也可能粘贴直接记录。命中不代表读过。';
const answer='按地址读正文（full_lookup 的 user 或 full_read_replies / full_read_records）。区分实际依据、要求和缺口，不能用别处的值补齐。用 full_save 交 note（简短判断，最多 2400 字符）、missing（仍缺什么，最多 600 字符，没有可省略）、support（本单已成功精读的地址字符串数组）。用户只看导图来接续工作，不会从工作单找答案。新查明的可复用内容、演进和依据写入图中，note 只需概括。已有清楚入口或证据不足时可不改图。按复核格式只交变更行，事实用 parentId 标阅读入口，refs 为 support 中的序号。复用原对象，纯增加入口用 alsoUnder 和 revisions。无变更可省略各变更数组。无依据时 support 交空并写 missing。';
export const branchPrompts=Object.freeze({
  plan:'从草图与线索找出影响接续、复用、分支边界或关键判断而仍需查证的问题。优先考虑回头寻找的工作、易混淆的版本和实际发生的事。用 full_save 交 orders，每项 branchId 为当前骨架 id，question 说明查什么和为什么，refs 选该分支引用的用户序号。最多三项。简单整理或已有充分依据就交空数组。',
  locate:locate+' 这一步不读正文。立即用 full_save 交 candidates 地址字符串数组，最多 8 项。找不到可交空数组。',
  answer:'只核实本单 candidates，后续分片可沿 nextPart 续读，不再搜索。'+answer,
  direct:locate+' 本轮同时完成核实与修订。'+answer,
});
export const branchBudget={plan:[6,90000],locate:[6,90000],answer:[10,150000],direct:[16,240000]};
export const branchClose='交付窗口。停止查找和读取，立即调用 full_save 交付当前工序。证据不足明确留疑。';
export const branchPin=(mode,review)=>mode?digest(['branch/2',mode,branchPrompts,branchBudget,branchClose,review]):null;

// Keep frequent read receipts small. A stage transition advances both CAS counters atomically.
export function openLedger(db,job){
  db.exec('CREATE TABLE IF NOT EXISTS full_branch_work(request TEXT PRIMARY KEY, generation INTEGER NOT NULL, json TEXT NOT NULL)');
  db.prepare("INSERT OR IGNORE INTO full_branch_work VALUES(?,0,'[]')").run(job.requestId);
  const row=db.prepare('SELECT * FROM full_branch_work WHERE request=?').get(job.requestId);
  const orders=JSON.parse(row.json);
  let generation=row.generation;
  function persist(transition){
    if(transition)db.exec('BEGIN IMMEDIATE');
    try{
      requireThat(db.prepare('UPDATE full_branch_work SET generation=generation+1,json=? WHERE request=? AND generation=?')
        .run(JSON.stringify(orders),job.requestId,generation).changes===1,'分支检查点并发冲突');
      if(transition){transition();db.exec('COMMIT');}
      generation++;
    }catch(e){if(transition)db.exec('ROLLBACK');throw e;}
  }
  return {orders,persist};
}

export function makeOrders(rows,job,sourceId){
  requireThat(Array.isArray(rows)&&rows.length<=3,'orders 须为最多三项的数组');
  return rows.map(({branchId,question,refs},i)=>{
    const t=job.fill.tasks.find(t=>t.id===branchId);
    requireThat(t,`orders[${i}].branchId「${String(branchId).slice(0,40)}」不是骨架 task.id；可选：${job.fill.tasks.map(t=>t.id).slice(0,40).join('、')}`);
    requireThat(brief(question),`orders[${i}].question 须为 1 至 600 字`);
    const own=t.refs.filter(n=>job.userSeqs.includes(n));
    requireThat(Array.isArray(refs)&&refs.length>0&&refs.length<=12&&refs.every(n=>own.includes(n)),
      `问题必须绑定本分支的用户引用：orders[${i}].refs 只能取该分支自己的用户原话，1 至 12 项${Array.isArray(refs)?'；不符合：'+refs.filter(n=>!own.includes(n)).slice(0,8).join(','):''}；${branchId} 可选：${own.slice(0,24).join(',')||'无（不能为它派单）'}`);
    return {id:job.requestId+'-'+(i+1),sourceId,target:job.target,branchId,title:t.title,question,refs,
      pool:{},lookups:[],reads:[],rejections:[],status:'queued'};
  });
}

export function checkAnswer(order,v,graph){
  requireThat(brief(v.note,noteLimit),'note 须为 1 至 2400 字符的判断。压缩说明时请保留图中有依据的变更行。');
  requireThat(Array.isArray(v.support)&&v.support.length<=12,'support 必须是本单已读地址数组，最多 12 项');
  const successes=new Set(order.reads.filter(x=>x.ok).map(x=>x.address));
  const support=new Set(v.support);
  if(support.size!==v.support.length || !v.support.every(x=>successes.has(x))){
    const bad=v.support.filter(x=>!successes.has(x));
    const dup=v.support.length!==support.size;
    requireThat(false,`support 仅接受本单成功读取的精确地址${dup?'，且不能重复':''}；不符合：${bad.slice(0,12).join('、')||'（无，但有重复项）'}；本单成功读取：${[...successes].slice(0,12).join('、')||'（无）'}`);
  }
  requireThat(support.size || brief(v.missing),'没有直接依据请说明 missing');
  requireThat(!v.missing||brief(v.missing),'缺口说明过长');
  const seqs=new Set(v.support.map(x=>order.pool[x].seq));
  const b=order.branchId, local=new Set([b,...graph.facts.filter(f=>access(f,b)).map(f=>f.id)]);
  const patch={note:v.note,tasks:v.tasks??[],facts:v.facts??[],links:v.links??[],remove:v.remove??[],revisions:v.revisions??[]};
  const fresh=patch.tasks.filter(r=>!graph.tasks.some(t=>t.id===r.id)).map(t=>t.id);
  const checked=nums=>Array.isArray(nums)&&nums.length&&nums.every(n=>seqs.has(n));
  for(const r of patch.tasks){
    requireThat((r.id===b||fresh.includes(r.id))&&checked(r.refs),'只能修订本分支或有据拆出的入口，须引用 support');
    local.add(r.id);
  }
  for(const f of patch.facts){
    const old=graph.facts.find(r=>r.id===f.id);
    const placement=old&&!access(old,b)&&isDeepStrictEqual({...old,alsoUnder:[...(old.alsoUnder??[]),b]},f);
    if(!placement){
      requireThat((!old||parent(old)===b) && (parent(f)===b||fresh.includes(parent(f))) &&
        (f.alsoUnder??[]).every(id=>old?.alsoUnder?.includes(id)||id===b||fresh.includes(id)),'不可改写无关分支，复用已有对象只能增加本单阅读入口');
      if(!checked(f.refs)||(f.taskId&&!checked(f.ownerRefs))){
        const used=[...(f.refs??[]),...(f.taskId?(f.ownerRefs??[]):[])];
        const bad=used.filter(n=>!seqs.has(n));
        requireThat(false,`事实 ${f.id} 的引用必须取自本单 support 对应的序号；不在其中的：${bad.slice(0,12).join(',')}；本单可用序号：${[...seqs].slice(0,24).join(',')}`);
      }
    }
    local.add(f.id);
  }
  for(const l of patch.links)requireThat(local.has(l.from)&&local.has(l.to)&&checked(l.refs),'关系越出本分支或缺少精读依据');
  for(const id of patch.remove){
    const l=graph.links.find(l=>idOf(l)===id);
    requireThat(l?local.has(l.from)&&local.has(l.to):id===b||graph.facts.some(f=>f.id===id&&parent(f)===b&&!f.alsoUnder?.length),'不可删除其他分支的内容');
  }
  for(const d of patch.revisions)requireThat(checked(d.refs),'修订须引用本单 support');
  return {patch,seqs};
}

export function branchTools({order:o,job,stage,sources,source,signal,persist,active,candidatePolicy,onCandidate,onRead}){
  const locating=stage!=='answer',users=new Set(job.userSeqs);
  const remember=(kind,seq,via,part=0)=>{
    const address=key(kind,seq,part);
    if(!o.pool[address])o.pool[address]={kind,seq,...(kind==='user'?{part}:{}),via};
    return address;
  };
  const refsFor=r=>[...r.refs,...(r.ownerRefs??[])];
  const branch=job.fill.tasks.find(t=>t.id===o.branchId);
  requireThat(branch&&o.sourceId===source.id&&isDeepStrictEqual(job.target,o.target),'分支或来源已变');
  const local=job.fill.facts.filter(f=>access(f,o.branchId));
  const kindOf=seq=>users.has(seq)?'user':job.directory.find(r=>r.seq===seq)?.type==='assistant'?'reply':'record';
  const addresses=[...new Set([...o.refs,...[branch,...local].flatMap(refsFor)])].slice(0,64).map(n=>remember(kindOf(n),n,'graph'));
  if(candidatePolicy==='source-window'&&stage==='answer'&&!o.suggested){
    o.suggested=windowCandidates(o,job);
    for(const {kind,seq} of o.suggested)remember(kind,seq,'source-window');
    persist();
    onCandidate?.(o.suggested);
  }
  const candidates=o.suggested?[...o.candidates,...o.suggested.map(s=>s.address)]:o.candidates;
  const permitted=address=>o.candidates?.includes(address)||o.suggested?.some(s=>s.address===address);
  const input={branch,question:o.question,refs:o.refs,addresses,end:job.target.cursor,
    candidates,reads:o.reads,previous:o.lookups.flatMap(x=>x.hits).slice(-32),
    objects:local.slice(0,20).map(({id,title,refs})=>({id,title,refs})),lastRejection:o.rejections.at(-1)};
  if(o.suggested)input.suggested=o.suggested.map(({address,anchor})=>({address,afterUser:anchor}));
  let pending=0;
  const guard=()=>{signal?.throwIfAborted();requireThat(active(),'分支派工已结束');};
  const fetch=async(kind,seqs,part=0)=>{
    guard();
    requireThat(stage!=='locate' && Array.isArray(seqs)&&seqs.length>0&&seqs.length<=8&&o.reads.length+pending+seqs.length<=12,'仅作答时精读，本单最多 12 处');
    requireThat(Number.isSafeInteger(part)&&part>=0&&seqs.every(Number.isSafeInteger),'分片地址无效');
    const keys=seqs.map(seq=>key(kind,seq,part));
    requireThat(keys.every(k=>o.pool[k] && (locating||permitted(k))),'请只读本单候选地址及其已返回的续片');
    pending+=keys.length;
    const items=[];
    try{
      for(const address of keys){
        const {seq}=o.pool[address];
        try{
          const opts={target:job.target,signal};
          const r=kind==='user'?(await sources.fullUserPage(source,{seq,part},1,opts)).items[0]:
            kind==='reply'?await sources.replyExcerpt(source,seq,opts):await sources.evidence(source,seq,opts);
          guard();
          requireThat(r?.text?.trim() && (kind!=='user'||r.seq===seq&&r.part===part) && (r.seq===undefined||r.seq===seq),'地址不符或正文为空');
          const text=r.text.slice(0,kind==='user'?5000:2400);
          const item={address,seq,text,truncated:!!r.truncated||text.length<r.text.length};
          if(kind==='user'&&!r.complete){
            item.nextPart=remember(kind,seq,'continuation',part+1);
            if(o.candidates&&!o.candidates.includes(item.nextPart))o.candidates.push(item.nextPart);
          }
          items.push(item);
        }catch(e){guard();o.reads.push({address,ok:false});persist();onRead?.({address,ok:false});throw e;}
      }
      guard();
      for(const {address,text,truncated} of items)o.reads.push({address,ok:true,hash:digest(text),truncated});
      persist();
      for(const {address,truncated} of items)onRead?.({address,ok:true,truncated});
      return items;
    }finally{pending-=keys.length;}
  };
  const search=async(section,fn)=>{
    guard();requireThat(locating&&o.lookups.length+pending<12,'已进入作答或已达定位上限');
    pending++;
    try{
      const result=await fn();guard();
      const hits=result.items.flatMap(r=>section==='timeline'?r.refs.slice(0,4).map(seq=>remember('user',seq,section)):
        [remember(section==='find-user'?'user':section,r.seq,section,r.part)]);
      o.lookups.push({section,hits});persist();return {...result,addresses:hits};
    }finally{pending--;}
  };
  const lookup=async({section,seq,part=0,query,offset=0,limit=8})=>{
    requireThat(Number.isSafeInteger(limit)&&limit>=1&&limit<=32&&Number.isSafeInteger(offset)&&offset>=0,'分页无效');
    if(section==='user')return (await fetch('user',[seq],part))[0];
    if(section==='find-user')return search(section,()=>sources.findUserParts(source,job.userSeqs,{query,offset,part,limit},{target:job.target,signal}));
    if(section==='timeline')return search(section,()=>({items:job.timeline.slice(offset,offset+limit),next:offset+limit<job.timeline.length?offset+limit:null}));
    requireThat(['facts','tasks','links'].includes(section),'只能查询草图、线索或用户原话');
    return {items:job.fill[section].slice(offset,offset+limit)};
  };
  const listEvidence=({kind,from=0,to=job.target.cursor,limit=16})=>search(kind,()=>{
    requireThat(['reply','record'].includes(kind)&&[from,to,limit].every(Number.isSafeInteger)&&from>=0&&from<=to&&to<=job.target.cursor&&limit>=1&&limit<=64,'目录范围无效');
    const rows=job.directory.filter(r=>r.seq>=from&&r.seq<=to&&(r.type==='assistant')===(kind==='reply'));
    return {items:rows.slice(0,limit),next:rows[limit]?.seq??null};
  });
  return {input,lookup,listEvidence,read:fetch};
}

export function recordDraft(o,v,before,after){
  const changes=[];
  for(const section of ['tasks','facts','links']){
    const old=new Map(before[section].map(r=>[idOf(r),r])),next=new Map(after[section].map(r=>[idOf(r),r]));
    for(const id of new Set([...old.keys(),...next.keys()])){
      if(isDeepStrictEqual(old.get(id),next.get(id)))continue;
      const a=old.get(id),b=next.get(id);
      const placement=a&&b&&isDeepStrictEqual({...a,alsoUnder:b.alsoUnder},b);
      changes.push({section,id,action:!a?'新增':!b?'删除':placement?'入口':'修订',hash:b?digest(b):null,title:(b??a).title});
    }
  }
  o.judgment={note:redact(v.note),missing:redact(v.missing??''),support:v.support,
    status:v.support.length?'supported':o.reads.some(r=>r.ok)?'insufficient':'unchecked'};
  o.draft={id:digest(changes),changes};
  o.receipt={state:changes.length?'accepted':'unchanged'};
  o.status='done';
}

export function settleOrders(orders,graph,revision){
  for(const o of orders)if(o.receipt?.state==='accepted'){
    const kept=o.draft.changes.filter(c=>{
      const row=graph[c.section].find(r=>idOf(r)===c.id);
      return c.hash===null?!row:row&&digest(row)===c.hash;
    }).map(c=>c.id);
    o.receipt=kept.length?{state:kept.length===o.draft.changes.length?'committed':'partial',revision,kept}:{state:'superseded'};
  }
}
