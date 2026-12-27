import test from 'node:test';
import assert from 'node:assert/strict';
import {activityGroups} from '../src/full-build-activities.mjs';
import {coverageHandoff} from '../src/full-build-coverage.mjs';
import {runFullBuild} from '../src/full-build.mjs';
import {CognitiveStore} from '../src/store.mjs';

const graph={tasks:[{id:'atlas',title:'图册出版',refs:[0,2,5,6]},{id:'print',title:'学习排版',refs:[3,6]}],facts:[],links:[]};
test('same clues and offsets, bridge bounded gaps, leave conflicts alone and find revisits',()=>{
 const timeline=['图册','初稿','再版','排版','未说明','再版','讨论','图册出版进展'].map((title,i)=>({title,refs:[i]}));
 const d={timeline,graph,skeleton:graph,userSeqs:timeline.map((_,i)=>i)};
 const a=coverageHandoff(d,'flat'),b=coverageHandoff(d,'activity');
 assert.deepEqual({...b,groups:null},a);
 assert.deepEqual(b.groups,[['atlas',[0,1,2,5,7]],['print',[3]],[null,[4,6]]]);
 assert.deepEqual(activityGroups([[0,[0],'甲'],[8,[1],'乙'],[9,[2],'丙']],graph),[['atlas',[0,9]],[null,[8]]]);
 const large={...d,timeline:Array(800).fill(timeline[0])};
 for(const m of ['flat','activity'])assert.ok(JSON.stringify(coverageHandoff(large,m,1500)).length<=1500);
});
test('phase labels are scoped to an anchor and never create evidence or ownership; resume preserves treatment',async t=>{
 for(const mode of ['flat','activity']){
  const store=new CognitiveStore(':memory:');t.after(()=>store.close());
  const rows=['编制目录','学习装订','返回目录改版','装订仍有问题'];
  store.commit({expectedRevision:0,operations:[{type:'source.add',source:{id:'s',kind:'dsh',locator:'fake',title:'fixture'},primary:true}]});
  const sources={tail:async()=>({cursor:3,fingerprint:'one'}),validate:async()=>true,evidence:async(s,seq)=>({seq,text:rows[seq]}),
    fullUserPage:async(s,{seq},n)=>{const items=rows.slice(seq,seq+n).map((text,i)=>({seq:seq+i,part:0,text,complete:true}));
    return {items,next:{seq:seq+items.length,part:0},done:seq+items.length===rows.length,directory:[]};}};
  let first=true;
  const run=coverageReview=>runFullBuild({store,sources,sourceId:'s',coverageReview,ask:async turn=>{
    if(turn.stage==='briefing')return null;
    if(turn.stage==='timeline')return {items:(await turn.readUsers(4)).items.map(i=>({title:i.text,refs:[i.seq]}))};
    if(turn.stage==='skeleton')return {tasks:['work','study'].map((id,i)=>({id,title:rows[i],summary:rows[i],refs:[i]}))};
    if(turn.stage==='fill')return {facts:[],links:[]};
    if(first){first=false;throw Error('paused');}
    const facts=rows.map((title,i)=>({id:'f'+i,type:'issue',title,summary:title,phase:'第一阶段',parentId:i%2?'study':'work',refs:[i]}));
    facts[0].alsoUnder=['study'];
    const v={note:'回访保留',tasks:[],facts,links:[],remove:[]};
    await assert.rejects(turn.validate({...v,facts:[{...facts[0],phase:' '}]}),/无效活动阶段/);
    return v;
  }});
  await assert.rejects(run(mode),/paused/);
  await assert.rejects(run(mode==='flat'?'activity':'flat'),/条件不可改变/);
  await run(mode);await run(mode);
  const g=store.read(),p=Object.values(g.placements);
  assert.equal(g.revision,2);assert.equal(p.filter(x=>x.label==='第一阶段').length,2);
  assert.equal(g.placements['node-f0'].parentId,g.placements['node-f2'].parentId);
  assert.notEqual(g.placements['node-f0'].parentId,g.placements['node-f1'].parentId);
  assert.equal(p.filter(x=>x.objectId==='f0').length,2);
  assert.deepEqual(g.relations,{});assert.equal(Object.keys(g.objects).length,6);
 }
});

test('packed experiment preserves offsets, Unicode and addresses under the same cap or falls back explicitly',()=>{
 const data={userSeqs:[0,1,2,3,4,5,6],graph,skeleton:graph,
   timeline:Array.from({length:60},(_,i)=>({title:'标题'+i+'📖'.repeat(i%2?75:4),refs:[i%7,(i+1)%7],quote:'private'}))};
 const budget=3800;
 const before=coverageHandoff(data,'activity',budget);
 const packed=coverageHandoff(data,'activity-packed',budget);
 assert.ok(before.entries.length<data.timeline.length);
 assert.deepEqual(packed.entries.map(([i,refs])=>[i,refs]),data.timeline.map((t,i)=>[i,t.refs]));
 assert.ok(packed.shortened>0&&!packed.completeIndex);
 assert.ok(JSON.stringify(packed).length<=budget);
 assert.ok(packed.entries.every(e=>e[2].isWellFormed()));
 assert.doesNotMatch(JSON.stringify(packed),/private/);
 const fallback=coverageHandoff(data,'activity-packed',1024);
 assert.ok(!fallback.completeIndex&&JSON.stringify(fallback).length<=1024);
 assert.deepEqual(fallback,coverageHandoff(data,'activity',1024));
 data.timeline=[];assert.equal(coverageHandoff(data,'activity-packed').completeIndex,true);
});
