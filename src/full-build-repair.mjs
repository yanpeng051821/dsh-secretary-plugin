import { relationProblem } from './verification.mjs';
import { DomainError } from './store.mjs';

const key = l => `${l.from}/${l.kind}/${l.to}`;
export function locateDraftError(error,ops,graph){
  const op=ops[error.details?.operation-1];
  if(!op||error.code!=='invalid-output'||error.details?.issues)return error;
  const r=op.relation,generated=r?.kind==='belongs_to'&&graph.facts.some(f=>f.id===r.from&&f.taskId===r.to);
  const target=r?(generated?r.from:key(r)):op.object?.id??op.id;
  if(!target)return error;
  const hint=generated?'这是 facts 行的 taskId 生成的关系，不在 links 中。核实 ownerRefs；若无业务归属依据，改用 parentId 并撤掉 taskId、ownerRefs 和 ownerBasis。':
    r?'修正 links 的该关系，或撤回未经证实的提议。':'核实并修正对应对象行。';
  const message=`${target}：${error.message}。${hint}`;
  return new DomainError(error.code,message,{...error.details,issues:[{target,rule:error.details.rule,message}]});
}
// Same-cause issues share one instruction so a long draft gets one actionable
// line per cause. Each issue keeps its own target for full_repair.
const causes={
  'refs-empty':'refs 为空：填写已读正文的序号',
  'refs-unissued':'refs 含未发放序号（括号内）：只能引用已读正文，删去或换成真正读过的依据，不能换成无关的合法序号',
  'owner-refs-missing':'填了 taskId（业务归属）却缺 ownerRefs：补上证明归属的已读序号和 ownerBasis；若只是放在该入口下阅读，把 taskId 改名为 parentId',
  'owner-refs-unissued':'ownerRefs 含未发放序号（括号内）：只能引用已读正文；没有归属依据就把 taskId 改名为 parentId 并删去 ownerRefs、ownerBasis',
  'entry-missing':'既无 parentId 也无 taskId：每条事实都要有入口，常规填 parentId（骨架 task.id）；有归属依据才改用 taskId+ownerRefs+ownerBasis',
  'entry-unknown':'入口不是已有骨架 id（括号内为所填值）',
  'placement-owner':'parentId 只表示阅读位置，不能同时带 ownerRefs/ownerBasis：删去这两项；要声明业务归属，把 parentId 改名为 taskId 并保留依据',
  'task-owner':'taskId 表示任务归属，只指向 type 为 task 的已有骨架入口（括号内为所填值和类型），不与 parentId 并用，事实本身不能是 task；仅供阅读时改用 parentId 并撤去归属依据',
  'also-under':'alsoUnder 只列其他已存在的骨架入口，不重复，也不能包含主入口',
};
function bindingError(issues,anchors){
  const lines=[...Map.groupBy(issues,i=>i.cause??i.message)].map(([cause,rows])=>{
    if(!causes[cause])return rows.map(i=>i.message).join('\n');
    const items=rows.map(i=>i.target+(i.field?'.'+i.field:'')+(i.detail?`（${i.detail}）`:'')).slice(0,24);
    return `${causes[cause]}。涉及 ${rows.length} 行：${items.join('、')}${rows.length>items.length?' 等':''}`;
  });
  if(issues.some(i=>i.cause==='entry-unknown'||i.cause==='task-owner'))lines.push('可用骨架入口：'+[...anchors.keys()].slice(0,40).join('、'));
  return new DomainError('invalid-output',lines.join('\n')+'\n可用 full_repair 仅替换错误行或撤回提议。',{rule:'draft-bindings',issues});
}
export function checkDraftBindings({tasks,facts,links},issued,ownershipPolicy) {
  const anchors=new Map(tasks.map(t=>[t.id,{...t,type:t.type??'task'}]));
  const objects=new Map([...anchors,...facts.map(f=>[f.id,f])]), issues=[];
  const evidence=(row,field,target)=>{
    if(!issued)return;
    const seqs=row[field],missing=Array.isArray(seqs)?seqs.filter(n=>!Number.isSafeInteger(n)||!issued.has(n)):null;
    if(!seqs?.length||!missing||missing.length){
      const owner=field==='ownerRefs',empty=!seqs?.length||!missing;
      const cause=owner?(empty?'owner-refs-missing':'owner-refs-unissued'):(empty?'refs-empty':'refs-unissued');
      const detail=missing?.length?missing.slice(0,8).join(','):undefined;
      issues.push({rule:'evidence-unissued',target,cause,field,detail,
        message:`${target}.${field}：引用未发放或为空${detail?'；未发放序号 '+detail:''}。请核对已读依据，不能换成无关的合法序号。`});
    }
  };
  for(const t of tasks)evidence(t,'refs',t.id);
  for(const f of facts) {
    evidence(f,'refs',f.id);
    if(f.taskId!==undefined)evidence(f,'ownerRefs',f.id);
    const target=anchors.get(f.taskId??f.parentId);
    const others=f.alsoUnder;
    if(others!==undefined && (!Array.isArray(others) || new Set(others).size!==others.length ||
      others.some(id=>!anchors.has(id)||id===target?.id)))
      issues.push({rule:'placement',target:f.id,cause:'also-under',field:'alsoUnder',message:`${f.id}.alsoUnder：${causes['also-under']}。`});
    if(f.taskId!==undefined && (target?.type!=='task' || f.parentId!==undefined || f.type==='task'))
      issues.push({rule:'task-owner',target:f.id,cause:'task-owner',field:'taskId',detail:`→ ${f.taskId} (${target?.type??'不存在'})`,
        message:`${f.id}.taskId → ${f.taskId} (${target?.type??'不存在'})：任务归属只指向 task，不与 parentId 共用。仅供阅读时用 parentId 并撤去归属依据。`});
    else if(f.taskId===undefined && (!target || f.ownerRefs!==undefined || f.ownerBasis!==undefined)){
      const cause=f.parentId===undefined?'entry-missing':!target?'entry-unknown':'placement-owner';
      issues.push({rule:'placement',target:f.id,cause,field:'parentId',detail:cause==='entry-unknown'?String(f.parentId):undefined,
        message:`${f.id}.parentId：需要有效阅读入口且不得携带 ownerRefs/ownerBasis。`});
    }
    if(ownershipPolicy==='explicit'){
      if(f.ownership!==undefined&&!['pending','confirmed'].includes(f.ownership))
        issues.push({rule:'ownership-state',target:f.id,message:`${f.id}.ownership：只接受 pending 或 confirmed。`});
      if((f.taskId!==undefined && (f.ownership!=='confirmed'||typeof f.ownerBasis!=='string'||!f.ownerBasis.trim())) ||
        (f.ownership==='confirmed'&&f.taskId===undefined))
        issues.push({rule:'ownership-state',target:f.id,message:`${f.id}：确认归属须同时提交 ownership:confirmed、taskId、ownerRefs 和 ownerBasis；待核须用 parentId。`});
    }
  }
  for(const l of links) {
    evidence(l,'refs',key(l));
    const from=objects.get(l.from),to=objects.get(l.to),problem=relationProblem(l.kind,from,to);
    if(problem)issues.push({rule:'relation-semantics',target:key(l),message:`${key(l)} (${from?.type??'不存在'} → ${to?.type??'不存在'}, ${to?.certainty??'inference'})：${problem}`});
    if(ownershipPolicy==='explicit'&&l.kind==='belongs_to'&&(l.ownership!=='confirmed'||from?.ownership==='pending'))
      issues.push({rule:'ownership-state',target:key(l),message:`${key(l)}：须明确确认归属且来源对象不得标记归属待核；只用于阅读时保留 parentId 或 alsoUnder，不提交归属边。`});
  }
  if(issues.length)throw bindingError(issues,anchors);
}

// Edits an unaccepted submission, not the accepted graph. reviseGraph and all
// evidence, revision and domain validators still run on the resulting submission.
export function repairProposal(proposal,delta) {
  if(!proposal)throw Error('没有可修正的已拒草稿');
  const v=structuredClone(proposal);
  const fields=['tasks','facts','links','revisions','discardLinks','discardFacts','discardTasks','note'];
  if(!delta || !Object.keys(delta).length || Object.keys(delta).some(k=>!fields.includes(k)))throw Error('局部修正字段无效');
  for(const [field,identity,discard] of [['tasks',r=>r.id,'discardTasks'],['facts',r=>r.id,'discardFacts'],
    ['links',key,'discardLinks'],['revisions',r=>r.target,null]]) {
    if(delta[field]===undefined && (!discard || delta[discard]===undefined))continue;
    const rows=new Map((v[field]??[]).map(r=>[identity(r),r]));
    for(const r of discard?delta[discard]??[]:[])if(!rows.delete(field==='links'?key(r):r))throw Error(`草稿没有指定的 ${field} 行`);
    for(const row of delta[field]??[])rows.set(identity(row),row);
    v[field]=[...rows.values()];
  }
  if(delta.note!==undefined)v.note=delta.note;
  return v;
}
