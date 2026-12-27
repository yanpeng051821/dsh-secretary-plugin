import { diagnostic } from './batch-trace.mjs';
import { fail } from './store.mjs';

// A narrow contradiction check, not an entailment checker. Do not infer ownership
// from adjacent evidence, the model's evidence notes, or a proposed map position.
const former = /(?:旧|上一|上个|前一)(?:的)?(?:轮|次|台|个?实例|版本|配置|环境|机器|设备)|\b(?:old|previous|former)\b/iu;
const current = /本(?:轮|次|机)|当前|这(?:一轮|轮|次|台)|新(?:实例|版本|环境)|\b(?:current|this (?:run|instance)|new instance)\b/iu;
const split = value => value.split(/[。；;！!\n，,]/u);
const measures = text => [...text.matchAll(/(?<![\d.])(\d+(?:\.\d+)?)\s*([KMGT](?:i?B)?)(?![a-z/])/giu)]
  .map(([,n,u]) => `${n}:${u.toUpperCase().replace(/^([KMGT])B?$/u,'$1')}`);
function* strings(data) {
  if (typeof data === 'string') yield data;
  else if (data && typeof data === 'object') for (const value of Object.values(data)) yield* strings(value);
}
export function checkRelativeMeasurements(operations, issuedText, existingTitles) {
  const thisRound = new Set();
  for (const text of issuedText.values()) for (const clause of split(text))
    if (current.test(clause) && !former.test(clause)) for (const m of measures(clause)) thisRound.add(m);
  if (!thisRound.size) return;
  const titles = new Map(existingTitles);
  for (const [i, op] of operations.entries()) {
    const item = op.type === 'object.create' ? op.object : op.type === 'object.update' ? op.patch : null;
    if (!item) continue;
    const id = item.id ?? op.id, title = item.title ?? titles.get(id) ?? '';
    titles.set(id,title);
    const relevant = new Set();
    for (const ref of item.evidence ?? []) for (const clause of split(issuedText.get(ref.seq) ?? ''))
      if (former.test(clause) && !current.test(clause) && !/未(?:知|确认|知晓|核实)|不(?:是|确定|清楚)|是否|[?？]|\b(?:not|unknown|uncertain)\b/iu.test(clause))
        for (const m of measures(clause)) relevant.add(m);
    for (const text of [title, ...strings(item.fields)]) for (const clause of split(text)) {
      if (!former.test(clause) && !former.test(title)) continue;
      if (measures(clause).some(m => thisRound.has(m) && !relevant.has(m)))
        fail('invalid-output', '当前轮次的数值不能作为历史对象的已知属性', diagnostic('measurement-owner',i + 1));
    }
  }
}

export function checkOwnershipEvidence(operations, issuedText) {
  for (const [i,op] of operations.entries()) {
    const r=op.relation;
    if (op.type!=='relation.put' || r?.kind!=='belongs_to') continue;
    const cites=r.evidence.map(ref=>issuedText.get(ref.seq));
    // A request to keep work separate, alone, is not positive membership evidence.
    if (cites.length && cites.every(s=>typeof s==='string' && /分开|分属|不要混|separate/iu.test(s) &&
        !/归属|属于|挂到|放到|分别(?:在|归|放)|belongs? to/iu.test(s)))
      fail('invalid-output','仅要求分开的证据不能证明这条归属',diagnostic('ownership-basis',i+1));
  }
}

const terminal = /^(?:closed|complete[d]?|finished|ended|done|已?结束|已?完成|已?关闭|已?验收)$/iu;
const closure = /(?:已(?:经)?(?:全部)?(?:结束|完成|关闭|验收)|处理完了|(?:is |has )?(?:finished|completed|closed|done)\b)/iu;
export function checkTaskClosure(operations,issuedText,knownObjects) {
  const objects=new Map(knownObjects);
  for (const [i,op] of operations.entries()) {
    if (!['object.create','object.update'].includes(op.type)) continue;
    const id=op.object?.id ?? op.id, prior=objects.get(id), obj={...prior,...(op.object ?? op.patch)};
    objects.set(id,obj);
    if (obj.type!=='task' || !terminal.test(obj.status??'') || terminal.test(prior?.status??'')) continue;
    const refs=(op.object ?? op.patch).evidence??[];
    const bare=/^(?:好[，,]?\s*)?(?:(?:现在|刚刚|这个|它|这次|都|已经|已|全部|目前|就|算是|正式|\s)*(?:结束|完成|关闭|验收)(?:了|啦)?|(?:it(?:'s| is)|this is|already|now)?\s*(?:done|finished|closed|completed))[。.!！\s]*$/iu;
    const texts=refs.map(r=>issuedText.get(r.seq)??'');
    if (texts.some(text=>bare.test(text)) && !texts.some(text=>closure.test(text) && !bare.test(text) &&
        !/尚未|没有|未完成|未结束|未验收|是否|[?？]|\bnot\b/iu.test(text)))
      fail('invalid-output','结束状态须有能辨认主体的完成依据，不能从“现在已经结束了”猜测是哪项任务',diagnostic('closure-subject',i+1));
  }
}
