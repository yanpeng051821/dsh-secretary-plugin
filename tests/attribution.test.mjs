import test from 'node:test';
import assert from 'node:assert/strict';
import { checkRelativeMeasurements, checkOwnershipEvidence, checkTaskClosure } from '../src/attribution.mjs';
import { checkModelRelations } from '../src/verification.mjs';

const entry = (title, fields, seqs, type = 'object.create') => {
  const payload = { title, fields, evidence: seqs.map(seq => ({sourceId:'s', seq})) };
  return type === 'object.create' ? {type,object:payload} : {type,id:'incident',patch:payload};
};
const source = new Map([[1,'旧实例空间不足。'],[2,'本轮数据盘容量为 480 GB。'],[3,'旧实例数据盘实测为 480 GB。']]);
const check = (op, titles = new Map()) => checkRelativeMeasurements([op],source,titles);
test('a contextual quantity is not evidence of a past entity property, including prose and nested fields', () => {
  const rule = {details:{rule:'measurement-owner',operation:1}};
  assert.throws(() => check(entry('磁盘问题',{summary:'旧轮数据盘为480GB。'},[1,2])),rule);
  assert.throws(() => check(entry('旧实例故障',{config:{capacity:'480GB'}},[1,2])),rule);
  assert.throws(() => check(entry('旧实例故障',{summary:'本轮容量 480GB。'},[1,2])),rule);
  assert.throws(() => check(entry(undefined,{summary:'数据盘480GB。'},[1],'object.update'),new Map([['incident','旧实例磁盘问题']])),rule);
  assert.doesNotThrow(() => check(entry('旧实例容量',{capacity:'480GB'},[1,2,3])));
  assert.throws(()=>checkRelativeMeasurements([entry('旧实例容量',{capacity:'480GB'},[2,3])],
    new Map([[2,source.get(2)],[3,'旧实例是否为480GB？']]),new Map()),rule);
  assert.doesNotThrow(() => check(entry('当前记录',{summary:'本轮容量480GB，历史实例容量未知。'},[2])));
  assert.doesNotThrow(() => check(entry('旧实例故障',{summary:'此前收集的水位较高。'},[1])));
});
test('a bare completion message cannot close one of several tasks; an explicit receipt can',()=>{
  const known=new Map([['t',{type:'task',status:'open',title:'验收任务'}]]), op={type:'object.update',id:'t',patch:{status:'closed',evidence:[{seq:1},{seq:2}]}};
  assert.throws(()=>checkTaskClosure([op],new Map([[1,'还有另一件事要处理'],[2,'现在已经结束了。']]),known),{details:{rule:'closure-subject',operation:1}});
  assert.doesNotThrow(()=>checkTaskClosure([op],new Map([[2,'验收任务已经结束了。']]),known));
});
test('typed relation admission checks final object types, not merely existing endpoints',()=>{
  const make=(from,to,kind)=>({type:'relation.put',relation:{from,to,kind,evidence:[{seq:5}]}});
  const base={objects:{t:{id:'t',type:'task'},r:{id:'r',type:'run'},c:{id:'c',type:'configuration',certainty:'requirement'}}};
  const edge=make('r','c','uses_config');
  for(const op of [edge,make('t','c','uses_config'),make('t','c','observes'),make('t','r','belongs_to')])
    assert.throws(()=>checkModelRelations([op],base),{details:{rule:'relation-semantics',operation:1}});
  assert.doesNotThrow(()=>checkModelRelations([edge,{type:'object.update',id:'c',patch:{certainty:'observation'}}],base));
  assert.doesNotThrow(()=>checkModelRelations([make('c','t','custom')],base));
  const owns=make('r','t','belongs_to');
  assert.throws(()=>checkOwnershipEvidence([owns],new Map([[5,'这两种工作分开整理']])),{details:{rule:'ownership-basis',operation:1}});
  assert.doesNotThrow(()=>checkOwnershipEvidence([owns],new Map([[5,'该运行属于任务甲，图表分开存放']])));
});
