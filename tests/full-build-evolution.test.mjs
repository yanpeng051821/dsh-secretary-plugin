import test from 'node:test';
import assert from 'node:assert/strict';
import {CognitiveStore} from '../src/store.mjs';
import {runFullBuild} from '../src/full-build.mjs';
import {receiptPlan,inspectReceipts,receiptIndex,recordEvolution,followUpIndex} from '../src/full-build-evolution.mjs';
import {coveragePin} from '../src/full-build-coverage.mjs';

const before={id:'booklet',type:'artifact',parentId:'edit',refs:[0],title:'图录',summary:'计划编写 /a/book.md',certainty:'requirement'};
const graph={facts:[before]};
const directory=[2,4,6,8,10,12,14].map(seq=>({seq,type:'tool-result'}));
const plan=receiptPlan({graph,userSeqs:[0,11],directory});
const row=(seq,text)=>({tool:{type:'tool-result',time:seq===2?'2026-10-01T00:00:00Z':null,isError:seq===4},toolKey:'id'+seq,evidence:{text}});
const view={
 get:s=>row(s,s===6?'exit_code: 1':s===8?'edited /b/book.md':'created /a/book.md'),
 priorCall:(key,s)=>s===10?{match:'ambiguous'}:{match:'matched',callSeq:s-1,callTool:'Write'}
};
const receipts=inspectReceipts(view,plan,{cursor:14});
function change(seq){
 return {note:'核对图录',facts:[{...before,summary:'图录已写入 /a/book.md',refs:[0,seq],certainty:'observation'}],tasks:[],remove:[],links:[],revisions:[{target:before.id,refs:[seq],reason:'写入回执'}]};
}
test('unrelated turns, ambiguous IDs, failed edits and cross-directory namesakes cannot advance an artifact',()=>{
 assert.deepEqual(receipts.map(r=>r.seq),[2,4,6,8]);
 assert.deepEqual(receipts.map(r=>r.state),['returned','failed','failed','returned']);
 assert.ok(!JSON.stringify(receiptIndex(receipts)).includes('book.md'));
 const ledger={users:new Set([0,11]),reads:[4,6,8,10,12],receipts};
 for(const n of [2,4,6,8,10,12])assert.throws(()=>recordEvolution(graph,change(n),ledger));
 ledger.reads.push(2);
 const h=recordEvolution(graph,change(2),ledger).get(before.id);
 assert.equal(h.events[0].recordedAt,'2026-10-01T00:00:00.000Z');
 assert.equal(h.previous.summary,before.summary);
 assert.equal(receipts[1].recordedAt,null);
 assert.notEqual(coveragePin('state-plain'),coveragePin('state-indexed'));
});
test('a request, tool receipt, later failed update and interruption preserve the old scope and publish once',async t=>{
 for(const mode of ['state-plain','state-indexed']){
  const store=new CognitiveStore(':memory:');t.after(()=>store.close());
  store.commit({expectedRevision:0,operations:[{type:'source.add',source:{id:'s',kind:'dsh',locator:'fixture',title:'图录'},primary:true}]});
  const sources={tail:async()=>({cursor:4,fingerprint:'test'}),validate:async()=>true,evidence:async(s,seq)=>({seq,text:seq===0?'编写图录':seq===4?'失败':'created /a/book.md'}),
   index:{withSource:async(s,op)=>op(view)},fullUserPage:async()=>({items:[{seq:0,part:0,text:'编写图录',complete:true}],next:{seq:5,part:0},done:true,directory:directory.slice(0,2)})};
  let stopped=false;
  const run=coverageReview=>runFullBuild({store,sources,sourceId:'s',coverageReview,ask:async turn=>{
    if(turn.stage==='briefing')return null;
    if(turn.stage==='timeline'){await turn.readUsers(1);return {items:[{title:'编写图录',refs:[0]}]};}
    if(turn.stage==='skeleton')return {tasks:[{id:'edit',title:'出版',summary:'整理图录',refs:[0]}]};
    if(turn.stage==='fill')return {facts:[before],links:[]};
    assert.equal(!!turn.input.receiptIndex,mode==='state-indexed');
    if(!stopped){
      await assert.rejects(turn.validate(change(2)));
      await turn.read('record',[2,4]);
      await assert.rejects(turn.validate(change(4)));
      stopped=true;throw Error('pause');
    }
    return change(2);
  }});
  await assert.rejects(run(mode),/pause/);
  await assert.rejects(run(null),/条件不可改变/);
  assert.equal(store.read().revision,1);
  await run(mode);await run(mode);
  const state=store.read(),artifact=state.objects.booklet;
  assert.equal(state.revision,2);assert.equal(artifact.fields.evolution.previous.summary,before.summary);
  assert.deepEqual(artifact.fields.evolution.events.map(e=>e.seq),[2]);
  assert.equal(artifact.occurredAt,null);assert.deepEqual(artifact.evidence.map(e=>e.seq),[0,2]);
 }
});

test('optional requirement discovery includes the latest turns without converting requirements to facts',()=>{
  const req={...before,type:'requirement',refs:[0,11]};
  const input={graph:{facts:[req]},userSeqs:[0,11],directory};
  assert.deepEqual(receiptPlan(input),[]);
  const r=inspectReceipts(view,receiptPlan({...input,includeRequirements:true}),{cursor:14});
  const copy=structuredClone(r);
  const idx=followUpIndex(r);
  assert.equal(idx.entries[0][0],11);
  assert.equal(idx.entries[1][0],0);
  assert.deepEqual(r.map(x=>x.seq),[2,4,6,8,14]); // #12 would use the user message itself as its call.
  assert.equal(idx.count,5);
  assert.deepEqual(r,copy);
  assert.throws(()=>recordEvolution(input.graph,change(2),{reads:[2],receipts:r,users:new Set([0,11])}));
});
test('discovery shares one result between origins without duplication and keeps bounded object coverage',()=>{
  const many=Array.from({length:100},(_,i)=>({seq:i+5,origin:1,ids:['a'],hint:'file'}));
  many.push({seq:110,origin:2,ids:['b','c'],hint:'write'});
  const r=followUpIndex(many);
  assert.equal(r.complete,false);
  assert.equal(r.count,101);
  assert.equal(r.entries.length,64);
  assert.equal(r.entries[1][2],110);
  assert.equal(new Set(r.entries.map(e=>e[2])).size,64);
});
