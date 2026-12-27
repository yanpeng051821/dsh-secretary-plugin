import assert from 'node:assert/strict';
import test from 'node:test';
import {assemble,decision,packets} from '../src/full-build-batches.mjs';
import {CognitiveStore} from '../src/store.mjs';
import {runFullBuild} from '../src/full-build.mjs';
const graph={tasks:[{id:'draw',title:'练习',summary:'学习素描',refs:[0]}]};
const seq={kind:'user',entries:[[[1],'问题'],[[4],'回访']],ranges:[[1,1],[4,4]],focus:[[1,'问题'],[4,'回访']]};
test('both modes expose the same source and candidates. Checkpoint binds task and window',()=>{
 const one=packets(seq,graph,'reconcile-once'),many=packets(seq,graph,'reconcile-blocks');
 assert.equal(one.length,1);assert.equal(many.length,2);
 for(const k of ['ranges','entries','focus'])assert.deepEqual(many.flatMap(p=>p.sequence[k]),one[0].sequence[k]);
 const take=x=>decision(many[0],{note:'本批',...x},[1,4]);
 const d=take({});assert.equal(d.decisions[0].state,'pending');
 const defer=take({defer:[{seq:1,question:'哪一版？'}]});
 assert.deepEqual(defer.decisions,[{seq:1,state:'defer',question:'哪一版？'}]);
 assert.throws(()=>assemble(many.toReversed(),[defer]));
 for(const v of [{skip:[{seq:1,reason:''}]},{episodes:[{parentId:'other',refs:[1],title:'错挂'}]},
  {amendments:[{}]}])assert.throws(()=>take(v));
 // Out-of-batch references and two destinations for one turn carry no decision: recorded, never mapped.
 for(const [v,cause] of [[{defer:[{seq:4,question:'隔壁'}]},'outside-batch'],[{episodes:[{parentId:'draw',refs:[4],title:'越界'}]},'outside-batch'],
  [{skip:[{seq:1,reason:'无新增'}],defer:[{seq:1,question:'冲突'}]},'conflict']]){
  const d=take(v);
  assert.deepEqual(d.episodes,[]);
  assert.deepEqual(d.decisions,[{seq:1,state:'pending',...(cause==='conflict'?{cause}:{})}]);
  assert.ok(d.conflicts.some(c=>c.cause===cause));
 }
});
test('resume exactly at first unsaved batch, no partial commit or duplicate graph, deferred stays in ledger',async t=>{
 const store=new CognitiveStore(':memory:');t.after(()=>store.close());
 store.commit({expectedRevision:0,operations:[{type:'source.add',source:{id:'s',kind:'dsh',locator:'test',title:'练习'},primary:true}]});
 const items=Array.from({length:130},(_,seq)=>({seq,text:({0:'准备写生',1:'我想换成水彩练习',2:'后来需要再核对另一本教材',128:'重新开始练习前面的习题',129:'这次改成静物写生'}[seq]??'继续'),complete:true,part:0}));
 const view={get:n=>({message:items[n]})};
 const sources={tail:async()=>({cursor:129,fingerprint:'test'}),validate:async()=>true,evidence:async(s,n)=>items[n],
 index:{withSource:async(s,op)=>op(view)},fullUserPage:async(s,pos,count)=>{
 const chunk=items.slice(pos.seq,pos.seq+count),seq=pos.seq+chunk.length;return {items:chunk,next:{seq,part:0},done:seq===items.length,directory:[]};
 }};
 const calls=[];
 const run=()=>runFullBuild({store,sources,sourceId:'s',coverageReview:'reconcile-blocks',ask:async turn=>{
  if(turn.stage==='briefing')return null;
  if(turn.stage==='timeline'){const p=await turn.readUsers(32);return {items:p.items.filter(i=>i.text.length>6).map(i=>({title:i.text,refs:[i.seq]}))};}
  if(turn.stage==='skeleton')return graph;
  if(turn.stage==='fill')return {facts:[],links:[]};
  assert.equal(turn.stage,'reconcile');calls.push(turn.input.part);
  if(turn.input.part===1)return {note:'画材',episodes:[{parentId:'draw',title:'改用水彩',refs:[1]}],defer:[{seq:2,question:'教材名称？'}]};
  if(calls.length===2)throw Error('停在第二批');
  return {note:'题材',episodes:[{parentId:'draw',title:'转向静物',refs:[129]}],skip:[{seq:128,reason:'无新增'}]};
 }});
 await assert.rejects(run(),/停在第二批/);assert.equal(store.read().revision,1);
 const saved=JSON.parse(store.db.prepare('select json from full_build_work').get().json);
 assert.equal(saved.reviewParts.length,1);assert.equal(saved.reviewParts[0].decisions[1].state,'defer');
 const result=await run();await run();assert.deepEqual(calls,[1,2,2]);assert.equal(store.read().revision,2);
 assert.deepEqual(result.reviewParts.flatMap(p=>p.decisions.map(d=>d.state)),['keep','defer','skip','keep']);
 assert.deepEqual(Object.values(store.read().objects).flatMap(o=>(o.fields.userHistory??[]).map(q=>q.seq)),[1,129]);
});

test('filter unsafe previews without moving boundaries, defer non-focus, preserve numerical wording',async()=>{
 const {orderedExcerpts}=await import('../src/full-build-reconcile.mjs');
 const view={get:n=>({message:{text:['password=EXAMPLE','改成原来的三分之一','继续'][n]}})};
 const users=[0,1,2];
 const sequence=orderedExcerpts(view,{userSeqs:users},'reconcile-blocks');
 assert.deepEqual(sequence.ranges,[[0,2]]);
 assert.deepEqual(sequence.entries.map(([[n]])=>n),[1,2]);
 const plan=packets({...sequence,focus:[[1,'调整']]},graph,'reconcile-blocks');
 const save=patch=>decision(plan[0],{note:'待确认',...patch},users,new Map([[1,{seq:1,text:'改成原来的三分之一'}]]));
 const d=save({episodes:[{parentId:'draw',title:'调低 33%',refs:[1]}],defer:[{seq:2,question:'继续什么？'}]});
 assert.equal(d.episodes[0].title,'原话 #1 · 改成原来的三分之一');
 assert.equal(d.decisions[1].state,'defer');
 assert.deepEqual(assemble(plan,[d]).review.checks[0].omit,[]);
 // A filtered (unsafe) turn and a doubly-deferred turn never enter the map; both are recorded.
 const unsafe=save({episodes:[{parentId:'draw',title:'安全',refs:[0]}]});
 assert.deepEqual(unsafe.episodes,[]);assert.ok(unsafe.conflicts.some(c=>c.seq===0&&c.cause==='unavailable'));
 const twice=save({defer:[{seq:2,question:'x'},{seq:2,question:'y'}]});
 assert.ok(!twice.decisions.some(d=>d.seq===2));assert.ok(twice.conflicts.some(c=>c.seq===2&&c.cause==='conflict'));
});
