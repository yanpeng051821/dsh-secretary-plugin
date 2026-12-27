import test from 'node:test';
import assert from 'node:assert/strict';
import {CognitiveStore} from '../src/store.mjs';
import {runFullBuild} from '../src/full-build.mjs';
import {chooseConditions,resolveConditions} from '../src/full-build-conditions.mjs';

const anchor=(task,seq)=>({seq,anchors:[{seq,task,text:'整理资料与问题'}]});
const mode='reconcile-conditions';
test('a nearby anchor is only a candidate, show competing tasks, filter masked material',()=>{
 const rows=[anchor('art',1),{seq:9,text:'先学采光，再看用色'},anchor('math',22),{seq:23,text:'pwd [REDACTED]'}, {seq:29,text:'按原计划继续'}];
 assert.deepEqual(chooseConditions(rows,mode).map(r=>r.seq),[9,29]);
 assert.deepEqual(chooseConditions(rows,mode)[0].near.map(a=>a.task),['art','math']);
 const group=[anchor('x',1),{seq:3,text:'进展怎么样了'}, {seq:4,text:'只用老师提供的教材'}];
 assert.equal(chooseConditions(group,mode,1)[0].seq,4);
 assert.equal(chooseConditions(group,'reconcile-near',1)[0].seq,3);
});
test('admission requires the exact proposed task and supplied source pair',()=>{
 const input={candidates:[{seq:31,near:[[23,'art','教材'],[44,'math','教材']]}]};
 const take=retain=>resolveConditions(input,{note:'复核',retain});
 for(const [parentId,refs] of [['math',[31,23]],['art',[31,22]],['art',[23,31]],['art',[31]],['art',[31,31]]])
  assert.throws(()=>take([{task:parentId,seq:refs[0],anchor:refs[1],reason:'相关'}]));
 assert.equal(take([]).decisions[0].state,'pending');
 assert.throws(()=>resolveConditions(input,{note:'复核',skip:[{seq:31,reason:'重复'}],defer:[{seq:31,question:'如何处理'}]}));
});
function setup(t,policy=mode){
 const store=new CognitiveStore(':memory:');t.after(()=>store.close());
 store.commit({expectedRevision:0,operations:[{type:'source.add',source:{id:'s',kind:'dsh',locator:'test',title:'创作'},primary:true}]});
 const items=['整理插画教材','先学色彩再练背景','背景只用水彩','好','好','整理声乐教材','不要用合唱版本'].map((text,seq)=>({seq,text,part:0,complete:true}));
 const view={get:n=>({message:items[n]})};
 const sources={tail:async()=>({cursor:6,fingerprint:'test'}),validate:async()=>true,evidence:async(s,n)=>items[n],
 index:{withSource:async(s,op)=>op(view)},fullUserPage:async()=>({items,next:{seq:7,part:0},done:true,directory:[]})};
 let primary=0;
 const run=(check,onEvent)=>runFullBuild({store,onEvent,sources,sourceId:'s',coverageReview:policy,ask:async turn=>{
  if(turn.stage==='briefing')return null;
  if(turn.stage==='timeline'){await turn.readUsers(32);return {items:items.filter(i=>i.text.length>3).map(i=>({title:i.text,refs:[i.seq]}))};}
  if(turn.stage==='skeleton')return {tasks:[{id:'art',title:'插画',summary:'画画',refs:[0]},{id:'music',title:'唱歌',summary:'学习',refs:[5]}]};
  if(turn.stage==='fill')return {facts:[],links:[]};
  assert.equal(turn.stage,'reconcile');
  if(turn.input.kind==='conditions')return check(turn);
  primary++;
  return {note:'选定',episodes:[{parentId:'art',title:'学习顺序',refs:[1]},{parentId:'music',title:'曲目',refs:[5]}]};
 }});
 return {store,items,run,primary:()=>primary};
}
test('recover only missing check, keep original objects and append evidence without inferred execution',async t=>{
 const {store,run,primary}=setup(t);
 await assert.rejects(run(()=>{throw Error('timeout')}),/timeout/);
 assert.equal(store.read().revision,1);
 const saved=JSON.parse(store.db.prepare('select json from full_build_work').get().json);
 const job=await run(async turn=>{
  await assert.rejects(turn.lookup({section:'user',seq:2}),/补查/);
  const result={note:'核对',retain:[{task:'art',reason:'画材要求',seq:2,anchor:1}],defer:[{seq:6,question:'哪首曲目'}]};
  await turn.validate(result);return result;
 });
 await run(()=>assert.fail());
 assert.deepEqual(job.operations.slice(0,saved.operations.length),saved.operations);
 assert.equal(primary(),1);assert.equal(store.read().revision,2);
 const [o]=Object.values(store.read().objects).filter(o=>o.fields.conditionTurns);
 assert.equal(o.certainty,'inference');assert.equal(o.fields.conditionTurns[0].text,'背景只用水彩');
 assert.deepEqual(o.evidence,[{seq:2,sourceId:'s'}]);
 assert.equal(job.conditionAttempts,2);assert.equal(job.conditionReview.decisions.find(x=>x.seq===6).state,'defer');
});
test('resume rejects changed packets and enforces the persisted retry budget',async t=>{
 const {run,items,store}=setup(t);
 const fail=()=>{throw Error('timeout')};
 await assert.rejects(run(fail),/timeout/);
 items[2].text='先不用水彩';
 await assert.rejects(run(fail),/材料已变/);
 items[2].text='背景只用水彩';
 await assert.rejects(run(fail),/timeout/);
 await assert.rejects(run(fail),/累计上限/);
 assert.equal(store.read().revision,1);
});

const context='reconcile-context';
test('context never drops a local quote or exposes masked, used or distant material',()=>{
 const rows=Array.from({length:22},(_,i)=>({seq:i*100,text:'好'}));
 const anchorAt=(i,task,text)=>{rows[i].anchors=[{task,seq:i*100,text}]};
 anchorAt(0,'remote','旧记录');
 anchorAt(3,'previous','补充设计');
 anchorAt(9,'hidden','[REDACTED]');
 anchorAt(18,'current','核查资料');
 rows[19].text='沿用原来的设计';rows[15].text='先检查版本再出图';
 rows[14].text='手头只有两份';rows[14].used=true;
 const before=chooseConditions(rows,mode),after=chooseConditions(rows,context);
 assert.deepEqual(before.map(r=>r.seq),[1900]);
 assert.deepEqual(after.map(r=>r.seq),[1500,1900]);
 assert.deepEqual(after.at(-1).near.map(a=>a.task),['previous','current']);
 assert.deepEqual(chooseConditions(rows,context,1).map(r=>r.seq),[1900]);
 assert.ok(after.every(r=>r.near.length<=5&&!r.near.some(a=>a.task==='hidden')));
});
test('context defers only conflicting pairs, fails closed on malformed and unissued rows',()=>{
 const input={tasks:[['a','A'],['b','B']],candidates:[{seq:2,near:[[0,'a','说明']]},{seq:3,near:[[1,'b','说明']]}]};
 const a={seq:2,task:'a',anchor:0,reason:'补充'}, b={seq:3,task:'a',anchor:1,reason:'待核'};
 const check=retain=>resolveConditions(input,{note:'核对',retain},context);
 assert.deepEqual(check([a,b]).decisions.map(d=>d.state),['keep','defer']);
 assert.throws(()=>resolveConditions(input,{note:'核对',retain:[a,b]},mode));
 for(const bad of [{anchor:0},{seq:99},{task:'other'},{reason:''},{reason:'[REDACTED]'}])
   assert.throws(()=>check([a,{...b,...bad}]));
 assert.throws(()=>check([a,b,b]));
});
test('resume context review, persist the conflict and commit only the independently verified quote once',async t=>{
 const {store,run,primary}=setup(t,context);
 await assert.rejects(run(()=>{throw Error('paused')}),/paused/);
 assert.equal(store.read().revision,1);
 const job=await run(turn=>{
  assert.ok(turn.input.candidates.find(c=>c.seq===6).near.some(([n,id])=>n===5&&id==='music'));
  return {note:'核对',retain:[{seq:2,task:'art',anchor:1,reason:'画材'},{seq:6,task:'art',anchor:5,reason:'跨任务'}]};
 });
 await run(()=>assert.fail());
 assert.equal(primary(),1);
 assert.equal(store.read().revision,2);
 assert.equal(job.conditionAttempts,2);
 const saved=JSON.parse(store.db.prepare('select json from full_build_work').get().json);
 const pending=saved.conditionReview.decisions.find(d=>d.seq===6);
 assert.equal(pending.state,'defer');assert.deepEqual(pending.conflict,{task:'art',anchor:5});
 assert.deepEqual(Object.values(store.read().objects).flatMap(o=>o.fields.conditionTurns??[]).map(q=>q.seq),[2]);
});

test('typed review preserves role, proof and uncertainty across interruption and one Kit commit',async t=>{
 const {store,run,primary}=setup(t,'reconcile-objects');
 let packet;
 await assert.rejects(run(turn=>{packet=turn.input;throw Error('paused')}),/paused/);
 assert.equal(store.read().revision,1);
 const job=await run(turn=>{
   assert.deepEqual(turn.input,packet);
   assert.equal(packet.scope,'objects/1');
   const option=packet.candidates.find(c=>c.seq===2).near.find(([seq,id])=>seq===1&&id==='art');
   return {note:'核对归属',assess:[
    {seq:2,role:'constraint',choice:option[3],reason:'限定材料'},
    {seq:6,role:'constraint',choice:0,reason:'暂不确定具体对象'}]};
 });
 await run(()=>assert.fail());
 assert.equal(primary(),1);assert.equal(store.read().revision,2);
 const extras=Object.values(store.read().objects).filter(o=>o.fields.reviewRole);
 assert.equal(extras.length,1);assert.equal(extras[0].type,'constraint');
 assert.equal(extras[0].fields.conditionTurns[0].anchor,1);
 assert.equal(extras[0].certainty,'inference');
 assert.deepEqual(extras[0].evidence,[{seq:2,sourceId:'s'}]);
 const pending=job.conditionReview.decisions.find(d=>d.seq===6);
 assert.equal(pending.state,'defer');assert.equal(pending.role,'constraint');
 assert.equal(pending.cause,'uncertain-owner');assert.equal(pending.task,undefined);
});

const owners='reconcile-owners';
const retain={item:1,role:'constraint',task:'art'},missing={item:2,role:'constraint'};
const submit=(...assess)=>({note:'确认新增信息',assess});
test('missing task retries just that row, preserving accepted work after restarting the same job',async t=>{
 const {run,store,primary}=setup(t,owners);
 const seen=[];
 await assert.rejects(run(turn=>{
  seen.push(turn.input.candidates.map(c=>c.seq));
  if(seen.length>1)assert.fail('should have paused');
  return submit(retain,missing);
 },e=>{if(e.event==='owner-repair')throw Error('paused-after-partial');}),/paused-after-partial/);
 assert.equal(store.read().revision,1);
 const state=JSON.parse(store.db.prepare('select json from full_build_work').get().json);
 assert.equal(state.conditionAttempts,1);
 assert.deepEqual(state.ownerPartial.decisions.map(d=>d.state),['keep','pending']);
 const result=await run(turn=>{
  seen.push(turn.input.candidates.map(c=>c.seq));
  return submit({item:1,role:'constraint',task:'music'});
 });
 assert.deepEqual(seen,[[2,6],[6]]);
 assert.deepEqual(result.conditionReview.decisions.map(d=>[d.seq,d.task]),[[2,'art'],[6,'music']]);
 assert.equal(primary(),1);assert.equal(result.conditionAttempts,2);
 assert.deepEqual(result.ownerSummary,{keep:2,skip:0,defer:0,pending:0,noBindings:false});
 await run(()=>assert.fail());
 assert.equal(store.read().revision,2);
 assert.equal(store.db.prepare("select count(*) as n from commits where actor='secretary'").get().n,1);
});
test('timed-out local repair cannot discard a verified quotation or start a third dispatch',async t=>{
 const {store,run}=setup(t,owners);
 let calls=0;
 await assert.rejects(run(()=>{if(++calls===2)throw Error('suspended');return submit(retain,missing);}),/suspended/);
 assert.equal(store.read().revision,1);
 const job=await run(()=>assert.fail());
 assert.equal(job.ownerSummary.keep,1);assert.equal(job.ownerSummary.pending,1);
 assert.equal(job.conditionAttempts,2);
 const extra=Object.values(store.read().objects).filter(o=>o.fields.reviewRole);
 assert.equal(extra.length,1);
 assert.equal(extra[0].fields.conditionTurns[0].seq,2);
 assert.equal(extra[0].fields.reviewRole,'constraint');
 assert.equal(extra[0].certainty,'inference');
});
test('deliberate uncertainty does not trigger a retry and empty linkage is visible',async t=>{
 const {run}=setup(t,owners);
 let calls=0;
 const job=await run(()=>{calls++;return submit({...retain,task:'?'},{...missing,task:'?'});});
 assert.equal(calls,1);
 assert.equal(job.ownerSummary.noBindings,true);assert.equal(job.ownerSummary.defer,2);
 assert.ok(!job.operations.some(op=>op.object?.fields.reviewRole));
});
test('changed material blocks replay before the repair can request more work',async t=>{
 const {run,items,store}=setup(t,owners);
 await assert.rejects(run(()=>submit(retain,missing),e=>{if(e.event==='owner-repair')throw Error('paused');}),/paused/);
 items[2].text='这次改用蜡笔';
 await assert.rejects(run(()=>assert.fail()),/材料已变/);
 assert.equal(store.read().revision,1);
});
