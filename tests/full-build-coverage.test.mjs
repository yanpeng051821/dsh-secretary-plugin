import test from 'node:test';
import assert from 'node:assert/strict';
import {traceCoverage,coverageHandoff,coveragePin} from '../src/full-build-coverage.mjs';
import {CognitiveStore} from '../src/store.mjs';
import {runFullBuild} from '../src/full-build.mjs';

const data=()=>({
  userSeqs:[1,3,5,7,9,11,13],
  timeline:[{title:'准备图册',refs:[1,3]},{title:'沿用图册',refs:[5,5]},{title:'装帧原理？',refs:[7]},{title:'另开一版',refs:[9]}],
  skeleton:{tasks:[{id:'build',refs:[1,3]},{id:'read',refs:[7]}]},
  graph:{tasks:[{id:'build',refs:[1]},{id:'read',refs:[11]}],
    facts:[{id:'atlas',taskId:'build',refs:[2],ownerRefs:[5],alsoUnder:['read']}],
    links:[{from:'read',kind:'supports',to:'build',refs:[9]}]}
});
test('counts multi-reference clues once, distinguishes ownership and explicit links from content',()=>{
  const report=traceCoverage(data());
  assert.deepEqual(report.summary,{users:7,clues:4,all:2,some:1,none:1,withoutClue:2,withoutClueOrGraph:1,anchorNotRetained:2,graphUsers:4,relationOnly:2});
  assert.deepEqual(report.paths[2].relations,['atlas/belongs_to/build']);
  assert.deepEqual(report.paths[2].objects,[]);
  assert.deepEqual(report.paths[5].objects,['read']);
  assert.equal(report.paths[6].clues.length,0);
  assert.deepEqual(report.rows[0].linked,[1]);
});
test('a deleted object loses its reference, a paraphrase with the same citation does not confer semantic credit',()=>{
  const d=data(),original=traceCoverage(d);
  d.graph.tasks[0].summary='无关段落';
  assert.deepEqual(traceCoverage(d),original);
  d.graph.tasks[0].refs=[2];assert.equal(traceCoverage(d).rows[0].state,'none');
  d.timeline[0].refs=[0];assert.throws(()=>traceCoverage(d),/超出/);
});
test('paired handoffs share offsets, stay bounded and omit quotes, including empty and oversized cases',()=>{
  const d=data();d.timeline=Array.from({length:2000},(_,i)=>({title:'书'.repeat(120)+i,quote:'secret',refs:[1,5]}));
  const [a,b]=['index','trace'].map(m=>coverageHandoff(d,m,1400));
  for(const obj of [a,b]){
    assert.ok(JSON.stringify(obj).length<=1400);assert.equal(obj.completeIndex,false);
    assert.doesNotMatch(JSON.stringify(obj),/secret/);
  }
  assert.deepEqual(a.entries,b.entries.map(e=>[...e.slice(0,3),null]));
  d.timeline=[];assert.equal(coverageHandoff(d,'trace').completeIndex,true);
  assert.throws(()=>coveragePin('both'));
});
test('opt-in review is pinned across interruption and never auto-creates rows for uncovered clues',async t=>{
  const store=new CognitiveStore(':memory:');t.after(()=>store.close());
  store.commit({expectedRevision:0,operations:[{type:'source.add',source:{kind:'dsh',id:'s',locator:'fixture',title:'fixture'},primary:true}]});
  const sources={tail:async()=>({cursor:1,fingerprint:'same'}),validate:async()=>true,evidence:async(s,seq)=>({seq,text:'画图'}),
    fullUserPage:async()=>({items:[0,1].map(seq=>({seq,text:'画图',part:0,complete:true})),directory:[],done:true,next:{seq:2,part:0}})};
  let interrupted=false;
  const run=coverageReview=>runFullBuild({store,sources,sourceId:'s',coverageReview,ask:async turn=>{
    if(turn.stage==='briefing')return null;
    if(turn.stage==='timeline'){await turn.readUsers(2);return {items:[{title:'画图',refs:[0]},{title:'画图',refs:[1]}]};}
    if(turn.stage==='skeleton')return {tasks:[{id:'map',title:'画图',summary:'画图',refs:[0]}]};
    if(turn.stage==='fill')return {facts:[],links:[]};
    assert.deepEqual(turn.input.timeline.entries[1],[1,[1],'画图',[]]);
    if(!interrupted){interrupted=true;throw Error('paused');}
    return {note:'已概括',tasks:[],facts:[],links:[],remove:[]};
  }});
  await assert.rejects(run('trace'),/paused/);
  await assert.rejects(run('index'),/条件不可改变/);
  assert.equal(store.read().revision,1);
  await run('trace');assert.deepEqual(Object.keys(store.read().objects),['map']);assert.equal(store.read().revision,2);
});
test('a mixed review can reread, correct and share one artifact while retaining two distinct versions',async t=>{
  const rows=['整理刊物，目录表用甲版','学习排版，想借目录表甲版','回到刊物，目录表改用乙版','改用乙版'];
  for(const mode of ['index','trace']){
    const store=new CognitiveStore(':memory:');t.after(()=>store.close());
    store.commit({expectedRevision:0,operations:[{type:'source.add',source:{id:'s',kind:'dsh',locator:'fixture',title:'fixture'},primary:true}]});
    const sources={tail:async()=>({cursor:3,fingerprint:'fixture'}),validate:async()=>true,evidence:async(s,seq)=>({seq,text:rows[seq]}),
      fullUserPage:async(s,{seq},n)=>{const items=rows.slice(seq,seq+n).map((text,i)=>({seq:seq+i,part:0,text,complete:true}));
        return {items,next:{seq:seq+items.length,part:0},directory:[],done:seq+items.length===rows.length};}};
    const original={id:'first',type:'artifact',title:'目录表甲版',summary:'刊物原计划',parentId:'edit',refs:[0]};
    await runFullBuild({store,sources,sourceId:'s',coverageReview:mode,ask:async turn=>{
      if(turn.stage==='briefing')return null;
      if(turn.stage==='timeline')return {items:(await turn.readUsers(4)).items.map(i=>({title:i.text,refs:[i.seq]}))};
      if(turn.stage==='skeleton')return {tasks:['edit','study'].map((id,i)=>({id,title:rows[i],summary:rows[i],refs:[i]}))};
      if(turn.stage==='fill')return {facts:[original],links:[]};
      assert.deepEqual(turn.input.timeline.entries.map(e=>e[3]),mode==='index'?[null,null,null,null]:[[0],[1],[],[]]);
      for(const seq of [1,2])assert.equal((await turn.lookup({section:'user',seq})).text,rows[seq]);
      return {note:'甲版拟借用，刊物要求改乙版',tasks:[],links:[],remove:[],facts:[
        {...original,alsoUnder:['study'],summary:'刊物原计划，学习时希望借用',refs:[0,1]},
        {id:'second',type:'artifact',title:'目录表乙版',summary:'后续要求使用',certainty:'requirement',parentId:'edit',refs:[2]}],
        revisions:[{target:'first',refs:[1],reason:'学习时也要查找甲版'}]};
    }});
    const result=store.read();
    assert.equal(result.revision,2);assert.equal(Object.keys(result.objects).length,4);
    assert.equal(Object.values(result.placements).filter(p=>p.objectId==='first').length,2);
    assert.equal(result.objects.second.certainty,'requirement');
    assert.deepEqual(Object.values(result.relations),[]);
  }
});
