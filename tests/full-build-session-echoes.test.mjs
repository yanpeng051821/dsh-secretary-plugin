import test from 'node:test';
import assert from 'node:assert/strict';
import {runtimeGroups} from '../src/full-build-history.mjs';
import {selectScenario} from '../src/scenario-extractors.mjs';
import '../src/scenario-kafka.mjs';
selectScenario('kafka-omb');
import {retainSessionEchoes,supplement} from '../src/full-build-supplement.mjs';

function fixture(){
 const messages=[1,2,3].map(seq=>({seq,text:'11:00:00 [app] INFO - Starting run: {"files":["/test/export.yaml"]}\n11:00:01 [app] INFO - Values: {"export":{"limit":'+seq+',"token":123,"constructor":'+seq+'}}'}));
 const view={get:n=>({user:true,message:messages[n-1]})};
 const tasks=[{id:'out',refs:[2]},{id:'verify',refs:[3]}];
 const operations=tasks.flatMap(t=>[
  {type:'object.create',object:{id:t.id,type:'task',title:t.id,fields:{},evidence:t.refs.map(seq=>({sourceId:'s',seq}))}},
  {type:'placement.put',placement:{id:'node-'+t.id,objectId:t.id,sourceId:'s'}}
 ]);
 const job={issued:[1,2,3],userSeqs:[1,2,3],target:{cursor:3},evolution:{runs:runtimeGroups(messages)}};
 const graph={tasks,facts:[],links:[]};
 const run=()=>supplement(view,job,'s',{graph,operations,audit:{}});
 return {messages,job,graph,operations,run};
}

test('launch echoes without one task are preserved as separate source observations',()=>{
 const f=fixture(),result=f.run();
 const {operations,audit}=retainSessionEchoes(result.operations,result.sessionEchoes);
 assert.deepEqual(result.graph,f.graph);
 assert.deepEqual(operations.slice(0,f.operations.length),f.operations);
 const [create,place]=operations.slice(-2);
 assert.equal(create.object.type,'observation');
 assert.equal(create.object.certainty,'observation');
 assert.equal(place.placement.parentId,null);
 assert.deepEqual(create.object.evidence,[1,2,3].map(seq=>({sourceId:'s',seq})));
 assert.deepEqual(create.object.fields.evolution.events.map(e=>e.values),[{limit:1},{limit:2},{limit:3}]);
 assert.doesNotMatch(JSON.stringify(create),/token|123|constructor/);
 assert.deepEqual(audit.map(r=>[r.state,r.refs]),[['ready',[1,2,3]]]);
});

test('no echo is invented from unissued, newer or changed source material',()=>{
 for(const change of [
  f=>{f.job.issued.pop();},
  f=>{f.job.target.cursor=2;},
  f=>{f.messages[0].text=f.messages[0].text.replace('limit":1','limit":91');},
 ]){
  const f=fixture();change(f);
  assert.equal(f.run().sessionEchoes.length,0);
 }
});

test('already recorded echoes are not duplicated; excess capacity is reported without dropping core rows',()=>{
 const f=fixture(),first=f.run();
 const full=retainSessionEchoes(first.operations,first.sessionEchoes);
 f.operations.push(...full.operations.slice(-2));
 assert.equal(f.run().sessionEchoes.length,0);
 for(const base of [
  Array.from({length:297},()=>({type:'test'})),
  [{type:'test',value:'a'.repeat(179500)}],
 ]){
  const limited=retainSessionEchoes(base,first.sessionEchoes);
  assert.equal(limited.operations,base);
  assert.deepEqual(limited.audit.map(r=>[r.state,r.refs]),[['capacity',[1,2,3]]]);
 }
 const atLimit=Array.from({length:296},()=>({type:'test'}));
 assert.equal(retainSessionEchoes(atLimit,first.sessionEchoes).operations.length,298);
 const base=[{value:''}];
 const residual=180000-JSON.stringify(retainSessionEchoes(base,first.sessionEchoes).operations).length;
 base[0].value='a'.repeat(residual);
 assert.equal(JSON.stringify(retainSessionEchoes(base,first.sessionEchoes).operations).length,180000);
 base[0].value+='a';
 assert.equal(retainSessionEchoes(base,first.sessionEchoes).operations,base);
});

test('ambiguous names are not parsed and another source cannot suppress a verified echo',()=>{
 const f=fixture();
 for(const m of f.messages)m.text=m.text.replace('"/test/export.yaml"','"/test/export.yaml","/other/export.yaml"');
 // A line that could refer to either file is not a verified single-path echo.
 assert.deepEqual(runtimeGroups(f.messages),[]);
 const messages=f.messages.map(m=>({seq:m.seq,text:m.text.replace(',"/other/export.yaml"','')}));
 const runs=runtimeGroups(messages);
 f.job.evolution.runs=runs;
 for(const [i,m] of messages.entries())f.messages[i]=m;
 f.operations.push({type:'object.create',object:{id:'echo-other',type:'configuration',title:'export.yaml · 启动回显变化',
  evidence:[{seq:2,sourceId:'another-session'}],fields:{evolution:{events:runs[0].events}}}});
 assert.deepEqual(f.run().sessionEchoes.flatMap(r=>r.refs),[1,2,3]);
});
