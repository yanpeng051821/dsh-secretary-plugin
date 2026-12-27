import test from 'node:test';
import assert from 'node:assert/strict';
import {linkPendingResults} from '../src/full-build-followup.mjs';
const issue={id:'size',parentId:'gallery',type:'unresolved',summary:'每册 12 幅还是合计 12 幅？',title:'册数',pending:['此前范围'],status:'open',refs:[3,7]};
const book={id:'catalog',taskId:'gallery',type:'artifact',refs:[7,10]};
const event={seq:10,origin:7,call:9,file:'book.csv',path:'/gallery/book.csv',action:'write'};
const job={timeFields:{catalog:{events:[event]}},userSeqs:[3,7],evolution:{attached:[10],receipts:[{...event,state:'returned',numbers:'{"summer":12,"winter":8}'}]}};
const graph={facts:[book,issue]},empty=()=>({facts:[],revisions:[]});
test('show later counts with the old open question, preserve old evidence without claiming acceptance',()=>{
 const patch=empty(),history=linkPendingResults(graph,patch,job);
 assert.deepEqual(history.get('size').previous.refs,[3,7]);
 assert.equal(history.get('size').artifactId,'catalog');
 assert.equal(patch.facts[0].status,'open');
 assert.deepEqual(patch.facts[0].refs,[3,7,10]);
 assert.match(patch.facts[0].summary,/summer.*12/);
 assert.ok(patch.facts[0].pending.length);
 assert.equal(issue.refs.length,2);
 assert.equal(patch.revisions.length,1);
});
test('same count alone, stale files, wrong task, newer objection, unread or ambiguous source never bind',()=>{
 for(const change of [
  (g,j)=>j.evolution.attached=[], (g,j)=>j.evolution.receipts[0].state='failed',
  (g,j)=>j.evolution.receipts[0].call=8,(g,j)=>j.evolution.receipts[0].origin=3,
  (g,j)=>j.evolution.receipts[0].numbers='{"other":112}',
  (g,j)=>j.evolution.receipts.push({...event,seq:16,path:'/else/book.csv'}),
  (g,j)=>j.evolution.receipts.push({...event,seq:16,path:'book.csv'}),
  (g,j)=>j.evolution.receipts.push({...event,seq:16}),
  (g,j)=>j.evolution.receipts.push({...event,seq:16,from:event.path,path:'/other'}),
  g=>g.facts[0].taskId='other',g=>g.facts.push({...book,id:'another'}),
  g=>g.facts[1].refs.push(11),g=>g.facts[1].status='closed',g=>g.facts[1].type='requirement',
  (g,j,p)=>p.facts.push(issue)
 ]){
   const g=structuredClone(graph),j=structuredClone(job),p=empty();
   change(g,j,p);
   assert.ok(!linkPendingResults(g,p,j).has('size'));
   assert.equal(p.revisions.length,0);
 }
});
test('an ambiguous relative edit cannot be cited or merged with the earlier dated absolute write',()=>{
 const j=structuredClone(job),p=empty();
 j.evolution.receipts.push({...event,seq:13,call:12,action:'edit',path:'book.csv'});
 const history=linkPendingResults(graph,p,j);
 assert.deepEqual(history.get('size').events,[event]);
 assert.deepEqual(p.facts[0].refs,[3,7,10]);
 assert.match(p.facts[0].summary,/未合并/);
 assert.doesNotMatch(p.facts[0].summary,/#13/);
});
