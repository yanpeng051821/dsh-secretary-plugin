import { createHash } from 'node:crypto';
import { redact } from './sources.mjs';
import { objectTypes, modelingRelations } from './model.mjs';

const token=(kind,id)=>typeof id==='string' && id ? createHash('sha256').update(`${kind}:${id}`).digest('hex').slice(0,12) : null;
const caption=s=>typeof s==='string'?redact(s).replace(/\s+/gu,' ').trim().slice(0,80):'';
// Scoped, ephemeral rendering of an accepted candidate. Never serialize the operation arguments.
export function draftPreview(operations){
  const rows=[];
  for(const op of operations.slice(0,32)){
    if(op.type==='object.create'||op.type==='object.update'){
      const value=op.object??op.patch;
      rows.push({kind:op.type,id:token('object',op.id??value.id),type:Object.hasOwn(objectTypes,value.type)?value.type:'other',title:caption(value.title)});
    }else if(op.type==='placement.put'){
      const p=op.placement;
      rows.push({kind:op.type,id:token('placement',p.id),object:token('object',p.objectId),parent:token('placement',p.parentId),title:caption(p.label)});
    }else if(op.type==='relation.put'){
      const r=op.relation;
      rows.push({kind:op.type,from:token('object',r.from),to:token('object',r.to),type:Object.hasOwn(modelingRelations,r.kind)?r.kind:'other'});
    }
  }
  return {total:operations.length,rows};
}
