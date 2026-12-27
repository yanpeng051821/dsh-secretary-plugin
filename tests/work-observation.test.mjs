import test from 'node:test';
import assert from 'node:assert/strict';
import { draftPreview } from '../src/draft-preview.mjs';
import { observation } from '../src/work-observation.mjs';

test('draft preview carries only bounded display titles and real typed endpoints, not raw identifiers or arguments',()=>{
  const ops=[
    {type:'object.create',object:{id:'sensitive-id',type:'task',title:'测试计划',fields:{key:'hidden-arg'}}},
    {type:'object.create',object:{id:'cfg',type:'configuration',title:'apiKey=privatevalue'}},
    {type:'relation.put',relation:{kind:'belongs_to',from:'cfg',to:'sensitive-id',basis:'private basis'}},
    {type:'placement.put',placement:{id:'p',objectId:'cfg',parentId:null}},
  ];
  const view=draftPreview(ops);
  assert.equal(view.rows[2].from,view.rows[1].id);assert.equal(view.rows[2].to,view.rows[0].id);
  assert.equal(view.rows[3].object,view.rows[1].id);assert.equal(view.rows[0].title,'测试计划');
  assert.doesNotMatch(JSON.stringify(view),/sensitive-id|hidden-arg|privatevalue|private basis/);
  assert.equal(draftPreview(Array(1000).fill(ops[0])).rows.length,32);
});

test('a retry cannot inherit previous attempt drafts or events; commit needs a receipt',()=>{
  const trace=[{stage:'stage',outcome:'passed',attempt:1,operations:19},
    {stage:'agent',outcome:'started',attempt:2},{stage:'evidence-read',outcome:'passed',attempt:2,seq:48},
    {stage:'stage',outcome:'failed',attempt:2,code:'object-fields'},{stage:'commit',outcome:'started'}];
  const run={batchId:'batch',attempts:[{},{}],outcome:'running',trace};
  const stale={batchId:'batch',attempt:1,preview:draftPreview([])};
  const v=observation(run,stale);
  assert.equal(v.draft,null);assert.equal(v.revision,null);assert.equal(v.operations,null);
  assert.equal(v.events.some(r=>r.operations===19),false);
  assert.equal(observation({...run,outcome:'interrupted'},{...stale,attempt:2}).draft,null);
  trace.push({stage:'commit',outcome:'passed',revision:9});
  assert.equal(observation({...run,outcome:'committed'}).revision,9);
  const shape={attempt:2,total:2,rows:[]};
  assert.equal(observation({...run,outcome:'committed',draftShape:shape}).shape,shape);
  assert.equal(observation({...run,draftShape:{...shape,attempt:1}}).shape,null);
  assert.equal(observation({...run,outcome:'review',trace:[{stage:'review',outcome:'passed',revision:9}]}).revision,null);
});
