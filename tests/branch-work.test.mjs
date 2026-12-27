import test from 'node:test';
import assert from 'node:assert/strict';
import {CognitiveStore} from '../src/store.mjs';
import {runFullBuild} from '../src/full-build.mjs';
import {makeOrders,openLedger} from '../src/branch-work.mjs';
import {windowCandidates} from '../src/branch-candidates.mjs';

const rows=['给图书馆编目','生成馆藏.csv','展览能借用这份清单吗','回到编目，之前的清单还能用吗','首次读取 profile.ini，容量 5','另一次读取 profile.ini，容量 8'];
const tasks=[{id:'a',title:'编目',summary:'馆藏',refs:[0,3]},{id:'b',title:'展览',summary:'借用？',refs:[2]}];
const list={id:'list',parentId:'a',title:'馆藏.csv',type:'artifact',summary:'馆藏清单',refs:[1]};
const review={note:'保留',tasks:[],facts:[],links:[],remove:[]};
const a={branchId:'a',refs:[3],question:'返回哪里，版本如何区分？'};
const b={branchId:'b',refs:[2],question:'可否复用？'};
function rig(t,{replies=false}={}){
  const store=new CognitiveStore(':memory:');t.after(()=>store.close());
  store.commit({expectedRevision:0,operations:[{type:'source.add',primary:true,source:{kind:'dsh',id:'s',title:'图书馆',locator:'fixture'}}]});
  const target={fingerprint:'fixed',cursor:replies?8:5};
  const sources={tail:async()=>({...target}),validate:async(s,n,h)=>assert.equal(h,target.fingerprint),
    fullUserPage:async(s,{seq,part},limit)=>limit===1?
      {items:[{seq,part,text:rows[seq],complete:seq!==3||part>0}]}:
      {next:{seq:target.cursor+1,part:0},done:true,items:[0,2,3].map(seq=>({seq,text:rows[seq],part:0,complete:true})),
        directory:[...([1,4,5].map(seq=>({seq,type:'tool-result'}))),...(replies?[6,7,8].map(seq=>({seq,type:'assistant'})):[])]},
    replyExcerpt:async (s,seq)=>({seq,text:'unsigned receipt'}),
    evidence:async(s,seq)=>({seq,text:rows[seq]}),
    findUserParts:async()=>({items:[{seq:3,part:1}],next:null})};
  const run=(handlers={},mode='split',options={})=>runFullBuild({store,sources,sourceId:'s',branchMode:mode,...options,ask:async turn=>{
    if(handlers[turn.stage])return handlers[turn.stage](turn);
    switch(turn.stage){
      case 'briefing':return null;
      case 'timeline':return {items:(await turn.readUsers(8)).items.map(i=>({title:i.text,refs:[i.seq]}))};
      case 'skeleton':return {tasks};
      case 'fill':await turn.read('record',[1]);return {facts:[list],links:[]};
      case 'plan':return {orders:[a]};
      case 'locate':return {candidates:['user:3:0']};
      case 'review':return review;
      default:assert.fail(turn.stage);
    }
  }});
  const orders=()=>JSON.parse(store.db.prepare('select json from full_branch_work').get().json);
  return {store,run,orders,target,sources};
}
const user=(turn,seq,part=0)=>turn.lookup({section:'user',seq,part});
const unchanged={note:'未知',support:[],missing:'仍待核实'};
test('no forced investigations and no receipt for an unchanged branch',async t=>{
  const empty=rig(t);assert.deepEqual((await empty.run({plan:()=>({orders:[]})})).orders,[]);
  const r=rig(t),job=await r.run({answer:()=>unchanged});
  assert.deepEqual(job.orders[0].receipt,{state:'unchanged'});assert.equal(job.orders[0].judgment.status,'unchecked');
  assert.equal(r.store.read().revision,2);
});
test('candidate windows cannot cross another user message, source snapshot or scan limit',()=>{
  const order={refs:[100,200,300],candidates:['user:10:0','reply:12'],pool:{'user:10:0':{seq:10,kind:'user'}}};
  const job={userSeqs:[10,13,100,200,300],target:{cursor:302},directory:[
    {seq:11,type:'tool-call'},{seq:12,type:'assistant'},{seq:14,type:'tool-result'},
    {seq:149,type:'assistant'},{seq:220,type:'tool-result'},
    {seq:301,type:'assistant'},{seq:303,type:'tool-result'},
  ]};
  assert.deepEqual(windowCandidates(order,job).map(x=>x.address),['record:220','reply:301']);
  job.directory.push({seq:304,type:'assistant'});
  job.target.cursor=304;
  assert.deepEqual(windowCandidates(order,job).map(x=>x.address),['record:220','reply:301','record:303']);
});
test('bounded window candidates grant addresses, not evidence, across restart',async t=>{
  const baseline=rig(t,{replies:true});
  await baseline.run({answer:async turn=>{
    await assert.rejects(turn.read('reply',[6]),/候选/);
    return unchanged;
  }});
  const r=rig(t,{replies:true}),events=[];
  const options={candidatePolicy:'source-window',onEvent:e=>{if(e.event==='execution-receipt')events.push(e);}};
  await assert.rejects(r.run({answer:async turn=>{
    assert.deepEqual(turn.input.suggested,[{address:'record:4',afterUser:3},{address:'reply:6',afterUser:3}]);
    assert.deepEqual(turn.input.candidates,['user:3:0','record:4','reply:6']);
    await assert.rejects(turn.validate({...unchanged,support:['reply:6']}),/精确/);
    await assert.rejects(turn.read('reply',[7]),/候选/);
    await assert.rejects(turn.listEvidence({kind:'reply'}),/已进入作答/);
    await turn.read('reply',[6]);
    throw Error('interrupted');
  }},'split',options),/interrupted/);
  assert.equal(r.store.read().revision,1);
  await assert.rejects(r.run(),/策略不可改变/);
  const job=await r.run({answer:async turn=>{
    assert.deepEqual(turn.input.candidates,['user:3:0','record:4','reply:6']);
    assert.equal(turn.input.reads[0].address,'reply:6');
    await turn.read('record',[4]);
    return {...unchanged,support:['reply:6','record:4']};
  }},'split',options);
  assert.equal(job.revision,2);
  assert.equal(new Set(events.map(e=>e.runId)).size,1);
  assert.equal(events.filter(e=>e.kind==='checkpoint'&&e.revision===2).length,1);
  assert.ok(events.some(e=>e.kind==='admission-rejected'&&e.stage==='answer'));
  assert.ok(events.some(e=>e.kind==='evidence-read'&&e.address==='record:4'&&e.ok));
  assert.ok(!JSON.stringify(events).includes('unsigned receipt'));
});
test('typed hits, unread and neighbouring parts, wrong branch, interruption and protocol pin',async t=>{
  const r=rig(t);
  await assert.rejects(r.run({plan:()=>({orders:[{...a,refs:[2]}]})}),/本分支/);
  await assert.rejects(r.run({locate:async turn=>{
    await turn.lookup({section:'find-user',query:'清单'});
    await assert.rejects(user(turn,3),/作答/);
    return {candidates:['user:3:1']};
  },answer:async turn=>{
    await assert.rejects(user(turn,3),/候选/);
    await assert.rejects(turn.validate({...unchanged,support:['user:3:1']}),/精确/);
    await user(turn,3,1);throw Error('interrupted');
  }}),/interrupted/);
  assert.equal(r.store.read().revision,1);assert.equal(r.orders()[0].reads.length,1);
  await assert.rejects(r.run({},'direct'),/协议/);
  const job=await r.run({answer:async turn=>{
    assert.equal(turn.input.reads[0].address,'user:3:1');
    await assert.rejects(turn.validate({...unchanged,support:['user:3:0']}),/精确/);
    await assert.rejects(turn.validate({...unchanged,support:['user:3:1'],facts:[{...list,id:'new',refs:[3],parentId:'b'}]}),/无关分支/);
    return unchanged;
  }});
  assert.equal(job.orders[0].judgment.status,'insufficient');assert.equal(job.orders[0].rejections.length,3);
});
test('source rewrite, lost read, stale writer and protected human changes stop the branch',async t=>{
  const r=rig(t);
  await assert.rejects(r.run({answer:async turn=>{r.sources.fullUserPage=async()=>{throw Error('offline')};await user(turn,3);}}),/offline/);
  assert.equal(r.orders()[0].reads[0].ok,false);
  const j=JSON.parse(r.store.db.prepare('select json from full_build_work').get().json);
  const first=openLedger(r.store.db,j),other=openLedger(r.store.db,j);
  first.persist();assert.throws(()=>other.persist(),/并发/);
  r.target.fingerprint='moved';await assert.rejects(r.run(),/fixed/);r.target.fingerprint='fixed';
  r.store.commit({expectedRevision:1,operations:[{type:'object.create',object:{type:'task',title:'手工',id:'human'}}]});
  await assert.rejects(r.run(),/冲突/);assert.equal(r.store.read().objects.human.title,'手工');
});
test('synthetic A → B → A: reuse via placement, distinct observed versions, one commit after lost acknowledgement',async t=>{
  const r=rig(t),apply=r.store.applyBatch.bind(r.store);
  r.store.applyBatch=opts=>{apply(opts);throw Error('lost receipt')};
  await assert.rejects(r.run({
    plan:()=>({orders:[b,a]}),
    locate:async turn=>{
      if(turn.input.branch.id==='b')return {candidates:['user:2:0']};
      await turn.listEvidence({kind:'record'});
      return {candidates:['user:3:0','record:4','record:5']};
    },
    answer:async turn=>{
      if(turn.input.branch.id==='b'){
        await user(turn,2);
        return {note:'可查，尚未借用',support:['user:2:0'],facts:[{...list,alsoUnder:['b']}],revisions:[{target:'list',reason:'便于借阅',refs:[2]}]};
      }
      await assert.rejects(turn.validate({...unchanged,support:['user:2:0']}),/精确/);
      await assert.rejects(turn.read('reply',[4]),/候选/);
      await user(turn,3);await user(turn,3,1);
      const configs=await turn.read('record',[4,5]);
      return {note:'回访编目，两次读取不同',support:['user:3:0','record:4','record:5'],
        facts:[{id:'back',parentId:'a',title:'重访',type:'issue',summary:'询问能否复用',refs:[3],certainty:'unresolved'},
          ...configs.map(({seq,text})=>({id:'cfg'+seq,title:'profile.ini',type:'configuration',summary:text,parentId:'a',refs:[seq],certainty:'observation'}))]};
    }
  }),/lost receipt/);
  assert.equal(r.orders()[0].receipt.state,'accepted');
  r.store.applyBatch=apply;const j=await r.run(),s=r.store.read();
  assert.equal(j.orders.length,2);assert.ok(j.orders.every(o=>o.receipt.revision===2));
  assert.equal(j.orders[0].draft.changes[0].action,'入口');
  assert.equal(Object.values(s.placements).filter(p=>p.objectId==='list').length,2);
  assert.deepEqual(s.relations,{});assert.equal(s.objects.back.certainty,'unresolved');
  assert.notEqual(s.objects.cfg4.fields.summary,s.objects.cfg5.fields.summary);
  assert.equal((await r.run()).revision,2);assert.equal(r.store.read().revision,2);
});
test('review removal never reports a superseded suggestion as committed',async t=>{
  const r=rig(t);
  const j=await r.run({answer:async turn=>{await user(turn,3);return {note:'复用？',support:['user:3:0'],facts:[{...list,id:'other',refs:[3]}]}},
    review:()=>({...review,remove:['other'],revisions:[{target:'other',reason:'重复',refs:[3]}]})});
  assert.deepEqual(j.orders[0].receipt,{state:'superseded'});
});

test('native branch answer resumes the bound identity after a lost turn and keeps exact receipts',async t=>{
  const {runNativeFullBuild}=await import('../src/full-build-agent.mjs');
  const r=rig(t),calls=[],ids=[];
  let interrupted=false;
  function open(opts){
    const sid=opts.resumeSessionId??opts.sessionId;
    ids.push(sid);
    const tools=new Map(),hooks=new Map();
    opts.setup({systemPrompt:{section(){}},tools:{restrict(){},register:v=>tools.set(v.name,v)},on:(event,f)=>hooks.set(event,f)});
    let msg;
    const emit=(type,data)=>hooks.get('session/event')({id:sid},{type,data});
    return {dispose(){},agent:{followup:m=>{msg=JSON.parse(m.content[0].text);},async whenIdle(){
      calls.push(msg.stage);
      const save=value=>tools.get('full_save').execute(value,{concludeTurn(){}});
      if(msg.stage==='briefing')emit('assistant/message',{message:{content:[{type:'text',text:'好'}]},stream:[{type:'chunk',chunk:{type:'finish',reason:{kind:'stop'}}}]});
      if(msg.stage==='timeline'){await tools.get('full_read_users').execute({limit:8});await save({items:[]});}
      if(msg.stage==='skeleton')await save({tasks});
      if(msg.stage==='fill')await save({facts:[],links:[]});
      if(msg.stage==='plan')await save({orders:[a]});
      if(msg.stage==='locate')await save({candidates:['user:3:0']});
      if(msg.stage==='answer'){
        if(!interrupted){
          interrupted=true;
          await tools.get('full_lookup').execute({section:'user',seq:3,part:0});
          throw Error('transport interrupted');
        }
        assert.ok(opts.resumeSessionId);
        assert.deepEqual(msg.input.reads.map(r=>r.address),['user:3:0']);
        await save({note:'回访',support:['user:3:0']});
      }
      if(msg.stage==='review')await save(review);
      emit('turn/end',{reason:{kind:'completed'}});
    }}};
  }
  const ctx={sessionPersistence:{stat:async()=>null},agents:{create:open,resume:open}};
  // Disable conservative delivery here to keep verifying the checkpoint/resume path.
  const run=()=>runNativeFullBuild(ctx,{store:r.store,sourceId:'s',sources:r.sources,model:{},branchMode:'split',createUserMessage:x=>x,allowFallback:false});
  await assert.rejects(run(),/transport interrupted/);assert.equal(r.store.read().revision,1);
  const job=await run();assert.equal(job.revision,2);assert.equal(job.orders[0].reads.length,1);
  assert.deepEqual(calls.slice(-4),['locate','answer','answer','review']);assert.equal(ids.length,2);assert.equal(ids[0],ids[1]);
});

test('an extended judgment retains its graph patch, over-limit errors identify the specific field',async t=>{
  const r=rig(t);
  const j=await r.run({answer:async turn=>{
    await user(turn,3);
    const value={note:'说明'.repeat(550),support:['user:3:0'],facts:[{...list,id:'revisit',refs:[3]}]};
    await assert.rejects(turn.validate({...value,note:'x'.repeat(2401)}),/note.*2400/);
    await assert.rejects(turn.validate({...value,support:null}),/support/);
    return value;
  }});
  assert.equal(j.orders[0].judgment.note.length,1100);
  assert.deepEqual(j.orders[0].receipt.kept,['revisit']);
});

test('locate fuse delivers empty candidates through the same gate and still commits', async t => {
  const r = rig(t), events = [];
  const job = await r.run({
    locate: turn => turn.fallback({ rule: 'invalid-draft', attempts: 2, reason: '重复拒稿' }),
    answer: () => unchanged,
  }, 'split', { onEvent: e => events.push(e) });
  assert.equal(r.store.read().revision, 2);
  assert.equal(job.status, 'finished');
  assert.ok(events.some(e => e.event === 'fallback-delivery' && e.stage === 'locate'));
  assert.equal(job.partialDelivery?.length, 1);
  const order = r.orders()[0];
  assert.deepEqual(order.candidates, []);
  assert.equal(order.status, 'done');
});
