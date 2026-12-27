import test from 'node:test';
import assert from 'node:assert/strict';
import {focusSequence,verifyFocus} from '../src/full-build-focus.mjs';
import {quoteAt} from '../src/full-build-reconcile.mjs';
import {CognitiveStore} from '../src/store.mjs';
import {runFullBuild} from '../src/full-build.mjs';
const texts=['今天计划练习速写','之前的方案改成先画石膏','继续','之前的方案改成先画石膏','改为使用密码 abc123','之前的疑问已经解决','现在换回水彩，之前的练习继续','继续练习明暗变化'];
const messages=texts.map((text,seq)=>({seq,text,part:0,complete:true}));
const view={get:n=>({message:messages[n]})};
const timeline=messages.slice(0,-1).map(({text,seq})=>({title:text,quote:text,refs:[seq]}));
const tasks=[{id:'drawing',title:'绘画',summary:'学习绘画',refs:[0]}];
test('uncited turns stay bounded, respect direct links, filter sensitive and repeated material',()=>{
 const seq={ranges:[[0,4],[5,7]],entries:[]};
 const s=focusSequence(seq,{timeline,userSeqs:messages.map(m=>m.seq)},{tasks,facts:[],links:[{refs:[5]}]},quoteAt,view);
 assert.deepEqual(s.focus.map(row=>row[0]),[1,6]);
 assert.ok(!seq.focus);
 const checks=[{start:0,end:4,omit:[{seq:1,reason:'独立练习，缺上下文'}]},{start:5,end:7}];
 assert.throws(()=>verifyFocus(s,checks,[]),/#?6/);
 const ops=[{object:{fields:{userHistory:[{seq:6}]}}}];
 assert.deepEqual(verifyFocus(s,checks,ops).map(x=>x.kept),[false,true]);
 for(const extra of [{seq:1,reason:'重复'},{seq:2,reason:'未候选'},{seq:6,reason:'跨段'}])
  assert.throws(()=>verifyFocus(s,[{...checks[0],omit:[...checks[0].omit,extra]},checks[1]],ops));
 assert.deepEqual(verifyFocus({focus:[]},[{start:1,end:3}],[]),[]);
});
test('large range cannot crowd out others, handles all-skipped without manufacturing episodes',()=>{
 const userSeqs=Array.from({length:1000},(_,n)=>n);
 const ranges=Array.from({length:8},(_,i)=>[125*i,125*i+124]);
 const s=focusSequence({ranges},{userSeqs,timeline:userSeqs.map(n=>({refs:[n]}))},{tasks:[],facts:[],links:[]},
   (_,n)=>({text:'改为练习另一种画法'+n+'甲'.repeat(120)}),{});
 assert.ok(JSON.stringify(s.focus).length<=3200);
 assert.ok(ranges.every(([a,b])=>s.focus.some(([n])=>a<=n&&n<=b)));
 const checks=ranges.map(([start,end])=>({start,end,omit:s.focus.filter(([n])=>start<=n&&n<=end).map(([seq])=>({seq,reason:'缺少可核对的原目标'}))}));
 assert.ok(verifyFocus(s,checks,[]).every(r=>!r.kept));
});
test('one agent must account for projected evidence after filtering and a restart, committing once',async t=>{
 const store=new CognitiveStore(':memory:');t.after(()=>store.close());
 store.commit({expectedRevision:0,operations:[{type:'source.add',source:{id:'s',kind:'dsh',locator:'lesson',title:'学习'},primary:true}]});
 const sources={tail:async()=>({cursor:7,fingerprint:'t'}),validate:async()=>true,evidence:async(s,n)=>messages[n],
  index:{withSource:async(s,op)=>op(view)},fullUserPage:async()=>({items:messages,next:{seq:8,part:0},done:true,directory:[]})};
 let count=0;
 const run=()=>runFullBuild({store,sources,sourceId:'s',coverageReview:'reconcile-focus',ask:async turn=>{
  if(turn.stage==='briefing')return null;
  if(turn.stage==='timeline'){await turn.readUsers(8);return {items:timeline};}
  if(turn.stage==='skeleton')return {tasks};
  if(turn.stage==='fill')return {facts:[],links:[]};
  assert.equal(turn.stage,'reconcile');
  assert.deepEqual(turn.input.sequence.focus.map(r=>r[0]),[1,5,6]);
  const saved={note:'材料变化',checks:[{start:0,end:7,note:'保留画材变化',omit:[{seq:5,reason:'只说解决，未指明疑问'}]}],
   episodes:[{parentId:'drawing',title:'练习调整',refs:[1,6]}]};
  if(++count===1)return {...saved,episodes:[{parentId:'drawing',title:'调整',refs:[1,4]}]};
  return saved;
 }});
 await assert.rejects(run(),/focus/);assert.equal(store.read().revision,1);
 const job=await run();await run();
 assert.deepEqual(job.focusReview.map(x=>x.kept),[true,false,true]);
 assert.equal(store.read().revision,2);assert.equal(count,2);
});
