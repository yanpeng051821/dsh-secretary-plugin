import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CognitiveStore } from '../src/store.mjs';
import { instructions, reviewLayers, runFullBuild, timelineHandoff } from '../src/full-build.mjs';
import {checkDraftBindings,locateDraftError} from '../src/full-build-repair.mjs';
import {DomainError} from '../src/store.mjs';

function rig(file=':memory:') {
  const store = new CognitiveStore(file);
  const source = { id: 'test', kind: 'dsh', title: 'Test', locator: 'imported-test' };
  store.commit({ expectedRevision: 0, operations: [{ type: 'source.add', source, primary: true }] });
  const rows = ['需求', '中间回执', '再次提及'];
  const target = { cursor: 2, fingerprint: 'snapshot' };
  const sources = {
    async tail() { return { ...target, cursor: rows.length - 1 }; },
    async validate(s, cursor, fp) { assert.deepEqual([cursor,fp], [2,target.fingerprint]); },
    async fullUserPage(s, {seq:i}, n, {target: end}) {
      assert.equal(end.cursor, 2);
      const seq=i===0?0:2;
      return {next:{seq:seq+1,part:0},done:seq===2,items:[{seq,part:0,complete:true,text:rows[seq]}],
        directory:i===1?[{seq:1,type:'tool-result'}]:[]};
    },
    async evidence(s, seq) { return {seq,text:rows[seq]}; },
  };
  const calls = [];
  async function ask({stage, input, read, readUsers}) {
    calls.push(stage);
    if (stage === 'briefing') return null;
    if (stage === 'timeline') return {items: (await readUsers(1)).items.map(u => ({title:u.text,refs:[u.seq]}))};
    if (stage === 'skeleton') return {tasks:[{id:'t',title:'任务',summary:'目标',refs:[0,2]}]};
    if (stage === 'fill') {
      assert.ok(!JSON.stringify(input).includes('中间回执'));
      await assert.rejects(() => read('record',[3]), /范围/);
      await read('record',[1]);
      return {facts:[{id:'f',type:'artifact',title:'产物',summary:'记录',taskId:'t',ownerRefs:[0,1],refs:[1],certainty:'observation'}],links:[]};
    }
    return {note:'已复核',remove:[],tasks:[],facts:[],links:[]};
  }
  return {store, sources, sourceId:source.id, calls, ask, rows, target};
}
test('large timeline provides an ordered, bounded index before using any Agent steps',()=>{
  const clues=Array.from({length:419},(_,i)=>({title:'同一件事的进展'+i,refs:[i*3],quote:'原话片段'.repeat(20)}));
  const v=timelineHandoff(clues);assert.equal(v.completeIndex,true);
  assert.deepEqual(v.entries,clues.map((c,i)=>[i,c.refs[0],c.title]));
  const huge=timelineHandoff(Array.from({length:5000},(_,i)=>({...clues[0],title:'题'.repeat(100),refs:[i]})));
  assert.equal(huge.completeIndex,false);assert.equal(huge.entries.at(-1)[0],4999);assert.ok(JSON.stringify(huge).length<26000);
});
test('attached pages issue only user text, keep checkpoints transactional and pin delivery across resume',async t=>{
  const r=rig();t.after(()=>r.store.close());let first=true;
  const run=()=>runFullBuild({...r,pageDelivery:'attached',ask:async turn=>{
    if(turn.stage!=='timeline')return r.ask(turn);
    const p=turn.input.userPage;
    assert.ok(p);assert.doesNotMatch(JSON.stringify(p),/tool-result|中间回执/);
    if(first){first=false;assert.equal(p.items[0].seq,0);throw Error('lost before save');}
    await assert.rejects(async()=>turn.validate({items:[{title:'bad',refs:[1],quote:'中间回执'}]}));
    const u=p.items[0];return {items:[{title:u.text,quote:u.text,refs:[u.seq]}]};
  }});
  await assert.rejects(run,/lost before save/);
  assert.equal(r.store.read().sources.test.cursor,-1);
  await assert.rejects(()=>runFullBuild(r),/阅读交付/);
  const job=await run();assert.equal(job.userMessages,2);assert.deepEqual(job.userSeqs,[0,2]);
});
test('over-budget embedded page falls back to pull without issuing twice',async t=>{
  const r=rig();t.after(()=>r.store.close());
  r.rows[0]='\x01'.repeat(17000);
  let pages=0;
  const job=await runFullBuild({...r,pageDelivery:'attached',onEvent:e=>{if(e.event==='user-page')pages++;},ask:async turn=>{
    if(turn.stage!=='timeline')return r.ask(turn);
    const page=turn.input.userPage??await turn.readUsers(1);
    if(page.items[0].seq===0)assert.equal(turn.input.userPage,undefined);
    return {items:[]};
  }});
  assert.equal(pages,2);assert.equal(job.userMessages,2);
});
test('unsupplied fact and ownership references report the precise rows before repair',()=>{
  const facts=[{id:'f',taskId:'t',type:'run',refs:[88],ownerRefs:[]}];
  assert.throws(()=>checkDraftBindings({tasks:[{id:'t',refs:[1]}],facts,links:[]},new Set([1])),e=>{
    assert.equal(e.details.issues.length,2);assert.match(e.message,/f\.refs.*88/);assert.match(e.message,/f\.ownerRefs/);return true;
  });
});
test('a derived ownership failure points to the writable fact row, not an absent explicit link',()=>{
  const err=new DomainError('invalid-output','依据不足',{rule:'ownership-basis',operation:1});
  const mapped=locateDraftError(err,[{relation:{kind:'belongs_to',from:'observed',to:'t'}}],{facts:[{id:'observed',taskId:'t'}]});
  assert.equal(mapped.details.issues[0].target,'observed');assert.match(mapped.message,/不在 links 中/);assert.match(mapped.message,/parentId/);
});
test('agent pulls variable pages; only consumed history advances; details are stage- and kind-scoped', async t=>{
  const r=rig();t.after(()=>r.store.close());
  const result=await runFullBuild({...r,ask:async turn=>{
    if(turn.stage==='timeline'){
      assert.ok(!turn.input.users);
      await assert.rejects(async()=>turn.validate({items:[]}),/读取/);
      await assert.rejects(()=>turn.read('record',[1]),/工序/);
      await assert.rejects(()=>turn.listEvidence({kind:'record'}),/工序/);
      await assert.rejects(()=>turn.readUsers(33),/1.*32/);
      const a=await turn.readUsers(1),b=await turn.readUsers(8);
      assert.deepEqual([a.items[0].seq,b.items[0].seq,b.done],[0,2,true]);
      assert.doesNotMatch(JSON.stringify([a,b]),/tool-result|中间回执/);
      return {items:[{title:'主线',quote:'需求',refs:[0,2]}]};
    }
    if(turn.stage==='skeleton')await assert.rejects(()=>turn.read('reply',[1]),/工序/);
    if(turn.stage==='fill'){
      assert.deepEqual((await turn.listEvidence({kind:'record',from:1,to:1})).items,[{seq:1,type:'tool-result'}]);
      await assert.rejects(()=>turn.read('reply',[1]),/范围/);
      await assert.rejects(()=>turn.readUsers(1),/工序/);
    }
    return r.ask(turn);
  }});
  assert.equal(result.userMessages,2);
});

test('briefing exposes no source or draft; an inquiry and its note need no invented task or ownership',async t=>{
  const r=rig();t.after(()=>r.store.close());
  r.rows.splice(0,3,'我想弄懂反例的作用。','反例笔记解释了这个疑问。','一个反例能推翻什么？');
  const phases=[];
  const job=await runFullBuild({...r,ask:async turn=>{
    phases.push(turn.stage);
    if(turn.stage==='briefing'){
      assert.deepEqual(turn.input,{});assert.equal(r.store.read().sources.test.cursor,-1);
      await assert.rejects(()=>turn.readUsers(1),/工序/);
      await assert.rejects(()=>turn.listEvidence({kind:'reply'}),/工序/);
      await assert.rejects(()=>turn.read('record',[1]),/工序/);
      assert.throws(()=>turn.validate({tasks:[]}),/不接收/);
      return null;
    }
    if(turn.stage==='skeleton')return {tasks:[{id:'question',type:'issue',title:'反例能推翻什么？',summary:r.rows[0],refs:[0,2]}]};
    if(turn.stage==='fill'){
      await turn.read('record',[1]);
      const note={id:'note',type:'artifact',title:'反例笔记',summary:r.rows[1],refs:[1]};
      await assert.rejects(()=>turn.validate({facts:[{...note,taskId:'question',ownerRefs:[1]}],links:[]}),/任务归属/);
      return {facts:[{...note,parentId:'question'}],links:[{from:'note',to:'question',kind:'explains',basis:r.rows[1],refs:[1]}]};
    }
    return r.ask(turn);
  }});
  const state=r.store.read();
  assert.deepEqual(phases,['briefing','timeline','timeline','skeleton','fill','review']);
  assert.deepEqual(Object.values(state.objects).map(o=>o.type).sort(),['artifact','issue']);
  assert.equal(state.placements['node-note'].parentId,'node-question');
  assert.deepEqual(Object.values(state.relations).map(e=>e.kind),['explains']);
  assert.equal(job.status,'finished');
});

test('an experimental review prompt changes only the review instruction', async t=>{
  const r=rig();t.after(()=>r.store.close());
  const reviewInstruction='核对回执后再说明未决事项。';
  const job=await runFullBuild({...r,reviewInstruction,ask:turn=>{
    assert.equal(turn.instruction,turn.stage==='review'?reviewInstruction:instructions[turn.stage]);
    return r.ask(turn);
  }});
  assert.equal(job.status,'finished');
});
test('one reusable resource is findable from two branches without implying either branch used it',async t=>{
  const r=rig();t.after(()=>r.store.close());
  await runFullBuild({...r,ask:async turn=>{
    if(turn.stage==='skeleton')return {tasks:['a','b'].map(id=>({id,title:id,summary:id,refs:[0]}))};
    if(turn.stage!=='fill')return r.ask(turn);
    const fact={id:'guide',type:'artifact',title:'交接清单',summary:'讨论中提到的清单',refs:[0],parentId:'a'};
    for(const alsoUnder of [['a'],['nope'],['b','b'],'b']){
      await assert.rejects(()=>turn.validate({facts:[{...fact,alsoUnder}],links:[]}),/alsoUnder/);
    }
    return {facts:[{...fact,alsoUnder:['b']}],links:[]};
  }});
  const g=r.store.read();
  assert.deepEqual(Object.values(g.placements).filter(p=>p.objectId==='guide').map(p=>p.parentId).sort(),['node-a','node-b']);
  assert.deepEqual(Object.keys(g.relations),[]);
});
test('opening prompt is fixed across pages and resume; later instructions stay unchanged',async t=>{
  const r=rig();t.after(()=>r.store.close());const timelineInstruction='给接手者梳理工作脉络';
  let first=true;
  await assert.rejects(()=>runFullBuild({...r,timelineInstruction,ask:async turn=>{
    if(turn.stage==='briefing')return r.ask(turn);
    assert.equal(turn.instruction,timelineInstruction);if(!first)throw Error('pause');first=false;return r.ask(turn);
  }}),/pause/);
  await assert.rejects(()=>runFullBuild({...r,ask:()=>assert.fail('must not dispatch')}),/开场提示不可改变/);
  const job=await runFullBuild({...r,timelineInstruction,ask:turn=>{
    assert.equal(turn.instruction,turn.stage==='timeline'?timelineInstruction:instructions[turn.stage]);return r.ask(turn);
  }});
  assert.equal(job.status,'finished');
});
test('resuming a fill experiment preserves its instruction and rejects a switch before dispatch',async t=>{
  const r=rig();t.after(()=>r.store.close());
  const fillInstruction='先辨认执行身份，再核对归属。';
  await assert.rejects(()=>runFullBuild({...r,fillInstruction,ask:turn=>{
    assert.equal(turn.instruction,turn.stage==='fill'?fillInstruction:instructions[turn.stage]);
    if(turn.stage==='fill')throw Error('stop during fill');
    return r.ask(turn);
  }}),/stop during fill/);
  await assert.rejects(()=>runFullBuild({...r,ask:()=>assert.fail('must not dispatch')}),/恢复时填充提示不可改变/);
  assert.equal(r.store.read().sources.test.cursor,-1);
  const job=await runFullBuild({...r,fillInstruction,ask:turn=>{
    assert.equal(turn.instruction,turn.stage==='fill'?fillInstruction:instructions[turn.stage]);
    return r.ask(turn);
  }});
  assert.equal(job.status,'finished');
});
test('cannot resume unfinished work with changed or missing handbook identity',async t=>{
  const r=rig();t.after(()=>r.store.close());
  await assert.rejects(()=>runFullBuild({...r,ask:turn=>{
    if(turn.stage==='skeleton')throw Error('interrupt');return r.ask(turn);
  }}),/interrupt/);
  const db=r.store.db, row=db.prepare('SELECT json FROM full_build_work WHERE source=?').get(r.sourceId);
  const saved=JSON.parse(row.json);
  assert.match(saved.handbookHash,/^[0-9a-f]{64}$/);
  for(const handbookHash of ['other',undefined]){
    db.prepare('UPDATE full_build_work SET json=? WHERE source=?').run(JSON.stringify({...saved,handbookHash}),r.sourceId);
    await assert.rejects(()=>runFullBuild({...r,ask:()=>assert.fail('must not send materials')}),/建模手册版本/);
    assert.equal(r.store.read().sources.test.cursor,-1);
  }
});
test('layered review checkpoints a validated edit privately and resumes only the remaining task',async t=>{
  const r=rig();t.after(()=>r.store.close());
  let first=0,last=0;
  const ask=async turn=>{
    if(turn.stage!=='review')return r.ask(turn);
    if(turn.instruction===reviewLayers[0]){
      first++;
      await turn.read('record',[1]);
      return {...await r.ask(turn),facts:[{...turn.input.graph.facts[0],summary:'已归档的记录'}],
        revisions:[{target:'f',reason:'补读回执',refs:[1]}]};
    }
    assert.equal(turn.instruction,reviewLayers[1]);
    assert.equal(turn.input.graph.facts[0].summary,'已归档的记录');
    if(!last++)throw Error('stop before final verification');
    for(let i=0;i<23;i++)await turn.read('record',[1]);
    await assert.rejects(()=>turn.read('record',[1]),/预算/);
    return r.ask(turn);
  };
  await assert.rejects(()=>runFullBuild({...r,ask,layeredReview:true}),/stop before/);
  assert.deepEqual([r.store.read().revision,r.store.read().sources.test.cursor],[1,-1]);
  assert.deepEqual(r.store.read().objects,{});
  await assert.rejects(()=>runFullBuild({...r,ask}),/方案不可改变/);
  const job=await runFullBuild({...r,ask,layeredReview:true});
  assert.deepEqual([first,last,job.reviewReads,r.store.read().revision],[1,2,24,2]);
  assert.equal(r.store.read().objects.f.fields.summary,'已归档的记录');
});
test('fixed prefix, resumable timeline and skeleton; one final Kit commit and no duplicate', async t => {
  const r = rig(); t.after(() => r.store.close());
  let stopped = false;
  await assert.rejects(() => runFullBuild({...r, ask: async turn => {
    if (!stopped && turn.stage === 'skeleton') { stopped = true; throw Error('interrupted'); }
    return r.ask(turn);
  }}), /interrupted/);
  assert.equal(r.store.read().revision,1);
  r.rows.push('不可见未来记录');
  const result = await runFullBuild(r);
  assert.deepEqual(r.calls,['briefing','timeline','timeline','skeleton','fill','review']);
  assert.equal(result.status,'finished');
  assert.equal(r.store.read().sources.test.cursor,2);
  assert.equal(r.store.read().objects.f.evidence[0].seq,1);
  assert.equal(r.store.read().revision,2);
  await runFullBuild({...r,ask:()=>assert.fail('completed work must not dispatch')});
  assert.equal(r.store.read().revision,2);
});
test('missing skeleton, unissued evidence and source rewrite cannot advance', async t => {
  const r = rig(); t.after(() => r.store.close());
  await assert.rejects(() => runFullBuild({...r,ask: turn =>
    turn.stage === 'skeleton' ? {} : r.ask(turn)}), /tasks/);
  await assert.rejects(() => runFullBuild({...r,ask: turn =>
    turn.stage === 'fill' ? {facts:[{id:'f',title:'假的',type:'event',summary:'无据',taskId:'t',refs:[1],ownerRefs:[0]}],links:[]} : r.ask(turn)}), /未发放/);
  r.target.fingerprint = 'rewritten';
  await assert.rejects(() => runFullBuild({...r,ask:()=>assert.fail('rewrite must fail before dispatch')}));
  assert.equal(r.store.read().revision,1);
});
test('explicit no-material decision needs no fabricated object; concurrent edits are not overwritten', async t => {
  const r = rig(); t.after(() => r.store.close());
  await assert.rejects(() => runFullBuild({...r,ask: async turn => {
    if (turn.stage === 'skeleton') {
      r.store.commit({expectedRevision:1,operations:[{type:'object.create',object:{id:'human',title:'人工',type:'task'}}]});
      return {tasks:[],reason:'只有寒暄'};
    }
    return r.ask(turn);
  }}), /conflict|版本|state changed/);
  assert.equal(r.store.read().sources.test.cursor,-1);
  const empty = rig(); t.after(() => empty.store.close());
  const result=await runFullBuild({...empty,ask:turn => turn.stage==='skeleton' ? {tasks:[],reason:'无需沉淀'} : empty.ask(turn)});
  assert.equal(result.status,'finished');
  assert.deepEqual(empty.store.read().objects,{});
  assert.ok(!empty.calls.includes('fill'));
});

test('reopen clone after a lost Kit acknowledgement without repeating review or commit', async t => {
  const dir=mkdtempSync(join(tmpdir(),'full-build-test-')),file=join(dir,'work.sqlite');
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const r=rig(file), commit=r.store.applyBatch.bind(r.store);
  r.store.applyBatch=input=>{commit(input);throw Error('lost acknowledgement');};
  try {
    await assert.rejects(()=>runFullBuild(r),/lost acknowledgement/);
    assert.equal(r.store.read().revision,2);
  } finally {r.store.close();}
  const store=new CognitiveStore(file);t.after(()=>store.close());
  const events=[];
  const result=await runFullBuild({...r,store,onEvent:e=>events.push(e),ask:()=>assert.fail('saved review should be replayed')});
  assert.equal(result.status,'finished');assert.equal(store.read().revision,2);
  const released=events.filter(e=>e.event==='execution-receipt'&&e.kind==='published');
  assert.deepEqual(released.map(({revision,replayed})=>({revision,replayed})),[{revision:2,replayed:true}]);
});

test('review may correct the skeleton, facts and ownership together before first publication', async t=>{
  const r=rig();t.after(()=>r.store.close());
  const result=await runFullBuild({...r,ask:async turn=>{
    if(turn.stage!=='review')return r.ask(turn);
    assert.equal(r.store.read().revision,1);
    const {facts,tasks}=turn.input.graph;
    return {note:'按证据修正归属',tasks:[{...tasks[0],id:'replacement'}],
      revisions:['t','replacement','f'].map(target=>({target,reason:'材料澄清了任务边界及产物归属',refs:[0]})),
      facts:[{...facts[0],taskId:'replacement'}],links:[],remove:['t']};
  }});
  assert.equal(result.status,'finished');
  const s=r.store.read();assert.ok(!s.objects.t);
  assert.equal(s.placements['node-f'].parentId,'node-replacement');
  assert.equal(Object.values(s.relations)[0].to,'replacement');
});

test('later evidence can split a skeleton during fill; review sees the new owners after a restart',async t=>{
  const r=rig();t.after(()=>r.store.close());
  r.rows[1]='回执：产物来自单独验收任务，而不是需求整理。';
  const reasons=['t','acceptance'].map(target=>({target,reason:'回执区分了需求整理和单独验收',refs:[1]}));
  await assert.rejects(()=>runFullBuild({...r,ask:async turn=>{
    if(turn.stage==='review')throw Error('restart at review');
    const v=await r.ask(turn);
    if(turn.stage!=='fill')return v;
    const tasks=[{...turn.input.skeleton.tasks[0],title:'需求整理',refs:[0,1]},
      {id:'acceptance',title:'单独验收',summary:'按回执确认产物',refs:[1]}];
    return {...v,tasks,revisions:reasons,facts:[{...v.facts[0],taskId:'acceptance'}]};
  }}),/restart at review/);
  assert.deepEqual(r.store.read().objects,{});
  const result=await runFullBuild({...r,ask:turn=>{
    assert.equal(turn.stage,'review');
    assert.deepEqual(turn.input.graph.tasks.map(t=>t.id),['t','acceptance']);
    return r.ask(turn);
  }});
  assert.equal(r.store.read().placements['node-f'].parentId,'node-acceptance');
  assert.deepEqual(result.revisions.map(({stage,target,reason,refs})=>({stage,target,reason,refs})),
    reasons.map(v=>({stage:'fill',...v})));
  assert.equal(result.revisions[0].before.title,'任务');
  assert.equal(result.revisions[0].after.title,'需求整理');
});

test('reject ungrounded revisions, stale targets and broken ownership without changing the checkpoint',async t=>{
  const r=rig();t.after(()=>r.store.close());
  const result=await runFullBuild({...r,ask:async turn=>{
    if(turn.stage==='fill'){
      const tasks=[{...turn.input.skeleton.tasks[0],summary:'目标已厘清',refs:[0]}];
      const change={tasks,facts:[],links:[]},revision={target:'t',reason:'用户澄清目标',refs:[0]};
      const check=async v=>turn.validate(v);
      await assert.rejects(()=>check(change),/修订/);
      await assert.rejects(()=>check({...change,revisions:[{...revision,reason:' '}]}),/理由/);
      await assert.rejects(()=>check({...change,revisions:[{...revision,refs:[1]}]}),/未发放/);
      await assert.rejects(()=>check({...change,revisions:[{...revision,refs:[2]}]}),/修订依据/);
      await assert.rejects(()=>check({...change,revisions:[{...revision,target:'elsewhere'}]}),/修订/);
    }
    if(turn.stage==='review'){
      const drop={tasks:[],facts:[],links:[],note:'删除误建任务',remove:['t']};
      await assert.rejects(async()=>turn.validate(drop),/修订/);
      await assert.rejects(async()=>turn.validate({...drop,revisions:[{target:'t',reason:'误建',refs:[1]}]}),/任务归属/);
      const f={...turn.input.graph.facts[0],ownerRefs:[2]};
      await assert.rejects(async()=>turn.validate({...drop,remove:[],facts:[f],revisions:[{target:'f',reason:'调整归属依据',refs:[1]}]}),/修订依据/);
      assert.equal(r.store.read().revision,1);
    }
    return r.ask(turn);
  }});
  assert.deepEqual(result.revisions,[]);
  assert.equal(r.store.read().placements['node-f'].parentId,'node-t');
});

test('a type used as certainty is rejected during fill and can be repaired without publishing', async t=>{
  const r=rig();t.after(()=>r.store.close());
  const result=await runFullBuild({...r,ask:async turn=>{
    const v=await r.ask(turn);
    if(turn.stage==='fill'){
      const invalid=structuredClone(v);invalid.facts[0].certainty='constraint';
      await assert.rejects(()=>turn.validate(invalid),/certainty/);
      assert.equal(r.store.read().sources.test.cursor,-1);
      await turn.validate(v);
    }
    return v;
  }});
  assert.equal(result.status,'finished');
});

test('reject a task measurement while its skeleton is still editable',async t=>{
  const r=rig();t.after(()=>r.store.close());r.rows[2]='本轮磁盘为 18 GB';
  const job=await runFullBuild({...r,ask:async turn=>{
    if(turn.stage!=='skeleton')return r.ask(turn);
    const bad={tasks:[{id:'t',title:'旧轮执行',summary:'磁盘为 18 GB',refs:[0,2]}]};
    await assert.rejects(async()=>turn.validate(bad),/当前轮次/);
    assert.equal(r.store.read().sources.test.cursor,-1);
    return {tasks:[{...bad.tasks[0],summary:'磁盘容量待核验'}]};
  }});
  assert.equal(job.status,'finished');
});

test('one rejected draft reports independent mistakes, survives interruption, and accepts a local patch',async t=>{
  const r=rig();t.after(()=>r.store.close());
  const anchor={id:'q',type:'issue',title:'疑问',summary:'原问题',refs:[0]};
  const propose=(id,type,extra)=>({id,type,title:id,summary:id,refs:[1],parentId:'q',...extra});
  const config=propose('cfg','configuration',{certainty:'requirement'});
  const run=propose('exec','run',{});
  const bad={...run,taskId:'q',ownerRefs:[1]};delete bad.parentId;
  const edge={from:'exec',kind:'uses_config',to:'cfg',basis:'只有要求',refs:[1]};
  await assert.rejects(()=>runFullBuild({...r,ask:async turn=>{
    if(turn.stage==='skeleton')return {tasks:[anchor]};
    if(turn.stage!=='fill')return r.ask(turn);
    await turn.read('record',[1]);
    await assert.rejects(()=>turn.validate({facts:[bad,config],links:[edge]}),e=>{
      assert.match(e.message,/exec.*taskId.*q.*issue/s);
      assert.match(e.message,/uses_config.*cfg.*requirement/s);
      return true;
    });
    throw Error('interrupt after rejected draft');
  }}),/interrupt after rejected draft/);
  assert.deepEqual(r.store.read().objects,{});
  const job=await runFullBuild({...r,ask:async turn=>{
    if(turn.stage!=='fill')return r.ask(turn);
    assert.equal(turn.input.repair.issues.length,2);
    const v=turn.repair({facts:[run],discardLinks:[{from:'exec',kind:'uses_config',to:'cfg'}]});
    assert.equal(v.facts.length,2);
    return v;
  }});
  assert.equal(job.status,'finished');assert.equal(r.store.read().sources.test.cursor,2);
  assert.equal(r.store.read().objects.cfg.certainty,'requirement');
  assert.equal(Object.keys(r.store.read().relations).length,0);
});

test('ownership admission preserves unresolved navigation and independently proven links',async t=>{
  const r=rig();t.after(()=>r.store.close());
  r.rows[1]='东厅 E7 属于新导览试点；同名配置另有一条无标签回执，归属未知。';
  const fact={id:'echo',title:'无标签回执',type:'observation',summary:'归属未知',parentId:'t',refs:[1]};
  const edge={from:'echo',to:'t',kind:'belongs_to',basis:'仍需核对是否相关',refs:[1]};
  const {parentId,...confirmed}=fact;
  const job=await runFullBuild({...r,ownershipPolicy:'explicit',ask:async turn=>{
    if(turn.stage!=='fill')return r.ask(turn);
    await turn.read('record',[1]);
    await assert.rejects(()=>turn.validate({facts:[fact],links:[edge]}),/须明确确认归属/);
    await assert.rejects(()=>turn.validate({facts:[{...fact,ownership:'pending'}],links:[{...edge,ownership:'confirmed'}]}),/归属待核/);
    await assert.rejects(()=>turn.validate({facts:[{...confirmed,taskId:parentId,ownerRefs:[1]}]}),/确认归属须同时提交/);
    return {facts:[{...fact,ownership:'pending'},{
      ...confirmed,id:'named',title:'东厅 E7 回执',summary:'来自东厅 E7',
      ownership:'confirmed',taskId:'t',ownerRefs:[1],ownerBasis:'回执明确标注来源为东厅 E7',
    }]};
  }});
  const state=r.store.read();
  assert.equal(job.revision,2);
  assert.equal(state.placements['node-echo'].parentId,'node-t');
  assert.deepEqual(state.objects.echo.fields.verification,{status:'pending',items:['业务归属尚未确认']});
  assert.deepEqual(Object.values(state.relations).map(({from,to,kind})=>[from,to,kind]),[['named','t','belongs_to']]);
});

test('ground a timeline clue in the delivered words; look up a user part without exposing adjacent records',async t=>{
  const r=rig();t.after(()=>r.store.close());
  await runFullBuild({...r,ask:async turn=>{
    if(turn.stage==='timeline'){
      const {items:[u]}=await turn.readUsers(1);
      await assert.rejects(async()=>turn.validate({items:[{title:'读到这里',refs:[u.seq],quote:'不存在的原话'}]}),/原话/);
      await assert.rejects(async()=>turn.validate({items:[{title:'A',refs:[u.seq],quote:'abc'},{title:'B',refs:[u.seq],quote:'def'}]}),
        e=>e.message.includes('items[0]')&&e.message.includes('items[1]')&&!e.message.includes('abc'));
      return {items:[{title:u.text,refs:[u.seq],quote:u.text}]};
    }
    if(turn.stage==='skeleton'){
      assert.equal((await turn.lookup({section:'user',seq:0})).text,r.rows[0]);
      await assert.rejects(()=>turn.lookup({section:'user',seq:1}),/用户/);
      assert.equal((await turn.lookup({section:'timeline',offset:0,limit:1})).next,1);
    }
    return r.ask(turn);
  }});
});
test('search dispatch is gated by stage and the persisted list of completed user reads',async t=>{
  const r=rig();t.after(()=>r.store.close());const found={items:[{seq:2,part:0}],next:null};
  r.sources.findUserParts=async (source,seqs,{query},{target})=>{
    assert.equal(query,'再次');assert.equal(target.cursor,2);assert.deepEqual(seqs,[0,2]);return found;
  };
  await runFullBuild({...r,ask:async turn=>{
    const search=()=>turn.lookup({section:'find-user',query:'再次'});
    if(['briefing','timeline'].includes(turn.stage))await assert.rejects(search,/工序/);
    else assert.deepEqual(await search(),found);
    return r.ask(turn);
  }});
});
