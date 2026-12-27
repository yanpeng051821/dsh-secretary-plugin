import assert from 'node:assert/strict';
import test from 'node:test';
import {checkDraftBindings} from '../src/full-build-repair.mjs';
import {decision,packets} from '../src/full-build-batches.mjs';
import {makeOrders} from '../src/branch-work.mjs';
import {openFullAgent,repairAllowance,toolJsonRetries} from '../src/full-build-agent.mjs';

// Rejections must name the cause and the rows; no rejected shape may become admissible.
const tasks=[{id:'load',title:'长稳',summary:'压测',refs:[1]},{id:'notes',title:'笔记',summary:'概念',refs:[3]}];
const fact=(id,extra)=>({id,title:id,summary:id,refs:[1],type:'observation',...extra});
const issued=new Set([1,2,3]);
const rejection=draft=>{
  try{checkDraftBindings({tasks,facts:[],links:[],...draft},issued);}
  catch(e){return e;}
  assert.fail('draft must be rejected');
};

test('binding rejections group one cause per line and still name every row',()=>{
  const e=rejection({facts:[fact('a',{taskId:'load'}),fact('b',{taskId:'notes'}),fact('c',{taskId:'load',ownerRefs:[9]})]});
  assert.equal(e.details.rule,'draft-bindings');
  assert.deepEqual(e.details.issues.map(i=>[i.target,i.cause]),[['a','owner-refs-missing'],['b','owner-refs-missing'],['c','owner-refs-unissued']]);
  const lines=e.message.split('\n');
  assert.equal(lines.filter(l=>l.includes('缺 ownerRefs')).length,1);
  assert.match(e.message,/涉及 2 行：a.ownerRefs、b.ownerRefs/);
  assert.match(e.message,/c.ownerRefs（9）/);
  assert.match(e.message,/把 taskId 改名为 parentId/);
});

test('placement rejections separate a missing entry, an unknown entry and ownership fields on a reading entry',()=>{
  const e=rejection({facts:[fact('none',{ownerRefs:[1],ownerBasis:'原话'}),fact('typo',{parentId:'lod'}),fact('mixed',{parentId:'load',ownerRefs:[1]})]});
  assert.deepEqual(e.details.issues.map(i=>[i.target,i.cause,i.rule]),
    [['none','entry-missing','placement'],['typo','entry-unknown','placement'],['mixed','placement-owner','placement']]);
  assert.match(e.message,/既无 parentId 也无 taskId/);
  assert.match(e.message,/typo.parentId（lod）/);
  assert.match(e.message,/可用骨架入口：load、notes/);
  assert.match(e.message,/parentId 只表示阅读位置/);
});

test('valid ownership and reading placement remain admissible after the message change',()=>{
  checkDraftBindings({tasks,facts:[fact('own',{taskId:'load',ownerRefs:[2],ownerBasis:'用户指明'}),fact('read',{parentId:'notes',alsoUnder:['load']})],links:[]},issued);
  assert.throws(()=>checkDraftBindings({tasks,facts:[fact('x',{taskId:'load',ownerRefs:[2],ownerBasis:'用户指明'})],links:[]},issued,'explicit'),
    e=>e.details.issues.some(i=>i.rule==='ownership-state'));
});

test('batch decisions record a few contradictions as pending and ask again for many',()=>{
  const graph={tasks:[{id:'draw',title:'练习',summary:'学习素描',refs:[0]}]};
  const seq={kind:'user',entries:[[[1],'问题'],[[4],'回访'],[[6],'补充']],ranges:[[1,6]],focus:[[1,'问题'],[6,'补充']]};
  const [packet]=packets(seq,graph,'reconcile-once');
  const take=x=>decision(packet,{note:'本批',...x},[1,4,6]);
  const d=take({episodes:[{parentId:'draw',title:'回访',refs:[4,5,6]}],skip:[{seq:4,reason:'无新增'}],defer:[{seq:1,question:'哪一版'}]});
  // #4 has two destinations: it stays pending and never enters the map. #5 is not a user turn here.
  assert.deepEqual(d.episodes,[{title:'回访',parentId:'draw',refs:[6]}]);
  assert.deepEqual(d.decisions,[{seq:1,state:'defer',question:'哪一版'},{seq:6,state:'keep',parentId:'draw'}]);
  assert.deepEqual(d.conflicts.map(c=>[c.seq,c.cause]),[[4,'conflict'],[5,'outside-batch']]);
  // An episode emptied by contradictions, or more than the tolerated number, is asked again with every place named.
  assert.throws(()=>take({episodes:[{parentId:'draw',title:'回访',refs:[4,6]},{parentId:'draw',title:'再访',refs:[6]}],skip:[{seq:4,reason:'无新增'}]}),
    /#4（episodes「回访」、skip）；#6（episodes「回访」、episodes「再访」）/);
  const skip=take({skip:[{seq:4,reason:'无新增'}]});
  assert.deepEqual(skip.conflicts.map(c=>[c.seq,c.cause]),[[4,'skip-not-focus']]);
  assert.throws(()=>take({episodes:[{parentId:'drawing',title:'错挂',refs:[1]}]}),/「drawing」不是本批 tasks 中的 id；可选：draw/);
  assert.throws(()=>take({episodes:[{parentId:'draw',title:'太多',refs:[1,4,6,1,4,6,1,4,6]}]}),/「太多」有 9 条/);
  const ok=take({episodes:[{parentId:'draw',title:'回访',refs:[4,6]}],skip:[{seq:1,reason:'无新增'}]});
  assert.deepEqual(ok.episodes,[{title:'回访',parentId:'draw',refs:[4,6]}]);
  assert.equal(ok.conflicts,undefined);
});

test('work orders list the branch ids and the user refs the branch may cite',()=>{
  const job={requestId:'r',target:{cursor:9},userSeqs:[1,3,5],fill:{tasks:[{id:'load',title:'长稳',refs:[1,5,8]},{id:'notes',title:'笔记',refs:[3]}]}};
  assert.throws(()=>makeOrders([{branchId:'loads',question:'查配置',refs:[1]}],job,'s'),/可选：load、notes/);
  assert.throws(()=>makeOrders([{branchId:'load',question:'查配置',refs:[1,3]}],job,'s'),/不符合：3；load 可选：1,5/);
  assert.equal(makeOrders([{branchId:'load',question:'查配置',refs:[5]}],job,'s')[0].branchId,'load');
});

function harness({sessionId,steps,onIdle}){
  const hooks=new Map(),tools=new Map(),events=[],messages=[];
  let idles=0;
  const ctx={agents:{create:async opts=>{
    opts.setup({tools:{restrict(){},register:t=>tools.set(t.name,t)},systemPrompt:{section(){}},on:(k,f)=>hooks.set(k,f)});
    return {dispose(){},agent:{steer(){},followup:m=>messages.push(m.content[0].text),async whenIdle(){
      const emit=(type,data)=>hooks.get('session/event')({id:sessionId},{type,data});
      const pre=step=>hooks.get('agent/pre-step')({step},()=>({kind:'enter',messages:[]}));
      await onIdle({idle:++idles,tools,hooks,emit,pre,steps});
    }}};
  }}};
  return {ctx,events,messages};
}

test('each rejected draft grants one step for correction, at most the fixed allowance',async()=>{
  for(const rejections of [2,repairAllowance+2]){
    const sessionId='cognitive-secretary-repair-'+rejections;
    let saved=false,blocked=false,attempts=0;
    const {ctx,events}=harness({sessionId,onIdle:async({tools,emit,pre})=>{
      const save=v=>tools.get('full_save').execute(v,{concludeTurn(){}});
      for(let step=1;;step++){
        if((await pre(step)).kind==='reject'){blocked=true;break;}
        emit('step/start',{step});
        if(step<12)continue;
        if(++attempts<=rejections)await assert.rejects(save({bad:true}));
        else {await save({ok:true});saved=true;break;}
      }
      emit('turn/end',{reason:{kind:saved?'completed':'blocked'}});
    }});
    const agent=await openFullAgent(ctx,{cwd:'.',model:{},sessionId,createUserMessage:m=>m,trace:e=>events.push(e)});
    try{
      const run=agent.ask({stage:'fill',instruction:'fill',input:{},validate(v){if(v.bad)throw Error('draft rejected');}});
      if(rejections<=repairAllowance){assert.deepEqual(await run,{ok:true});assert.ok(saved);assert.equal(attempts,rejections+1);}
      else {await assert.rejects(run,/blocked/);assert.ok(blocked);assert.equal(attempts,repairAllowance+1);}
      assert.equal(events.filter(e=>e.event==='repair-step').length,Math.min(repairAllowance,rejections));
    }finally{await agent.dispose();}
  }
});

test('an unparsable tool call is re-asked in any drafting stage, at most twice per dispatch',async()=>{
  const malformed={code:'MALFORMED_RESPONSE',message:'DeepSeek Messages stream: tool input is invalid JSON'};
  for(const [stage,input,repeat] of [['skeleton',{},false],['reconcile',{part:1},false],['answer',{},false],['review',{},true]]){
    const sessionId='cognitive-secretary-json-'+stage;
    const {ctx,events,messages}=harness({sessionId,onIdle:async({idle,tools,hooks,emit,pre})=>{
      assert.equal((await pre(1)).kind,'enter');emit('step/start',{step:1});
      if(idle===2&&!repeat)await tools.get('full_save').execute({ok:true},{concludeTurn(){}});
      else hooks.get('agent/error')({error:malformed});
      emit('turn/end',{reason:{kind:idle===2&&!repeat?'completed':'error'}});
    }});
    const agent=await openFullAgent(ctx,{cwd:'.',model:{},sessionId,createUserMessage:m=>m,trace:e=>events.push(e),coverageReview:'reconcile-owners'});
    try{
      const run=agent.ask({stage,instruction:stage,input,validate(){}});
      if(repeat)await assert.rejects(run,/MALFORMED_RESPONSE/);else assert.deepEqual(await run,{ok:true});
      assert.equal(messages.length,repeat?1+toolJsonRetries:2);
      assert.equal(events.filter(e=>e.event==='tool-json-retry').length,repeat?toolJsonRetries:1);
    }finally{await agent.dispose();}
  }
});

test('a broken read is re-asked with reading still open; a broken draft closes reading',async()=>{
  const malformed={code:'MALFORMED_RESPONSE',message:'DeepSeek Messages stream: tool input is invalid JSON'};
  for(const tool of ['full_read_replies','full_save']){
    const sessionId='cognitive-secretary-broken-'+tool;
    let readOpen;
    const {ctx,messages}=harness({sessionId,onIdle:async({idle,tools,hooks,emit,pre})=>{
      assert.equal((await pre(1)).kind,'enter');emit('step/start',{step:1});
      if(idle===1){
        emit('assistant/attempt',{stream:[{type:'tool-call-chunks',name:tool,args:'{"seqs": 80, 81]}'}]});
        hooks.get('agent/error')({error:malformed});
        emit('turn/end',{reason:{kind:'error'}});return;
      }
      readOpen=await tools.get('full_read_replies').execute({seqs:[80]}).then(()=>true,()=>false);
      await tools.get('full_save').execute({ok:true},{concludeTurn(){}});
      emit('turn/end',{reason:{kind:'completed'}});
    }});
    const agent=await openFullAgent(ctx,{cwd:'.',model:{},sessionId,createUserMessage:m=>m});
    try{
      assert.deepEqual(await agent.ask({stage:'fill',instruction:'fill',input:{},validate(){},read:async()=>[]}),{ok:true});
      assert.equal(readOpen,tool!=='full_save');
      assert.match(messages[1],tool==='full_save'?/草稿没有入库/:/full_read_replies 调用的参数不是合法 JSON/);
    }finally{await agent.dispose();}
  }
});
