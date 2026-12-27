import assert from 'node:assert/strict';
import test from 'node:test';
import {timeSequence,checkRanges,completeFirstLines,receiptTargets} from '../src/full-build-windows.mjs';
import {reviewObjects,selectedQuotes,orderedExcerpts} from '../src/full-build-reconcile.mjs';
import {CognitiveStore} from '../src/store.mjs';
import {runFullBuild} from '../src/full-build.mjs';

test('preview groups chronological addresses without omissions, trims no earlier row and counts JSON escaping',()=>{
 const rows=[[[2],'文…'],[[6],'稿…'],[[10],'长…']];
 const raw=[[[2],'文"稿'],[[6],'稿件\n说明'],[[10],'长'+'字'.repeat(400)]];
 const limit=JSON.stringify(rows).length+2;
 assert.deepEqual(completeFirstLines(rows,raw,limit).map(r=>r[1]),['文…','稿件…','长…']);
 assert.throws(()=>completeFirstLines(rows,raw.toReversed()));
 const users=Array.from({length:603},(_,i)=>i*2);
 const make=mode=>orderedExcerpts({get:n=>({message:{text:'测试'.repeat(10+n%100)}})},{userSeqs:users},mode);
 const w=make('reconcile-sections'),l=make('reconcile-lines'),u=make('reconcile-uniform');
 assert.deepEqual(l.entries,w.entries);
 assert.ok(JSON.stringify(w.entries).length<30000);
 assert.deepEqual(w.entries.map(([[n]])=>n),users);
 assert.ok(w.entries.every(([,s],i)=>s.startsWith(u.entries[i][1].replace(/…$/u,''))));
 assert.equal(w.ranges.length,5);assert.equal(l.ranges.length,1);
 for(const n of users)assert.equal(w.ranges.filter(([lo,hi])=>n>=lo&&n<=hi).length,1);
 assert.equal(timeSequence([],[],'reconcile-sections').ranges.length,0);
 const checks=w.ranges.map(([start,end])=>({start,end,note:'无新增'}));
 checkRanges(w,{checks},{});
 assert.throws(()=>checkRanges(w,{checks:checks.toReversed()},{}));
 assert.throws(()=>checkRanges(w,{checks:checks.slice(1)},{}));
});

test('receipt numbers are a separate column, unrelated amendments fail, earlier quotes survive a second review',()=>{
 const job={userSeqs:[1,2],timeFields:{report:{events:[{seq:5,call:4}]}},evolution:{reads:[],attached:[5,8],receipts:[{seq:5,file:'a.csv',action:'write',numbers:'{"rows":6}'}]}};
 const g={tasks:[],facts:[{type:'event',id:'change-x',refs:[1,2]}]};
 assert.deepEqual(reviewObjects(g,job,'reconcile-lines').writes,[[5,'write','a.csv','{"rows":6}']]);
 const inspect=n=>checkRanges({ranges:[]},{checks:[],amendments:[{id:'report',refs:[n]}]},job);
 inspect(5);assert.throws(()=>inspect(8));
 assert.equal(selectedQuotes({get:n=>({message:{text:String(n)}})},job,{},g).size,2);
});

test('same secretary crosses a range boundary, resumes after a missing check, preserves two changes in one commit',async t=>{
 const store=new CognitiveStore(':memory:');t.after(()=>store.close());
 store.commit({expectedRevision:0,operations:[{type:'source.add',source:{id:'s',kind:'dsh',locator:'lesson',title:'学习'},primary:true}]});
 const items=Array.from({length:130},(_,i)=>({seq:i,text:({0:'今天练手绘',1:'改为临摹',126:'先试水彩',129:'回到铅笔稿'})[i]??'好的',complete:true,part:0}));
 const target={cursor:129,fingerprint:'test'};
 const view={get:n=>({message:items[n]})};
 const sources={tail:async()=>target,validate:async()=>true,evidence:async(s,n)=>items[n],
  index:{withSource:async(s,op)=>op(view)},fullUserPage:async(s,pos,count)=>{
   const page=items.slice(pos.seq,pos.seq+count),seq=pos.seq+page.length;
   return {items:page,next:{seq,part:0},done:seq===items.length,directory:[]};
  }};
 let checks=0;
 const run=()=>runFullBuild({store,sources,sourceId:'s',coverageReview:'reconcile-sections',ask:async t=>{
   if(t.stage==='briefing')return null;
   if(t.stage==='timeline'){await t.readUsers(8);return {items:[]};}
   if(t.stage==='skeleton')return {tasks:[{id:'drawing',title:'绘画',summary:'练习手绘',refs:[0]}]};
   if(t.stage==='fill')return {facts:[],links:[]};
   assert.equal(t.stage,'reconcile');
   assert.deepEqual(t.input.writable,[]);
   const ranges=t.input.sequence.ranges;
   assert.deepEqual(ranges,[[0,127],[128,129]]);
   return {note:'按原话核对',checks:++checks===1?[]:ranges.map(([start,end])=>({start,end,note:'核对过'})),
    episodes:[{parentId:'drawing',title:'练习目标',refs:[1,0]},{parentId:'drawing',title:'画材',refs:[129,126]}]};
 }});
 await assert.rejects(run(),/checks/);assert.equal(store.read().revision,1);
 await run();await run();
 assert.equal(store.read().revision,2);
 assert.deepEqual(Object.values(store.read().objects).filter(o=>o.fields.userHistory).map(o=>o.fields.userHistory.map(q=>q.seq)),[[0,1],[126,129]]);
});

import {reconcilePatch} from '../src/full-build-reconcile.mjs';
test('deduplicate after quote filtering, without discarding later evidence or legitimate sharing',()=>{
  const job={userSeqs:[1,2,3,4],evolution:{attached:[]}};
  const view={get:n=>({message:{text:n===2?'凭证':'发言'+n}})};
  const graph={tasks:[{id:'a'},{id:'b'}],facts:[]};
  const episode=(parentId,refs)=>({parentId,title:'变化',refs});
  const patch=(g,episodes)=>{
    const v={note:'逐项核实',episodes};
    return reconcilePatch(g,v,job,selectedQuotes(view,job,v,g));
  };
  const first=patch(graph,[episode('a',[3,1,2]),episode('a',[1,3])]);
  assert.equal(first.facts.length,1);
  assert.deepEqual(first.facts[0].refs,[1,3]);
  assert.equal(first.facts[0].id,patch(graph,[episode('a',[3,1])]).facts[0].id);
  const existing={...graph,facts:[{...first.facts[0],id:'change-legacy'}]};
  const next=patch(existing,[episode('a',[3,1,2]),episode('b',[3,1]),episode('a',[1,3,4])]);
  assert.deepEqual(next.facts.map(o=>[o.parentId,o.refs]),[['b',[1,3]],['a',[1,3,4]]]);
});

test('writable directory and amendment gate agree on concrete delivered tool results',()=>{
 const job={evolution:{attached:[5,9]},timeFields:{
   a:{events:[{seq:5,call:4},{seq:5,call:4},{seq:7,call:6}]},
   b:{events:[{seq:9,call:8}]},c:{events:[{seq:1}]}
 }};
 assert.deepEqual(receiptTargets(job),[['a',[5]],['b',[9]]]);
 const check=amendments=>checkRanges({ranges:[]},{checks:[],amendments},job);
 check([{id:'a',refs:[1,5]}]);
 assert.throws(()=>check([{id:'a',refs:[5,9]},{id:'c',refs:[1]}]),/a 仅可使用已关联回执 5.*第 2 项/);
 assert.throws(()=>check([{id:'b',refs:[7]}]),/b 仅可使用已关联回执 9/);
 assert.throws(()=>check([{id:'unknown',refs:[5]}]),/撤回本项/);
});
