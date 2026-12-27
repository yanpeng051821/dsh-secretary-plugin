// The Kit limit applies to a single transaction. Only host-generated review
// rows can be stored inline. Never split a commit or discard a core operation.
import {fail} from './store.mjs';
import {diagnostic} from './batch-trace.mjs';

const check=(ok,msg)=>{if(!ok)throw Error(msg);};
const fits=ops=>ops.length<=298&&JSON.stringify(ops).length<=180000;
export function fitReview(operations,start,sourceId,issued){
 if(fits(operations))return operations;
 const base=operations.slice(0,start),ids=new Set(),parents=new Map(),nodes=new Set();
 for(const op of base){
  if(op.object)ids.add(op.object.id);
  if(op.type==='object.create'&&op.object.type==='task')parents.set('node-'+op.object.id,op.object);
  if(op.placement?.sourceId===sourceId&&op.placement.id==='node-'+op.placement.objectId)nodes.add(op.placement.id);
 }
 const byTask=new Map();
 for(let i=start;i<operations.length;i+=2){
  const a=operations[i],b=operations[i+1],o=a?.object,p=b?.placement;
  check(a?.type==='object.create'&&b?.type==='placement.put'&&o&&p&&
    !ids.has(o.id)&&p.id==='node-'+o.id&&p.sourceId===sourceId&&p.objectId===o.id&&
    nodes.has(p.parentId)&&parents.has(p.parentId),'补充条目缺少独立身份或任务入口');
  const condition=o.id.startsWith('condition-')&&Array.isArray(o.fields.conditionTurns)&&o.certainty==='inference';
  const observed=o.id.startsWith('observed-')&&o.fields.discovery&&o.certainty==='observation';
  const echo=o.id.startsWith('echo-')&&o.type==='configuration'&&o.fields.evolution?.events?.length&&o.certainty==='observation';
  check((condition||observed||echo)&&!o.status&&o.evidence.length&&o.evidence.length<=100&&
   o.evidence.every(e=>e.sourceId===sourceId&&Number.isSafeInteger(e.seq)&&e.seq>=0&&issued.has(e.seq)),
   '非宿主补充条目或引用未核验');
  ids.add(o.id);
  const parent=parents.get(p.parentId);
  check(!parent.fields.reviewItems,'已有补充材料，拒绝覆盖');
  if(!byTask.has(parent))byTask.set(parent,[]);
  byTask.get(parent).push({object:o,placement:p});
 }
 const packed=base.map(op=>byTask.has(op.object)?{...op,object:{...op.object,
   fields:{...op.object.fields,reviewItems:byTask.get(op.object)}}}:op);
 if(!fits(packed))fail('invalid-output','补充材料超出单次存储容量，未提交',diagnostic('kit-size'));
 return packed;
}

// Reconstruct a read-only view. Inline entries are not independent Kit objects.
export function expandReview(graph){
 const parents=Object.values(graph.objects).filter(o=>o.fields?.reviewItems?.length);
 if(!parents.length)return graph;
 const objects={...graph.objects},placements={...graph.placements};
 for(const parent of parents){
  const root=graph.placements['node-'+parent.id];
  const {reviewItems,...fields}=parent.fields;
  objects[parent.id]={...parent,fields};
  for(const {object:o,placement:p} of reviewItems){
   check(parent.type==='task'&&root?.objectId===parent.id&&root.sourceId===p.sourceId&&p.parentId===root.id&&
    p.objectId===o.id&&p.id==='node-'+o.id&&/^(?:condition|observed|echo)-[a-f0-9]+$/.test(o.id)&&
    !Object.hasOwn(objects,o.id)&&!Object.hasOwn(placements,p.id)&&
    o.evidence.every(e=>e.sourceId===root.sourceId),'补充材料与任务不一致');
   objects[o.id]={...o,inline:true};
   placements[p.id]=p;
  }
 }
 return {...graph,objects,placements};
}
