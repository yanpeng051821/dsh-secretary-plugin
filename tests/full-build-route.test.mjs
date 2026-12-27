import test from 'node:test';
import assert from 'node:assert/strict';
import {reconcilePatch} from '../src/full-build-reconcile.mjs';
import {verifyRoutes} from '../src/full-build-route.mjs';
const graph={tasks:[{id:'draw',summary:'收藏了一组水彩技法范例'}],facts:[]};
const row={seq:7,reason:'已有原文',objectId:'draw',excerpt:'水彩技法范例'};
const op={object:{id:'draw',fields:{summary:graph.tasks[0].summary}}};
const check=(omit,ops=[op])=>verifyRoutes({focus:[[7,'来源']]},[{omit}],graph,ops);
test('existing text must be readable in the cited object both before and after; honest deferral needs no forced link',()=>{
 check([row]);check([{seq:7,reason:'归属不明'}]);check([]);
 for(const edit of [{objectId:'other'},{excerpt:'收藏了'},{excerpt:'收藏了一组油画技法范例'},{reason:'无新增'},{reason:'大致覆盖'}])
   assert.throws(()=>check([{...row,...edit}]));
 assert.throws(()=>check([row],[]));
 const group={object:{id:'change-one',fields:{userHistory:[{seq:7}]}}};
 assert.throws(()=>check([],[group,group]));
});
test('only a routed visible candidate may stand alone; persist the literal user text, not generated state',()=>{
 const refs=[7],q={seq:7,text:'我要重新画水彩，原稿保留'};
 const apply=(selected,quotes=new Map([[7,q]]))=>reconcilePatch(graph,{note:'核实',episodes:[{parentId:'draw',refs,title:'练习',summary:'画作已完成'}]},{userSeqs:[7]},quotes,selected);
 assert.throws(()=>apply(undefined));assert.throws(()=>apply([[6,'other']]));
 assert.equal(apply([[7,q.text]],new Map()).facts.length,0);
 const f=apply([[7,q.text]]).facts[0];assert.equal(f.summary,'#7 用户「'+q.text+'」');assert.deepEqual(f.refs,[7]);
});

import {CognitiveStore} from '../src/store.mjs';
import {runFullBuild} from '../src/full-build.mjs';
const texts=['今天计划练习速写','之前的方案改成先画石膏','继续','之前的方案改成先画石膏','改为使用密码 abc123','之前的疑问已经解决','现在换回水彩，之前的练习继续','继续练习明暗变化'];
const messages=texts.map((text,seq)=>({seq,text,part:0,complete:true}));
const view={get:n=>({message:messages[n]})};
const timeline=messages.slice(0,-1).map(({text,seq})=>({title:text,quote:text,refs:[seq]}));
const tasks=[{id:'drawing',title:'绘画',summary:'学习绘画',refs:[0]}];
test('single change survives recovery, fabricated coverage rejected',async t=>{
 const store=new CognitiveStore(':memory:');t.after(()=>store.close());
 store.commit({expectedRevision:0,operations:[{type:'source.add',source:{id:'s',kind:'dsh',locator:'lesson',title:'学习'},primary:true}]});
 const sources={tail:async()=>({cursor:7,fingerprint:'t'}),validate:async()=>true,evidence:async(s,n)=>messages[n],
  index:{withSource:async(s,op)=>op(view)},fullUserPage:async()=>({items:messages,next:{seq:8,part:0},done:true,directory:[]})};
 let count=0;
 const run=()=>runFullBuild({store,sources,sourceId:'s',coverageReview:'reconcile-route',ask:async turn=>{
  if(turn.stage==='briefing')return null;
  if(turn.stage==='timeline'){await turn.readUsers(8);return {items:timeline};}
  if(turn.stage==='skeleton')return {tasks};
  if(turn.stage==='fill')return {facts:[],links:[]};
  assert.equal(turn.stage,'reconcile');
  assert.deepEqual(turn.input.sequence.focus.map(r=>r[0]),[1,5,6]);
  const saved={note:'材料变化',checks:[{start:0,end:7,note:'保留画材变化',omit:[{seq:5,reason:'缺上下文'},{seq:1,reason:'归属不明'}]}],
   episodes:[{parentId:'drawing',title:'练习调整',refs:[6]}]};
  if(++count===1)saved.checks[0].omit[0]={seq:5,reason:'已有原文',objectId:'drawing',excerpt:'完全没有这一行'};
  return saved;
 }});
 await assert.rejects(run(),/原图/);assert.equal(store.read().revision,1);
 const job=await run();await run();
 assert.deepEqual(job.focusReview.map(x=>x.kept),[false,false,true]);
 assert.equal(store.read().revision,2);assert.equal(count,2);
});
