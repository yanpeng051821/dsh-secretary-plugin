import {expandReview} from './full-build-attachments.mjs';
// Post-dispatch only. A model role is a proposal. No user sentence or task
// anchor can supply execution evidence; observed tool history stays separate.
import {isDeepStrictEqual} from 'node:util';
import {digest} from './sources.mjs';

const labels={
 rollback:'要求回退', requested:'用户要求', changed:'要求变更', repeated:'重申要求',
 reported:'用户自述进展', negative:'用户报告未完成或失败',
 asked:'用户疑问', unknown:'类型待核'
};
export function assessmentLabel(a){
 const previous=a.previous;
 return (a.condition?'仅当「'+a.condition+'」 · ':'')+labels[a.basis]+(a.restoredFrom?'（恢复 #'+a.restoredFrom.seq+'）':'')+(a.reason?'（'+reasonText[a.reason]+'）':'')+(previous?'（前次 #'+previous.seq+' '+previous.value+' → '+a.value+'）':'');
}

// Match entire simple clauses only. Preserve scope (including file/section
// prefixes) and case. Free prose and bare values cannot replace a setting.
function comparable(s){
 const assignment=/^(?:请|需要|要求|希望)?(?:把|将)?([\p{L}_][\p{L}\p{N}_.:/-]{0,48}?)\s*(设为|设置为|改为|改成|调整为|调到|定为|设置成|取值为|=)\s*([+-]?\d+(?:\.\d+)?(?:%|ms|s|分钟|小时|秒|次|天|个|人|页)?|true|false|on|off)$/u.exec(s);
 if(assignment){
  const [,key,op,value]=assignment;
  if(/^(?:当前|原来|之前|过去|曾经|以前|实际|目前|现在是|默认|日志|据说|当时|昨天|上次|已有|建议|如果|假如|不要|别|不能|尚未|还没|已经|已|未|没)/u.test(key)||/(?:已经|曾经|不要|尚未|可能|建议|不必|已|未|别|没|可以|不应|计划|打算|还是)$/u.test(key))return null;
  // An unqualified equality can just be a pasted observation.
  if(op==='='&&!/^(?:请|要求|需要|希望)/u.test(s))return null;
  return {slot:['setting',key],value};
 }
 const order=/^([\p{L}\p{N}_.-]{0,26}?)(?:里|中|内)?(?:请)?(?:把|将)([\p{L}\p{N}_.-]{1,18}?)(?:安排|放|排|移)到([\p{L}\p{N}_.-]{1,18}?)(前|后)(?:面|边)?$/u.exec(s);
 if(!order)return null;
 const [,scope,x,y,where]=order;
 if(x===y||/不要|不应|尚未|已经|如果|之前|原来|上次|目前|过去|以前|建议|假如|[没未别已不]/u.test(scope))return null;
 const pair=[x,y].sort();
 return {slot:['order',scope,...pair],value:(where==='前'?x:y)+' → '+(where==='前'?y:x)};
}

function interpret(text,proposal){
 const s=text.trim().replace(/[。！!]+$/u,'');
 if(!s||s.endsWith('…'))return {role:'unresolved',basis:'unknown'};
 const asks=/[?？]|(?:吗|么|呢)$|为什么|怎么办|如何|能否|是否|怎么|有没有|可不可以|能不能|是不是|要不要|想知道/u.test(s);
 const instruction=/^(?:请|务必|需要|必须|帮我|要求|希望|不要|禁止|别|不许|不能|无需|不必)/u.test(s);
 const uncertain=/^(?:假如|如果|假使|要是|假设|考虑|建议|也许|可能|例如|比如|示例|据说|原来|之前|上次|曾经|过去|当时|日志|当前|实际|目前|默认)|(?:计划|准备|打算|预计|也许|可能|暂不|先不)(?:把|将|改|调|设|要|会)/u.test(s);
 const negative=/没(?:有)?(?:成功|完成|执行|改|做|写|发|换|确认|提交)|尚未|未完成|未执行|未生效|还没|失败|没有生效/u.test(s);
 const report=/已经|已将|已把|已改|已设|已调|已确认|已完成|已提交|做过了|换过.{0,4}了|完成了|写完了|更名了|提交了|(?:改成|改为|设为|调整为|放到|移到)(?:了|.{1,18}了$)/u.test(s);
 const desired=/^(?:我(?:们)?)?(?:希望|需要|想要|想)(?:看到|看|展示|显示|得到|保留|输出|统计|导出|实现|获取|生成|呈现|的结果|的目标)的?是/u.test(s);
 if(asks&&(!instruction||/[?？吗呢]$/u.test(s)))return {role:'question',basis:'asked'};
 if(uncertain)return {role:'unresolved',basis:'unknown'};
 if(/不要|禁止|不许|不能|无需|不必|不得|别把|别将|别改/u.test(s))return {role:'constraint',basis:'requested'};
 if(instruction&&/(?:检查|核实|确认|验证|判断)/u.test(s))return {role:'constraint',basis:'requested'};
 if(negative&&!instruction)return {role:'progress',basis:'negative'};
 if(report&&!instruction)return {role:'progress',basis:'reported'};
 const match=comparable(s);
 if(match)return {role:'constraint',basis:'requested',...match};
 if(desired||instruction||/(?:把|将).{1,40}(?:放到|移到|放在|排在|改为|调整为)|改为|设为|改成|调整为|应当|必须|不要|别再|不得/u.test(s)){
  return {role:'constraint',basis:'requested'};
 }
 if(proposal==='revision')return {role:'unresolved',basis:'unknown'};
 if(proposal==='progress')return {role:'progress',basis:'reported'};
 if(proposal==='constraint')return {role:'constraint',basis:'requested'};
 if(proposal==='question')return {role:'question',basis:'asked'};
 return {role:'unresolved',basis:'unknown'};
}


// Conditional requirements are independent of the unconditional series.
// Preserve the literal condition. Never evaluate a predicate or silently
// promote one side of a composite instruction to the default.
function splitScope(s){
 const m=/^(?:如果|若)([^，,；;。]{1,32})[，,]\s*(?:则|就|才)?(.+)$/u.exec(s)
  ??/^(?:(?:只有|仅|只)?在|当)([^，,；;。]{1,32}?)(?:(?<!超|计|定|延|小|耗|限|工|随|及)时|下)?[，,]\s*(?:则|就|才)?(.+)$/u.exec(s)
  ??/^([^，,；;。]{1,24}?)时[，,]\s*(.+)$/u.exec(s);
 if(m){
  if(!m[1].trim())return null;
  if(/(?:设为|改为|调整为|回退|改回|恢复|假设|考虑)/u.test(m[1]))return null;
  const term=m[1].trim();
  const preserve=s.startsWith(term+'时')&&/[超计定延小耗限工随及]$/u.test(term);
  return {condition:preserve?term+'时':term,body:m[2].trim()};
 }
 const suffix=/^(.+?)[，,]?\s*(?:仅|只|只有)在([^，,；;。]{1,32}?)(?:(?<!超|计|定|延|小|耗|限|工|随|及)时|下)?(?:使用|生效|适用|启用)$/u.exec(s);
 if(suffix)return {condition:suffix[2].trim(),body:suffix[1].trim()};
 if(/^(?:只有在|仅在|只在|否则|如果|假如|若|除非|当.+时|在.+(?:下|时))/u.test(s))return null;
 return {body:s};
}
const pending=reason=>({role:'unresolved',basis:'unknown',reason});
const pronoun=/^(?:它|这项|那项|该项|这个|那个|此项|上述|上面那项|刚才的|刚才那个|上一个)(?:设置|配置|值|参数|上限|要求)?$/u;
const cleanName=s=>s.replace(/^(?:请|还是|再|先)?(?:把|将|让)?/u,'').trim();
function request(text,proposal){
 const s=text.trim().replace(/[。！!]+$/u,'');
 const parsed=splitScope(s);
 if(!parsed)return /[?？吗呢]$/u.test(s)?{role:'question',basis:'asked'}:pending('condition-unclear');
 const {body,condition}=parsed;
 // Neither a proposed action nor an instruction to preserve a setting
 // supplies evidence that a change took place. Scope remains unspecified
 // when a speaker refers to a group rather than identifying a parameter.
 const plain=interpret(body);
 const base=condition?{condition}:{};
 if(['asked','negative','reported'].includes(plain.basis))return {...plain,...base};
 const past=/已经|刚刚|刚才|完成了|做过|试过|成功|失败|已(?:把|将|按|调|设|改|恢|回|启|执行)|用了/u.test(body);
 const ending=/[?？吗呢]$/u.test(body);
 if(!past&&!ending&&!/^(?:如果|也许|假如|比如|考虑|建议|是不是|能否|是否)/u.test(body)){
  const retain=/(?:沿用|沿袭|照旧|保持不变|照搬|不做调整|维持原状)|(?:即可|就好|就行|为准|不变)(?:了|吧)?$|^(?:跟|同|与|和).{1,35}(?:一致|相同|一样)$/u.test(body);
  const propose=/(?:先|依次|分别|逐[个一]|一个个|按顺序).{0,22}(?:试|尝试|处理|执行|检查|验证|测试)|^(?:试试|试一下|试试看)/u.test(body);
  if(!plain.slot&&(retain||propose)&&!/(?:上一|上个|之前|最初|第一|第\d+)(?:个)?版/u.test(body))return {role:'constraint',basis:'requested',...(condition?{condition}:{})};
  if(/^(?:我|我们)?(?:感觉|觉得|猜测|怀疑)|(?:好像|似乎)/u.test(body)&&!/[?？]|怎么|是否|为什么|什么|啥/u.test(body))return pending('speculation');
 }
 if((past||/^(?:我|我们)?(?:已|刚)/u.test(body))&&/(?:恢复|回退|改回|撤销|退回|还原|调回)/u.test(body)&&!ending)return {role:'progress',basis:'reported',...base};
 if(/(?:不要|禁止|别|不许|不能|无需|不必|不改|不得|暂不|先不|不再|不用|取消|尚未|没|计划把|打算|以前是|建议|假设|考虑|例如|可能|曾经|已经|已将|已把)/u.test(body)){
  return plain.slot?pending('non-affirmative'):{...interpret(body,proposal),...base};
 }
 if(/(?:否则|除非|前提是|若是|如果|或者|要么|分别|[；;]|仅当)/u.test(body)&&/(?:改|设|恢复|退|版本)/u.test(body))return pending('compound');
 const apply=(name,extras)=>({
  ...base,...extras,role:'constraint',basis:'requested',
  ...(!name||pronoun.test(name)?{indirect:true}:{slot:['setting',name]})
 });
 const back=/^([\p{L}\p{N}_.:/-]{0,48}?)(?:还是用|用回|还原到?|恢复(?:到|成)?|回退到?|退回到?|切回|改回|换回|回到|沿用|撤回到)(上次的?|上一|上个|原先的?|最初的?|第一|初始的?|之前(?:的|那一)?|原来(?:的|那一)?|第[1-9]\d{0,2})(?:个)?(?:版本|版|设置|配置|值|要求)(?:吧)?$/u.exec(body);
 if(back){
  if(/^(?:已|曾|刚|假设|建议|如果|上次|之前|原来)/u.test(back[1]))return pending('non-affirmative');
  const target=back[2];
  return apply(cleanName(back[1]),{back:/^(?:第一|最初|初始)/u.test(target)?'first':
    /^第/u.test(target)?Number(target.slice(1)):/^上/u.test(target)?'last':'earlier'});
 }
 const literal=/^([\p{L}\p{N}_.:/-]{0,48}?)(?:改回|恢复到|回退到|退回到|还原到|调回)\s*([+-]?\d+(?:\.\d+)?(?:%|ms|s|分钟|小时|秒|次|天|个|人|页)?|true|false|on|off)$/u.exec(body);
 if(literal)return apply(cleanName(literal[1]),{back:'value',value:literal[2]});
 if(/回退|改回|退回|上一版|之前那一版|恢复到|用回|换回|撤销|还原/u.test(body))return pending('target-unclear');
 const from=/^([\p{L}\p{N}_.:/-]{0,48}?)从(\d+(?:\.\d+)?[a-z%]*)\s*(?:改为|改成|改到|调整为|调到|换成)\s*(\d+(?:\.\d+)?[a-z%]*)$/iu.exec(body);
 if(from)return apply(cleanName(from[1]),{expected:from[2],value:from[3]});
 if(/从.+(?:改为|改成|调到|调整为)/u.test(body))return pending('transition-unclear');
 const implicit=/^(?:再|然后|接着|请)?(?:改成|改为|设为|调到|调整为|改到)\s*([+-]?\d+(?:\.\d+)?(?:%|ms|s|分钟|小时|秒|次|天|个|人|页)?|true|false|on|off)$/u.exec(body);
 if(implicit)return apply('',{value:implicit[1]});
 if(plain.slot?.[0]==='setting'){
  if(/^(?:工作日|周末|白天|夜间|晚上|只在|仅在)/u.test(body)&&!condition)return pending('condition-unclear');
  const name=plain.slot[1];
  if(/(?:全部|都|也|统一|一起|同时|分别|同样|均)$/u.test(name))return {...base,role:'constraint',basis:'requested'};
  if(/^(?:请|如果|只在|仅在|当|建议|不要|原来|据说|可能|暂时不)|^(?:它|这个|那个|该|这项|那项).+的|(?:再|继续|暂不|尚未|可能|已|没|不是|从\d+)$/u.test(name))return pending('name-unclear');
  return apply(name,{value:plain.value});
 }
 return {...(plain.role==='unresolved'?interpret(body,proposal):plain),...base};
}

// Fold in source order for both projection and historical reads. An
// ambiguous request does not mutate the chain. A rollback is a new request,
// never proof of a deployment or the deletion of a historical version.
function advance(series,sourceId,task,seq,parsed){
 const {indirect,back,expected,...a}=parsed;
 if(!indirect&&!a.slot)return a;
 const scoped=()=>[...series.values()].filter(t=>t.task===task&&t.condition===a.condition);
 if(indirect){
  const choices=scoped().filter(t=>back||t.slot[0]==='setting');
  if(!a.condition&&[...series.values()].some(t=>t.task===task&&t.condition))return pending('condition-unclear');
  if(choices.length!==1)return pending(choices.length?'multiple-objects':'no-object');
  a.slot=choices[0].slot;
 }
 const track=digest([sourceId,task,a.slot,a.condition??null]);
 const t=series.get(track)??{task,slot:a.slot,condition:a.condition,versions:[]};
 const prev=t.latest;
 if(prev&&prev.seq>=seq)throw Error('同一对象的状态来源重复或乱序');
 if(expected!==undefined&&expected!==prev?.value)return pending('previous-mismatch');
 if(back){
  const older=t.versions.slice(0,-1);
  let target;
  if(back==='last')target=older.at(-1);
  else if(back==='first')target=older[0];
  else if(back==='value')target=older.findLast(v=>v.value===a.value);
  else if(back==='earlier'){
   if(new Set(older.map(v=>v.value)).size>1)return pending('multiple-versions');
   target=older.at(-1);
  }else target=older[back-1];
  if(!target)return pending('no-matching-version');
  a.value=target.value;
  a.restoredFrom=target;
 }
 a.track=track;
 if(prev){
  a.previous=prev;
  a.basis=prev.value===a.value?'repeated':back?'rollback':'changed';
 }
 if(indirect)a.inherited=true;
 t.latest={seq,value:a.value};
 if(a.basis!=='repeated')t.versions.push(t.latest);
 a.version=t.versions.length;
 series.set(track,t);
 return a;
}

const reasonText={
 speculation:'尚属猜测','condition-unclear':'条件不清','non-affirmative':'缺少肯定指令',compound:'多条条件待拆分',
 'target-unclear':'回退目标不明','transition-unclear':'变化范围不明','name-unclear':'对象不明',
 'multiple-objects':'有多个可能对象','no-object':'没有可用的前文','previous-mismatch':'旧值与前文不符',
 'multiple-versions':'有多个历史版本','no-matching-version':'没有匹配的历史版本'
};
// Read only earlier, issued, same-source user quotations on this task.
// Never mine generated summaries, unrelated cited facts or unissued records.
export function groundOwners(job,input,review,view,quoteAt,sourceId){
 const issued=new Set(job.issued),users=new Set(job.userSeqs);
 const candidates=new Map(input.candidates.map(c=>[c.seq,c]));
 const accepted=review.decisions.filter(d=>d.state==='keep');
 const tracks=new Map(),answers=new Map();
 if(!accepted.length)return review.decisions;
 if(new Set(review.decisions.map(d=>d.seq)).size!==review.decisions.length)throw Error('用户原话重复');
 const rows=[];
 for(const d of accepted){
  const c=candidates.get(d.seq);
  if(!c||!issued.has(d.seq)||!users.has(d.seq))throw Error('用户原话不匹配');
  rows.push({seq:d.seq,task:d.task,text:c.text,d});
 }
 const relevant=new Set(rows.map(r=>r.task));
 const parents=new Map(job.finalGraph.facts.map(f=>[f.id,f.alsoUnder?.length?null:f.taskId??f.parentId]));
 const limit=Math.max(-1,...rows.map(r=>r.seq));
 for(const {object:o} of relevant.size?job.operations:[]){
  if(!o)continue;
  const task=parents.has(o.id)?parents.get(o.id):o.id;
  if(!relevant.has(task)||!['task','constraint','requirement'].includes(o.type))continue;
  const refs=new Set((o.evidence??[]).filter(e=>e.sourceId===sourceId).map(e=>e.seq));
  for(const q of [...o.fields.citedTurns?.items??[],...o.fields.userHistory??[],...o.fields.conditionTurns??[]]){
   if(q.seq>=limit||!refs.has(q.seq)||!issued.has(q.seq)||!users.has(q.seq)||typeof q.text!=='string'||q.text.length>190)continue;
   const prior=request(q.text);
   if(!prior.slot&&!prior.indirect)continue;
   if(quoteAt(view,q.seq)?.text!==q.text)throw Error('历史要求原文已变');
   rows.push({seq:q.seq,task,text:q.text});
  }
 }
 const seen=new Set();
 for(const {seq,task,text,d} of rows.sort((a,b)=>a.seq-b.seq)){
  const key=JSON.stringify([task,seq]);
  if(seen.has(key))continue;
  seen.add(key);
  const a=advance(tracks,sourceId,task,seq,request(text,d?.role));
  if(d){
   const {role,...assessment}=a;
   answers.set(seq,{...d,role,assessment:{...assessment,policy:'owners/5',modelRole:d.role}});
  }
 }
 return review.decisions.map(d=>answers.get(d.seq)??d);
}

// A snapshot of user claims, not a reconstruction of execution. Do not
// return full summaries or later task anchors when reading past a cursor.
export function ownerStateAt(graph,sourceId,cursor){
 graph=expandReview(graph);
 if(!Number.isSafeInteger(cursor)||cursor<0||!sourceId)throw Error('缺少来源或有效时点');
 const claims=[],latest=new Map(),history=[],series=new Map();
 const multipleEntries=new Set(Object.values(graph.placements).filter(p=>p.sourceId===sourceId&&p.objectId&&
  p.id!=='node-'+p.objectId).map(p=>p.objectId));
 for(const p of Object.values(graph.placements)){
  if(p.sourceId!==sourceId||p.id!=='node-'+p.objectId)continue;
  const o=graph.objects[p.objectId];
  if(!o)continue;
  const parent=graph.placements[p.parentId];
  const refs=new Set(o.evidence.filter(e=>e.sourceId===sourceId&&e.seq<=cursor).map(e=>e.seq));
  // Older task/requirement quotations must also be visible before the
  // first supplement. Do not look ahead into a later correction to infer them.
  if(['task','constraint','requirement'].includes(o.type)&&!multipleEntries.has(o.id)){
   const task=o.type==='task'?o.id:parent?.objectId;
   for(const q of [...o.fields.citedTurns?.items??[],...o.fields.userHistory??[]]){
    if(!task||!refs.has(q.seq)||typeof q.text!=='string'||q.text.length>190)continue;
    const a=request(q.text);
    if(a.slot||a.indirect)history.push({task,seq:q.seq,text:q.text});
   }
  }
  for(const q of o.fields.conditionTurns??[]){
   if(q.seq>cursor||!q.assessment)continue;
   const a=q.assessment;
   if(!refs.has(q.seq)||parent?.sourceId!==sourceId||!parent.objectId)throw Error('原话来源或任务不匹配');
   if(a.previous&&(!refs.has(a.previous.seq)||a.previous.seq>=q.seq))throw Error('历史引用无效');
   if(a.restoredFrom&&(!refs.has(a.restoredFrom.seq)||a.restoredFrom.seq>=q.seq))throw Error('缺少回退目标的独立证据');
   history.push({task:parent.objectId,seq:q.seq,text:q.text,role:o.fields.reviewRole,a});
  }
 }
 const seen=new Set();
 for(const {task,seq,text,role,a} of history.sort((x,y)=>x.seq-y.seq||Number(!!y.a)-Number(!!x.a))){
  const key=JSON.stringify([task,seq]);
  if(seen.has(key))continue;
  seen.add(key);
  // Historical graphs remain readable using the types recorded at the time.
  // Never reinterpret their model decisions under the new policy.
  if(a&&!a.policy){
   const prior=latest.get(a.track);
   if(a.track&&a.track!==digest([sourceId,task,a.slot])&&a.track!==digest([sourceId,task,a.slot,a.condition??null]))throw Error('要求适用范围不匹配');
   if(a.previous&&prior&&(prior.seq!==a.previous.seq||prior.value!==a.previous.value))throw Error('历史要求不匹配');
   const saved={seq,task,text,role,...structuredClone(a)};
   claims.push(saved);
   if(a.track)latest.set(a.track,saved);
   continue;
  }
  const result=advance(series,sourceId,task,seq,request(text,a?.modelRole));
  const {role:effective,...assessment}=result;
  if(a&&(role!==effective||!isDeepStrictEqual(a,{...assessment,policy:'owners/5',modelRole:a.modelRole})))throw Error('状态历史与引文不一致');
  if(!a&&!result.slot)continue;
  const c={seq,task,text,role:effective,...assessment,...(a?{policy:'owners/5',modelRole:a.modelRole}:{})};
  claims.push(c);
  if(c.track)latest.set(c.track,c);
 }
 return {claims,requirements:[...latest.values()]};
}
