import { diagnostic } from './batch-trace.mjs';
import { fail } from './store.mjs';

const shape = (properties, required) => ({ type: 'object', properties, required, additionalProperties: false });
const string = { type: 'string' }, requiredString = { type: 'string', minLength: 1 }, nullableString = { type: ['string', 'null'] };
const fields = { type: 'object', properties: { verification: { type: 'object', properties: {
  status: { type: 'string', enum: ['pending', 'resolved'] }, items: { type: 'array', items: requiredString },
  resolutions: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['item', 'ref'],
    properties: { item: requiredString, ref: { type: 'string', pattern: '^E[0-9]+$' } } } },
}, required: ['status', 'items'], additionalProperties: false } }, additionalProperties: true };
const refSchema = { type: 'array', minItems: 1, maxItems: 12,
  description: '本批已发放的证据引用，例如 E3；不要填写序号', items: { type: 'string', pattern: '^E[0-9]+$', minLength: 1 } };
const operationsLimit = 24;
const objectRecord = shape({ id: requiredString, type: requiredString, title: requiredString, status: string, fields,
  certainty: { type: 'string', enum: ['requirement', 'observation', 'inference', 'unresolved'] },
  occurredAt: nullableString, learnedAt: nullableString }, ['id', 'type', 'title']);
const objectPatch = shape({ title: string, status: string, fields,
  certainty: { type: 'string', enum: ['requirement', 'observation', 'inference', 'unresolved'] },
  occurredAt: nullableString, learnedAt: nullableString, archived: { type: 'boolean' } }, []);
const relationRecord = shape({ id: requiredString, from: requiredString, to: requiredString, kind: requiredString, basis: requiredString }, ['id', 'from', 'to', 'kind', 'basis']);
const placementRecord = shape({ id: requiredString, parentId: nullableString, objectId: nullableString, label: string,
  basis: string, order: { type: 'number' } }, ['id']);
const changeRecord = shape({ kind: { type: 'string', enum: ['progress', 'correction', 'transition'] },
  reason: requiredString, effectiveAt: nullableString }, ['kind', 'reason', 'effectiveAt']);
// Both submit channels use the same Kit vocabulary but different evidence addressing.
export function wholeDraftOperationSchema() {
  const seq = { type: 'integer', minimum: 0 };
  const evidence = { type: 'array', minItems: 1, maxItems: 100,
    items: shape({ sourceId: requiredString, seq, note: requiredString }, ['sourceId','seq']) };
  const rawFields = structuredClone(fields);
  rawFields.properties.verification.properties.resolutions.items = shape({ item: requiredString, seq }, ['item','seq']);
  return shape({
    type: { type: 'string', enum: ['object.create','object.update','relation.put','placement.put'] }, id: requiredString,
    object: shape({ ...objectRecord.properties, fields: rawFields, evidence }, [...objectRecord.required,'evidence']),
    patch: shape({ ...objectPatch.properties, fields: rawFields, evidence }, ['evidence']),
    relation: shape({ ...relationRecord.properties, evidence }, [...relationRecord.required,'evidence']),
    placement: shape({ ...placementRecord.properties, sourceId: requiredString,
      parentId: { ...nullableString, description: '父入口 id，不是 objectId；顶层为 null' } }, ['id','sourceId']),
    change: changeRecord,
  }, ['type']);
}
const specifications = {
  'object.create': { key: 'object', fields: { object: objectRecord }, required: ['object', 'evidenceRefs'] },
  'object.update': { key: 'patch', fields: { id: string, patch: objectPatch, change: changeRecord }, required: ['id', 'patch', 'evidenceRefs'] },
  'relation.put': { key: 'relation', fields: { relation: relationRecord, change: changeRecord }, required: ['relation', 'evidenceRefs'] },
  'placement.put': { key: 'placement', fields: { placement: placementRecord }, required: ['placement'] },
};
const isObject = value => !!value && typeof value === 'object' && !Array.isArray(value);

export function operationSubmission({ batch, sourceId, register, stageDraft, finished, onInvalid }) {
  const issued = new Map(), staged = [];
  const issue = seq => {
    if (!Number.isSafeInteger(seq) || seq < 0 || seq > batch.to) return undefined;
    const ref = `E${seq}`;
    issued.set(ref, seq);
    return ref;
  };
  const project = input => {
    const annotate = entries => entries?.map(entry => ({ ...entry, ref: issue(entry.seq) }));
    if (input.skeleton) return { ...input, skeleton: { ...input.skeleton, users: annotate(input.skeleton.users) } };
    return { ...input, events: annotate(input.events ?? []), evidenceIndex: annotate(input.evidenceIndex) };
  };
  const tools = Object.entries(specifications).map(([type, { key, fields, required }]) => register({
    name: `cognitive_${type.replace('.', '_')}`,
    description: `Stage one ${type} operation. References must come from this batch or cognitive_evidence. Nothing is committed by this tool.`,
    parameters: shape({ ...fields, ...(key !== 'placement' ? { evidenceRefs: refSchema } : {}) }, required),
    async execute(args) {
      if (finished()) throw new Error('Already finalized this batch');
      const index = staged.length + 1;
      let op;
      try {
        if (staged.length >= operationsLimit) fail('invalid-output', '操作预算已用完，请完成本批', diagnostic('operation-limit', index));
        if (!isObject(args?.[key]) || JSON.stringify(args).length > 16000)
          fail('invalid-output', '每次提交一个有界的操作对象', diagnostic('operation-shape', index));
        const data = { ...args[key] };
        const seqFor = ref => {
          if (!issued.has(ref)) fail('invalid-output', '只能使用本批已发放的证据引用，请先补读', diagnostic('evidence-unissued', index));
          return issued.get(ref);
        };
        if (key === 'placement') data.sourceId = sourceId;
        else {
          const refs = args.evidenceRefs ?? [];
          if (!Array.isArray(refs) || refs.length > 12 || Object.hasOwn(data, 'evidence'))
            fail('invalid-output', '使用 evidenceRefs 提交证据，不填写原始 evidence 字段', diagnostic('evidence-shape', index));
          data.evidence = [...new Set(refs)].map(ref => ({ sourceId, seq: seqFor(ref) }));
          const verification = data.fields?.verification;
          if (Array.isArray(verification?.resolutions)) {
            data.fields = { ...data.fields, verification: { ...verification,
              resolutions: verification.resolutions.map(row => ({ item: row?.item, seq: seqFor(row?.ref) })),
            } };
          }
        }
        op = { type, [key]: data, ...(type === 'object.update' ? { id: args.id } : {}),
          ...(args.change && ['object.update', 'relation.put'].includes(type) ? { change: args.change } : {}) };
      } catch (error) {
        const attemptedRefs = Array.isArray(args?.evidenceRefs) ? args.evidenceRefs : [];
        const parsedRefs = attemptedRefs.map(ref => typeof ref === 'string' && /^E(\d+)$/.exec(ref)).map(match => match && Number(match[1]));
        const referenceScopes = parsedRefs.map((seq, index) => seq === false || seq === null ? 'malformed'
          : seq > batch.to ? 'future' : seq < batch.from && !issued.has(attemptedRefs[index]) ? 'prior-unread'
          : !issued.has(attemptedRefs[index]) ? 'current-unissued' : null).filter(Boolean);
        onInvalid(error, { operationTypes: [type],
          objectTypes: [args?.[key]?.type].filter(Boolean), relationKinds: [args?.[key]?.kind].filter(Boolean),
          references: parsedRefs.filter(Number.isSafeInteger), referenceScopes });
        throw error;
      }
      stageDraft({ summary: '认知操作暂存', operations: [...staged, op] }, { provisional: true, operation: index });
      staged.push(op);
      return { text: `已暂存第 ${index} 项。该项尚未写入。` };
    },
  }));
  tools.push(register({
    name: 'cognitive_finish', description: 'Finalize the staged changes together. With zero operations this explicitly means no change.',
    parameters: shape({ summary: string }, ['summary']),
    async execute({ summary }, execution) {
      if (finished()) throw new Error('Already finalized this batch');
      stageDraft({ summary, operations: [...staged] });
      execution.concludeTurn();
      return { text: `已交付 ${staged.length} 项暂存操作，等待宿主终审。` };
    },
  }));
  return { issue, project, tools, issued,
    instructions: `本批使用专用暂存工具 cognitive_object_create、cognitive_object_update、cognitive_relation_put、cognitive_placement_put，结束时调用 cognitive_finish({summary})。每次暂存一条，先建对象和父入口，再建引用和子入口。不要填写顶层操作 type 或 placement.sourceId，宿主补齐；object.type 仍是对象类别。对象、补丁或关系不要内嵌 evidence。正确入参示例：{"object":{"id":"example-task","type":"task","title":"示例任务","certainty":"requirement"},"evidenceRefs":["E3"]}。示例不是本批事实。只用输入的 ref 或 cognitive_evidence 返回的 ref，还没发放的序号先补读。关闭待核验事项使用 resolutions:[{item,ref}]，同一 ref 也写入 evidenceRefs。导图分组用 objectId:null 和 label，子入口的 parentId 指向已经存在的入口而不是业务对象。最多暂存 ${operationsLimit} 项，一条被拒不影响其余暂存；修正被拒操作再完成，不要重复提交已暂存项。未调用 cognitive_finish 时，所有暂存都不提交。`,
  };
}
