import test from 'node:test';
import assert from 'node:assert/strict';
import {CognitiveStore} from '../src/store.mjs';
import {runFullBuild} from '../src/full-build.mjs';
import {collectHistory,historyPatch,runtimeGroups} from '../src/full-build-history.mjs';
import {selectScenario} from '../src/scenario-extractors.mjs';
import '../src/scenario-kafka.mjs';
selectScenario('kafka-omb');
const task={id:'publication',title:'出版',summary:'准备图录',refs:[0]};
const req={id:'spec',type:'requirement',parentId:task.id,title:'出版要求',summary:'图录尚未生成',pending:['待写入'],refs:[0],certainty:'requirement'};
const graph={tasks:[task],facts:[req],links:[]};
const draft={note:'核实出版状态',deliveries:[{anchor:'spec',title:'图录',summary:'已生成',reason:'工具写入',requestSummary:'用户要求编制图录',taskSummary:'已有图录',results:[2]}],runs:[]};
const view={
 get:n=>n===0?{message:{seq:0,text:'准备图录'}}:{toolKey:'key'+n,tool:{type:'tool-result',isError:false,time:null},evidence:{text:n===4?'Stdout: saved /a/old.md\nExit Code: 2':'Successfully created and wrote to new file: /a/book.md'}},
 priorCall:(key,n)=>({match:'matched',callSeq:n-1,callTool:'Write'})
};
const target={cursor:4,fingerprint:'fixture'};
const directory=[2,4].map(seq=>({seq,type:'tool-result'}));
test('isolated expansion requires a read, rejects failures, path collision, stale writes and unproven acceptance',()=>{
  const ledger=collectHistory(view,{target,userSeqs:[0],directory});
  assert.deepEqual(ledger.receipts.map(r=>r.seq),[2]);
  assert.throws(()=>historyPatch(graph,draft,ledger),/成功文件/);
  ledger.reads=[2,4,6];
  const change=d=>historyPatch(graph,{...draft,deliveries:[{...draft.deliveries[0],...d}]},ledger);
  assert.throws(()=>change({results:[4]}));
  assert.throws(()=>change({summary:'已验收'}));
  ledger.receipts.push({...ledger.receipts[0],seq:6,path:'/b/book.md'});
  assert.throws(()=>change({results:[2,6]}),/同名/);
  ledger.receipts[1].path='/a/book.md';
  assert.throws(()=>change({results:[2]}),/后续/);
  const {patch,history}=change({results:[6,2]});
  assert.equal(patch.tasks[0].summary,'已有图录\n写入记录：book.md');
  assert.equal(patch.links[0].to,'spec');assert.equal(history.get('spec').previous.summary,req.summary);
  assert.deepEqual(history.get('spec').events.map(e=>e.seq),[2,6]);
});
test('same source order, separate claims, no invented timestamps or private fields',()=>{
  const sample=n=>'10:00:00 [app] INFO - Starting test: {"inputs":["/a/doc.cfg"]}\n10:00:01 [app] INFO - Values: {"doc":{"count":'+n+',"secret":'+n+'}}';
  const runs=runtimeGroups([{seq:1,text:sample(4)},{seq:2,text:sample(7)},{seq:3,text:sample(8).replace('/a/','/b/')}]);
  assert.equal(runs.length,1);assert.equal(runs[0].events[0].recordedAt,null);
  assert.deepEqual(runs[0].events.map(e=>e.values),[{count:4},{count:7}]);
  assert.deepEqual(runtimeGroups([{seq:1,text:'请改为7'}]),[]);
});
test('cold start from requirement only, interruption and idempotent commit, skip when no outputs',async t=>{
 for(const mode of ['history-guided','history-packet'])for(const empty of [false,true]){
  const store=new CognitiveStore(':memory:');t.after(()=>store.close());
  store.commit({expectedRevision:0,operations:[{type:'source.add',source:{id:'s',kind:'dsh',locator:'fixture',title:'出版'},primary:true}]});
  const sources={tail:async()=>target,validate:async()=>true,evidence:async(s,seq)=>({seq,text:seq===0?'准备图录':view.get(seq).evidence.text}),
   index:{withSource:async(s,op)=>op(view)},fullUserPage:async()=>({items:[{seq:0,part:0,text:'准备图录',complete:true}],next:{seq:5,part:0},done:true,directory:empty?[]:directory})};
  let calls=0;
  const run=()=>runFullBuild({store,sources,sourceId:'s',coverageReview:mode,ask:async turn=>{
    if(turn.stage==='briefing')return null;
    if(turn.stage==='timeline'){await turn.readUsers(1);return {items:[{title:'准备图录',refs:[0]}]};}
    if(turn.stage==='skeleton')return {tasks:[task]};
    if(turn.stage==='fill')return {facts:[req],links:[]};
    assert.equal(turn.input.receiptIndex.files[0].steps[0][0],2);
    if(++calls===1){if(mode==='history-guided')await turn.read('record',[2]);else assert.equal(turn.input.readBudget,23);throw Error('pause');}
    return draft;
  }});
  if(!empty){await assert.rejects(run(),/pause/);assert.equal(store.read().revision,1);}
  const job=await run();await run();
  assert.equal(store.read().revision,2);
  if(empty){assert.ok(job.evolution.skipped);assert.equal(calls,0);continue;}
  const o=store.read().objects;
  assert.equal(o.spec.type,'requirement');assert.equal(o.spec.fields.evolution.previous.pending[0],'待写入');
  assert.equal(o.publication.fields.summary,'已有图录\n写入记录：book.md');
  assert.equal(Object.values(o).filter(x=>x.type==='artifact').length,1);
 }
});

import {historyIndex} from '../src/full-build-history.mjs';
test('compact excerpts preserve paths, skip ambiguous aliases and reject stale parent text',()=>{
 const ledger=collectHistory(view,{target,userSeqs:[0],directory});
 ledger.receipts.push({...ledger.receipts[0],seq:4,path:'a/book.md',excerpt:'saved a/book.md'});
 const dir=historyIndex(ledger,[],true);
 assert.equal(dir.files.length,1);
 assert.equal(dir.files[0].steps[0][4],view.get(2).evidence.text);
 ledger.attached=dir.files.flatMap(f=>f.steps.map(s=>s[0]));
 assert.throws(()=>historyPatch(graph,{...draft,deliveries:[{...draft.deliveries[0],taskSummary:'图录尚未生成'}]},ledger));
 assert.ok(historyPatch(graph,{...draft,deliveries:JSON.stringify(draft.deliveries)},ledger));
 assert.throws(()=>historyPatch(graph,{...draft,deliveries:[{...draft.deliveries[0],results:[4]}]},ledger));
});

test('movement needs matching native call, literal paths, success and the destination listing',()=>{
  const inspect=(command,result)=>{
    const v={...view,get:n=>n===3?{evidence:{text:JSON.stringify({name:'Bash',arguments:JSON.stringify({command})})}}:
      n===4?{...view.get(4),evidence:{text:result}}:view.get(n)};
    return collectHistory(v,{target,userSeqs:[0],directory});
  };
  const command='mv "/a/book.md" "/b/" && ls -lh "/b/"',result='Stdout: total 1\n-rw-r--r-- 1 user staff 42K book.md\nExit Code: 0';
  for(const [c,t] of [[command,result.replace('0','2')],[command,result.replace('book','paper')],[command.replace('"/b/"','"/c/"'),result],['echo '+command,result]])
    assert.equal(inspect(c,t).receipts.length,1);
  const ledger=inspect(command,result);
  assert.equal(ledger.receipts[1].from,'/a/book.md');
  assert.equal(historyIndex(ledger,[],true).files.length,1);
  ledger.reads=[2];assert.throws(()=>historyPatch(graph,draft,ledger),/移动回执/);
  ledger.attached=[4];
  assert.match(historyPatch(graph,draft,ledger).patch.facts[0].summary,/\/b\/book.md/);
});

test('a cold full build exposes its verified current draft without exposing the file path', async t => {
  const { mkdtempSync, rmSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { Documents } = await import('../src/documents.mjs');
  const workspace = mkdtempSync(join(tmpdir(), 'publication-'));
  const store = new CognitiveStore(':memory:');
  t.after(() => { store.close(); rmSync(workspace, { recursive: true, force: true }); });
  store.commit({ expectedRevision: 0, operations: [
    { type: 'source.add', source: { id: 's', kind: 'dsh', locator: 'fixture', title: '出版' }, primary: true }
  ] });
  writeFileSync(join(workspace, 'book.md'), '# 图录正文');
  const localView = { ...view, get: seq => seq === 2
    ? { ...view.get(seq), evidence: { text: 'Successfully created and wrote to new file: book.md' } }
    : view.get(seq) };
  const sources = {
    tail: async () => target, validate: async () => true,
    evidence: async (_, seq) => ({ seq, text: seq === 0 ? '准备图录' : localView.get(seq).evidence.text }),
    index: { withSource: async (_, op) => op(localView) },
    fullUserPage: async () => ({ items: [{ seq: 0, part: 0, text: '准备图录', complete: true }], next: { seq: 5, part: 0 }, done: true, directory })
  };
  await runFullBuild({ store, sources, sourceId: 's', coverageReview: 'history-packet', ask: async turn => {
    if (turn.stage === 'briefing') return null;
    if (turn.stage === 'timeline') { await turn.readUsers(1); return { items: [{ title: '准备图录', refs: [0] }] }; }
    if (turn.stage === 'skeleton') return { tasks: [task] };
    if (turn.stage === 'fill') return { facts: [req], links: [] };
    return draft;
  } });
  const artifact = Object.values(store.read().objects).find(o => o.type === 'artifact');
  const docs = new Documents(store, workspace);
  const row = docs.list('s').documents.find(row => row.id === artifact.id);
  assert.equal(row.availability, 'receipt');
  assert.equal(row.kind, 'markdown');
  assert.equal(row.editable, false);
  assert.equal(row.path, null);
  const result = docs.readDraft('s', artifact.id, workspace);
  assert.match(result.html, /<h1>图录正文<\/h1>/);
  assert.deepEqual(Object.keys(result).sort(), ['extension', 'html']);
  assert.equal(store.read().revision, 2);
});
