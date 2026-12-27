import { fail } from './store.mjs';
import { diagnostic } from './batch-trace.mjs';

const validItem = item => typeof item === 'string' && item.trim() && item.length <= 500;
const previousItems = value => value?.status === 'pending' && Array.isArray(value.items) ? value.items.filter(validItem) : [];

export function relationProblem(kind,from,to) {
  if(kind==='uses_config' && (from?.type!=='run' || to?.type!=='configuration' || ['requirement','unresolved'].includes(to.certainty)))
    return '需要 run → 实际使用的 configuration；只有要求或待核实就不要声明实际采用。';
  if(kind==='observes' && (from?.type!=='observation' || to?.type!=='run'))
    return '需要 observation → 对应的 run。';
  if(kind==='belongs_to' && to?.type!=='task')return '业务归属需要指向有依据的 task。';
}

export function checkModelRelations(operations, base) {
  const objects=new Map(Object.values(base.objects).map(o=>[o.id,o]));
  for (const op of operations) {
    if (op.type==='object.create') objects.set(op.object.id,op.object);
    if (op.type==='object.update') objects.set(op.id,{...objects.get(op.id),...op.patch});
  }
  for (const [i,op] of operations.entries()) {
    if (op.type!=='relation.put') continue;
    const r=op.relation, from=objects.get(r.from), to=objects.get(r.to);
    if (relationProblem(r.kind,from,to))
      fail('invalid-output','关系方向、对象类型或配置确定度与语义不符',diagnostic('relation-semantics',i+1));
  }
}

export function checkVerificationChanges(operations, base, { sourceId, cursor }) {
  const current = new Map();
  for (const [index, op] of operations.entries()) {
    const data = op.type === 'object.create' ? op.object : op.type === 'object.update' ? op.patch : null;
    if (!data || !Object.hasOwn(data.fields ?? {}, 'verification')) continue;
    const id = op.type === 'object.create' ? data.id : op.id;
    const old = current.has(id) ? current.get(id) : base.objects[id]?.fields?.verification;
    const next = data.fields.verification;
    if (!next || !['pending', 'resolved'].includes(next.status) || !Array.isArray(next.items) ||
      next.items.length > 40 || !next.items.every(validItem) || new Set(next.items).size !== next.items.length ||
      (next.status === 'pending') !== (next.items.length > 0)) fail('invalid-output', '待核验需要 verification:{status,items}；pending 有未决项，resolved 的 items 为空', diagnostic('verification-shape', index + 1));
    const removed = previousItems(old).filter(item => !next.items.includes(item));
    const resolutions = next.resolutions ?? [];
    if (!Array.isArray(resolutions) || resolutions.length !== removed.length ||
      new Set(resolutions.map(row => row?.item)).size !== resolutions.length || resolutions.some(row =>
        !removed.includes(row?.item) || !Number.isSafeInteger(row?.seq) ||
        row.seq <= base.sources[sourceId].cursor || row.seq > cursor ||
        !data.evidence?.some(ref => ref.sourceId === sourceId && ref.seq === row.seq))) {
      fail('invalid-output', '保留其他待核验项；每个移除项需要 resolutions:{item,seq}，seq 引用本批新增且写入该对象的证据', diagnostic('verification-evidence', index + 1));
    }
    if (next.status === 'resolved' && !removed.length) fail('invalid-output', '没有待核验事项可关闭', diagnostic('verification-no-pending', index + 1));
    current.set(id, next);
  }
}
