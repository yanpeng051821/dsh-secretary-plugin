import test from 'node:test';
import assert from 'node:assert/strict';
import {traceChecks} from '../src/full-build-coverage.mjs';
import {qualifyRequirements} from '../src/full-build-basis.mjs';
import {linkPendingResults} from '../src/full-build-followup.mjs';
import {runFullBuild} from '../src/full-build.mjs';
import {CognitiveStore} from '../src/store.mjs';

const task={id:'camera',title:'采样',summary:'采样周期改至 120ms。生成了手册。',refs:[0,1]};
const requirement={id:'sampling',type:'requirement',taskId:'camera',ownerRefs:[1],title:'周期',summary:'请改成 120ms',refs:[1]};
const samples=['生成了手册','周期需要调整到 120ms'];
const make=()=>{
 const graph=structuredClone({tasks:[task],facts:[requirement],links:[]});
 const patch={tasks:[],facts:[],revisions:[]},job={userSeqs:[0,1]};
 const messages=samples.map((text,seq)=>({text,seq,part:0,complete:true}));
 const view={get:n=>({message:messages[n]})};
 return {graph,patch,job,view,messages};
};
const apply=({graph,patch,job,view})=>qualifyRequirements(graph,patch,job,view);
test('numerical requests stay requirements even when other work on the same task succeeded',()=>{
 const fixture=make(),m=apply(fixture),{patch}=fixture;
 assert.equal(m.get('camera')[0].recordedAt,null);
 assert.match(patch.tasks[0].summary,/120ms〔用户要求 #1，执行情况未核实〕。生成了手册。/);
 assert.deepEqual(patch.revisions[0].refs,[1]);
 assert.equal(apply(fixture).size,0);
});
test('no inference from partial material, read placement, wrong quantity, ambiguous versions or actual results',()=>{
 for(const mutate of [
  f=>f.messages[0].text='实测 120ms', f=>f.messages[0].truncated=true,
  f=>f.messages[1].truncated=true, f=>f.messages[1].text='需要 120ms'+'稍后'.repeat(100)+'实测已生效',
  f=>f.graph.tasks[0].summary='周期 120ms 已生效。', f=>f.graph.facts[0].summary='120ms 已生效',
  f=>f.messages[0].text='', f=>f.messages[1].text='需要 120ms，已生效', f=>f.messages[1].text='需要 -120ms',
  f=>f.messages[1].text='从 50ms 调整到 120ms',f=>f.graph.tasks[0].summary='周期 1120ms',
  f=>f.graph.facts[0].taskId='other',f=>f.graph.facts[0].ownerRefs=[0],
  f=>f.graph.facts[0].type='observation',f=>f.graph.tasks[0].refs=[0],
  f=>f.graph.facts.push({id:'observed',taskId:'camera',type:'configuration',summary:'回显 120ms'})
 ]){
  const fixture=make();mutate(fixture);assert.equal(apply(fixture).size,0);assert.deepEqual(fixture.patch.tasks,[]);
 }
});
test('later artifact count is shown before historical uncertainty and never claims acceptance',()=>{
 const event={seq:7,call:6,origin:4,action:'write',file:'plates.csv',path:'/art/plates.csv'};
 const job={userSeqs:[1,4],timeFields:{book:{events:[event]}},evolution:{attached:[7],receipts:[{...event,state:'returned',numbers:'{"first":7,"last":14}'}]}};
 const g={facts:[{id:'book',type:'artifact',parentId:'a',refs:[4,7]},
  {id:'qty',type:'unresolved',parentId:'a',status:'open',title:'14 份的范围',summary:'其他数量不明',pending:['原意'],refs:[1,4]}]};
 const p={facts:[],revisions:[]},h=linkPendingResults(g,p,job,true);
 assert.match(p.facts[0].summary,/^文件.*first.*last/);
 assert.equal(h.get('qty').previous.summary,'其他数量不明');
 assert.equal(p.facts[0].status,'open');assert.doesNotMatch(p.facts[0].summary,/其他数量不明|已验收/);
});
test('synthetic run keeps old evidence and commits a single qualified draft after restart',async t=>{
 const store=new CognitiveStore(':memory:');t.after(()=>store.close());
 store.commit({expectedRevision:0,operations:[{type:'source.add',source:{id:'s',kind:'dsh',locator:'example',title:'实验'},primary:true}]});
 const {view,messages}=make();
 const sources={tail:async()=>({cursor:1,fingerprint:'test'}),validate:async()=>true,evidence:async(s,n)=>messages[n],
   index:{withSource:async(s,op)=>op(view)},fullUserPage:async()=>({items:messages,next:{seq:2,part:0},done:true,directory:[]})};
 let first=true;
 const run=()=>runFullBuild({store,sources,sourceId:'s',coverageReview:'reconcile-grounded',ask:async t=>{
   if(t.stage==='briefing')return null;
   if(t.stage==='timeline'){
     await t.readUsers(2);
     const item={title:'调整周期',quote:'周期需要调整到120ms',refs:[1]};
     await assert.rejects(async()=>t.validate({items:[item,{...item,quote:'周期需要调整到130ms'}]}),/items\[1\]/);
     return {items:[item]};
   }
   if(t.stage==='skeleton')return {tasks:[task]};
   if(t.stage==='fill')return {facts:[requirement],links:[]};
   assert.equal(t.stage,'reconcile');
   if(first){first=false;throw Error('suspend');}
   return {note:'核对',checks:[{start:0,end:1,note:'核对要求'}],episodes:[],amendments:[]};
 }});
 await assert.rejects(run(),/suspend/);
 assert.equal(store.read().revision,1);
 const result=await run();await run();
 assert.equal(store.read().revision,2);
 const obj=store.read().objects.camera;
 assert.deepEqual(obj.evidence.map(e=>e.seq),[0,1]);assert.equal(obj.fields.claimEvidence[0].value,'120ms');
 assert.equal(result.revisions.at(-1).before.summary,task.summary);
 assert.equal(result.timeline[0].quote,messages[1].text);
 assert.deepEqual(result.coverageChecks,[{start:0,end:1,cited:[1],unlinked:[],quoted:[]}]);
 assert.deepEqual(result.restoredQuotes.map(r=>[r.offset,r.seq]),[[0,1]]);
});
test('broad task or review note cannot mask uncited turns, and a citation does not certify an excerpt',()=>{
 const j={timeline:[{refs:[1,3]},{refs:[3,8]}],userSeqs:[1,3,8,11],skeleton:{tasks:[{id:'t',refs:[1,3]}]}};
 const g={tasks:[{id:'t',refs:[1]}],facts:[{id:'ch',refs:[8]}],links:[]};
 const ops=[{object:{fields:{userHistory:[{seq:8}]},evidence:[{seq:8}]}}];
 const checks=[{start:1,end:3,note:'均已覆盖'},{start:8,end:11,note:'无变化'}];
 assert.deepEqual(traceChecks(j,g,ops,checks),[
  {start:1,end:3,cited:[1],unlinked:[3],quoted:[]},{start:8,end:11,cited:[],unlinked:[],quoted:[8]}]);
 assert.throws(()=>traceChecks(j,g,ops,checks.slice(1)));
 assert.throws(()=>traceChecks(j,g,ops,checks.slice(0,1)));
 ops[0].object.evidence=[];
 assert.throws(()=>traceChecks(j,g,ops,checks));
});
