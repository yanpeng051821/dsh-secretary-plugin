import test from 'node:test';
import assert from 'node:assert/strict';
import {runFullBuild} from '../src/full-build.mjs';
import {reconcilePatch,orderedExcerpts} from '../src/full-build-reconcile.mjs';
import {CognitiveStore} from '../src/store.mjs';
const a={id:'arts',title:'画册',summary:'计划四幅',refs:[0]};
const graph={tasks:[a],facts:[],links:[]};
const change={note:'核对口径',amendments:[{id:a.id,summary:'已改为五幅',refs:[1],reason:'要求变更'}],episodes:[{parentId:a.id,title:'范围变化',summary:'先四幅，改为五幅',refs:[1,0]}]};
test('temporal corrections keep the old evidence and disallow invented time anchors',()=>{
 const job={userSeqs:[0,1]},result=reconcilePatch(graph,change,job);
 assert.deepEqual(result.tasks[0].refs,[0,1]);assert.deepEqual(result.facts[0].refs,[0,1]);
 for(const refs of [[1],[1,1],[0,2]])assert.throws(()=>reconcilePatch(graph,{...change,episodes:[{...change.episodes[0],refs}]},job));
 assert.throws(()=>reconcilePatch(graph,{...change,amendments:[{...change.amendments[0],refs:[4]}]},job));
 const p=orderedExcerpts({get:()=>({message:{text:'a'.repeat(800)}})},{userSeqs:Array.from({length:603},(_,i)=>i)},'reconcile-source');
 assert.ok(JSON.stringify(p).length<30100);assert.equal(p.entries.length,603);
});
test('reopen last check without losing artifact evidence or publishing the rejected draft',async t=>{
 const store=new CognitiveStore(':memory:');t.after(()=>store.close());
 store.commit({expectedRevision:0,operations:[{type:'source.add',source:{id:'s',kind:'dsh',locator:'fixture',title:'画册'},primary:true}]});
 const items=['计划四幅','改为五幅'].map((text,seq)=>({seq,text,complete:true,part:0}));
 const view={get:n=>n<2?{message:items[n]}:{toolKey:'k',tool:{type:'tool-result',isError:false},evidence:{text:'Successfully created and wrote to new file: /a/catalog.md'}},priorCall:()=>({match:'matched',callSeq:2,callTool:'Write'})};
 const sources={tail:async()=>({cursor:3,fingerprint:'test'}),validate:async()=>true,evidence:async(s,n)=>({seq:n,text:n<2?items[n].text:view.get(n).evidence.text}),
  index:{withSource:async(s,op)=>op(view)},fullUserPage:async()=>({items,next:{seq:4,part:0},done:true,directory:[{seq:3,type:'tool-result'}]})};
 let tries=0,reviews=0;
 const run=()=>runFullBuild({store,sources,sourceId:'s',coverageReview:'reconcile-source',ask:async turn=>{
   if(turn.stage==='briefing')return null;
   if(turn.stage==='timeline'){await turn.readUsers(2);return {items:[{title:a.summary,refs:[0]}]};}
   if(turn.stage==='skeleton')return {tasks:[a]};
   if(turn.stage==='fill')return {facts:[],links:[]};
   if(turn.stage==='review'){
     reviews++;return {note:'已写入',deliveries:[{anchor:'arts',title:'图录',results:[3],summary:'图录已保存',taskSummary:'画册已写入',reason:'创建成功'}]};
   }
   assert.equal(turn.stage,'reconcile');assert.equal(turn.input.sequence.entries.length,2);
   if(!tries++)throw Error('pause');
   return change;
 }});
 await assert.rejects(run(),/pause/);assert.equal(store.read().revision,1);
 await run();await run();assert.equal(reviews,1);assert.equal(store.read().revision,2);
 assert.equal(store.read().objects.arts.fields.evolution.events[0].seq,3);
 assert.equal(store.read().objects.arts.fields.summary,'已改为五幅');
});

import {selectedQuotes} from '../src/full-build-reconcile.mjs';
test('ordered episodes are grounded, sorted and cannot manufacture a date or publish credential-bearing fragments',()=>{
  const job={userSeqs:[0,1,2],evolution:{attached:[]}};
  const view={get:n=>({message:{text:['旧口径','新口径','密钥内容'][n]}})};
  const raw={note:'时序',episodes:[{parentId:a.id,title:'变更',refs:[2,1,0],summary:'倒叙猜测'}]};
  const quotes=selectedQuotes(view,job,raw);
  const out=reconcilePatch(graph,raw,job,quotes);
  assert.equal(out.facts[0].summary,'#0 用户「旧口径」\n#1 用户「新口径」');
  assert.deepEqual(out.facts[0].refs,[0,1]);
  assert.equal(quotes.get(0).recordedAt,null);
  assert.throws(()=>reconcilePatch(graph,change,job,quotes),/写入结果/);
});
