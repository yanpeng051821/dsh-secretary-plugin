// The host verifies a proposed reading location. It does not claim semantic
// equivalence from a matching string or convert a request into an execution.
export const omitKinds=['重复催促','无新增','缺上下文','归属不明','噪声','已有原文'];
export const routeRules=`sequence.focus 是图未直接引用的 [序号,用户片段]。逐项决定放在哪个任务下。保留可接续的条件、疑问、转折和更正，即使任务已存在、当时没执行或后来又改变。用 episodes 按主题合并相关原话。若一条候选自身就能说清新信息，允许单独引用它，不拼接无关内容。标题只概括主题，判断依据是用户原话，不能补写结果。也可保留未抽中的其他变化。
每个未进入 episodes 的候选在本段 checks.omit 填 {seq,reason}，reason 只能取 ${omitKinds.join('、')}。选择已有原文还需给出 objectId 和 excerpt，后者为当前图该对象摘要中对应的连续原文（6至100字）。其余情况无需解释。不得用无新增代替已有原文。没有新信息时允许全部省略。`;
export function verifyRoutes(sequence,checks,graph,operations){
 const existing=new Map([...graph.tasks,...graph.facts].map(o=>[o.id,o.summary]));
 const current=new Map(operations.filter(op=>op.object).map(op=>[op.object.id,op.object.fields.summary]));
 const errors=[];
 for(const check of checks)for(const item of check.omit??[]){
  const {seq,reason,objectId,excerpt}=item;
  if(!omitKinds.includes(reason))errors.push('#'+seq+' 省略类别无效');
  else if(reason==='已有原文'){
   if(typeof excerpt!=='string'||excerpt.trim().length<6||excerpt.length>100||
      !existing.get(objectId)?.includes(excerpt)||!current.get(objectId)?.includes(excerpt))
    errors.push('#'+seq+' 需引用原图且提交后仍可见的对象摘要原文');
  }else if(objectId!=null||excerpt!=null)errors.push('#'+seq+' 只有已有原文才提供对象与短引');
 }
 const selected=new Set(sequence.focus.map(([n])=>n));
 const seen=new Set();
 for(const {object:o} of operations)for(const q of o?.fields.userHistory??[]){
   if(!selected.has(q.seq))continue;
   if(seen.has(q.seq))errors.push('#'+q.seq+' 已用于其他组，请只保留一次');
   seen.add(q.seq);
 }
 if(errors.length)throw Error(errors.slice(0,6).join('。')+'。撤回不实覆盖，保留其余内容，重新核对归属与省略类别。');
}
