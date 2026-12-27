import test from 'node:test';
import assert from 'node:assert/strict';
import { openFullAgent, runNativeFullBuild } from '../src/full-build-agent.mjs';
import { CognitiveStore, DomainError } from '../src/store.mjs';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { handbookHash, ruleTopics, stageRules } from '../src/modeling-handbook.mjs';
import { modelingRelations } from '../src/model.mjs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

test('full-build agents inherit the host output budget and preserve an explicit caller budget',async()=>{
  for(const resume of [false,true]) for(const maxTokens of [undefined,3200]){
    const model={provider:'test',model:'test-model',...(maxTokens===undefined?{}:{maxTokens})};
    const open=async options=>{
      assert.deepEqual(options.agentOptions,model);
      return {dispose(){}};
    };
    const ctx={agents:{[resume?'resume':'create']:open}};
    const handle=await openFullAgent(ctx,{cwd:'.',model,createUserMessage:m=>m,resume});
    await handle.dispose();
  }
});

test('fill retries only a confirmed unaccepted tool-JSON failure, once on the same agent',async()=>{
  const malformed={code:'MALFORMED_RESPONSE',message:'DeepSeek Messages stream: tool input is invalid JSON'};
  for(const scenario of ['recover','repeat','unrelated','accepted','exhausted']){
    const hooks=new Map(),tools=new Map(),events=[],messages=[],sessionId='cognitive-secretary-json';
    let opens=0,idles=0,validations=0;
    const ctx={agents:{create:async opts=>{
      opens++;
      opts.setup({tools:{restrict(){},register:t=>tools.set(t.name,t)},systemPrompt:{section(){}},on:(k,f)=>hooks.set(k,f)});
      return {dispose(){},agent:{steer(){},followup:m=>messages.push(m.content[0].text),async whenIdle(){
        const idle=++idles;
        const emit=(type,data)=>hooks.get('session/event')({id:sessionId},{type,data});
        const pre=step=>hooks.get('agent/pre-step')({step},()=>({kind:'enter',messages:[]}));
        const steps=idle===1?(scenario==='exhausted'?12:11):1;
        for(let step=1;step<=steps;step++){
          assert.equal((await pre(step)).kind,'enter');
          emit('step/start',{step});
        }
        if(idle===2){
          assert.equal((await pre(2)).kind,'reject');
          await assert.rejects(()=>tools.get('full_read_records').execute({seqs:[1]}),/交付窗口/);
        }
        const save=()=>tools.get('full_save').execute({facts:[],links:[]},{concludeTurn(){}});
        const success=scenario==='recover'&&idle===2;
        if(success||scenario==='accepted')await save();
        if(!success)hooks.get('agent/error')({error:scenario==='unrelated'?{...malformed,message:'Unrelated response error'}:malformed});
        emit('turn/end',{reason:{kind:success?'completed':'error'}});
      }}};
    }}};
    const agent=await openFullAgent(ctx,{cwd:'.',model:{},sessionId,createUserMessage:m=>m,trace:e=>events.push(e)});
    try{
      const run=agent.ask({stage:'fill',instruction:'test',input:{},validate(){validations++;}});
      if(scenario==='recover')assert.deepEqual(await run,{facts:[],links:[]});
      else await assert.rejects(run,/DSH fill: MALFORMED_RESPONSE/);
      const retry=['recover','repeat'].includes(scenario);
      assert.equal(opens,1);
      assert.equal(messages.length,retry?2:1);
      assert.equal(validations,['recover','accepted'].includes(scenario)?1:0);
      assert.equal(events.filter(e=>e.event==='tool-json-retry').length,retry?1:0);
    }finally{await agent.dispose();}
  }
});

test('a host capacity failure ends the short review without another model request',async()=>{
  const hooks=new Map(),tools=new Map(),sessionId='cognitive-secretary-capacity';
  let sent=0,concluded=0,validated=0;
  const failure=new DomainError('invalid-output','host capacity',{rule:'kit-size'});
  const ctx={agents:{create:async options=>{
    options.setup({tools:{restrict(){},register:t=>tools.set(t.name,t)},systemPrompt:{section(){}},on:(k,f)=>hooks.set(k,f)});
    return {dispose(){},agent:{followup(){sent++;},async whenIdle(){
      await tools.get('full_save').execute({assess:[]},{concludeTurn(){concluded++;}});
      hooks.get('session/event')({id:sessionId},{type:'turn/end',data:{reason:{kind:'completed'}}});
    }}};
  }}};
  const agent=await openFullAgent(ctx,{cwd:'.',model:{},sessionId,createUserMessage:x=>x,coverageReview:'reconcile-owners'});
  try{
    await assert.rejects(()=>agent.ask({stage:'reconcile',instruction:'test',input:{kind:'conditions',scope:'owners/1',tasks:[],candidates:[]},
      validate(){validated++;throw failure;}}),e=>e===failure);
    assert.deepEqual([sent,concluded,validated],[1,1,1]);
  }finally{await agent.dispose();}
});

test('reconciliation packets each have room to run after earlier packets use their steps',async()=>{
  const hooks=new Map(),tools=new Map(),sessionId='cognitive-secretary-review-steps';
  let nativeStep=0;
  const ctx={agents:{create:async options=>{
    options.setup({tools:{restrict(){},register:t=>tools.set(t.name,t)},systemPrompt:{section(){}},on:(k,f)=>hooks.set(k,f)});
    return {dispose(){},agent:{followup(){},async whenIdle(){
      for(let step=1;step<=8;step++)await hooks.get('agent/pre-step')({step:++nativeStep},()=>({kind:'enter',messages:[]}));
      await tools.get('full_save').execute({note:'checked'},{concludeTurn(){}});
      hooks.get('session/event')({id:sessionId},{type:'turn/end',data:{reason:{kind:'completed'}}});
    }}};
  }}};
  const agent=await openFullAgent(ctx,{cwd:'.',model:{},sessionId,createUserMessage:x=>x,coverageReview:'reconcile-owners'});
  try{
    for(let part=1;part<=2;part++){
      const trace=hooks.get('agent/pre-step');
      hooks.set('agent/pre-step',async (...args)=>{
        assert.notEqual((await trace(...args)).kind,'reject');
      });
      assert.deepEqual(await agent.ask({stage:'reconcile',instruction:'test',input:{part},validate(){}}),{note:'checked'});
      hooks.set('agent/pre-step',trace);
    }
  }finally{await agent.dispose();}
});

test('delivery window reserves actions for saving without reading fresh evidence; nearly spent resume starts there',async()=>{
  for(const resume of [false,true]){
    const hooks=new Map(),tools=new Map(),messages=[],steers=[],events=[],sid='cognitive-secretary-window';
    const open=async opts=>{
      opts.setup({tools:{restrict(){},register:x=>tools.set(x.name,x)},systemPrompt:{section(){}},on:(k,f)=>hooks.set(k,f)});
      return {dispose(){},agent:{followup:m=>messages.push(JSON.parse(m.content[0].text)),steer:m=>steers.push(m),
        whenIdle:async()=>{
          const pre=hooks.get('agent/pre-step');
          if(!resume){pre({step:9},()=>true);pre({step:9},()=>true);}
          await assert.rejects(()=>tools.get('full_read_records').execute({seqs:[1]}),/交付窗口/);
          await tools.get('full_save').execute({facts:[],links:[]},{concludeTurn(){}});
          hooks.get('session/event')({id:sid},{type:'turn/end',data:{reason:{kind:'completed'}}});
        }}};
    };
    const a=await openFullAgent({agents:{[resume?'resume':'create']:open}},{cwd:'.',model:{},sessionId:sid,resume,createUserMessage:x=>x,trace:e=>events.push(e)});
    try{
      const v=await a.ask({stage:'fill',instruction:'fill',input:resume?{previouslyRead:{remaining:6}}:{},validate(){},read(){assert.fail('must not read');}});
      assert.deepEqual(v,{facts:[],links:[]});assert.equal(steers.length,resume?0:1);
      assert.equal(!!messages[0].delivery,resume);assert.equal(events.filter(e=>e.event==='close-window').length,1);
    }finally{await a.dispose();}
  }
});

test('closing can verify two previously located user parts, never new searches, neighbours or unissued addresses',async()=>{
  const hooks=new Map(),tools=new Map(),sid='cognitive-secretary-verify',seen=[];
  const ctx={agents:{create:async options=>{
    options.setup({tools:{restrict(){},register:t=>tools.set(t.name,t)},systemPrompt:{section(){}},on:(k,f)=>hooks.set(k,f)});
    return {dispose(){},agent:{followup(){},steer(){},async whenIdle(){
      const query=args=>tools.get('full_lookup').execute(args);
      await query({section:'find-user',query:'field'});
      hooks.get('agent/pre-step')({step:9},()=>true);
      for(const args of [{section:'find-user',query:'other'},{section:'user',seq:2,part:2},{section:'user',seq:15}])
        await assert.rejects(()=>query(args),/交付窗口/);
      await Promise.all([query({section:'user',seq:2,part:1}),query({section:'user',seq:9})]);
      await assert.rejects(()=>query({section:'user',seq:10}),/交付窗口/);
      await tools.get('full_save').execute({},{concludeTurn(){}});
      hooks.get('session/event')({id:sid},{type:'turn/end',data:{reason:{kind:'completed'}}});
    }}};
  }}};
  const a=await openFullAgent(ctx,{cwd:'.',model:{},sessionId:sid,createUserMessage:v=>v});
  try{await a.ask({stage:'review',instruction:'check',input:{},validate(){},lookup:async args=>{
    if(args.section==='find-user')return {items:[{seq:2,part:1},{seq:9,part:0},{seq:10,part:0}]};
    seen.push(args.seq);return {seq:args.seq,part:args.part??0,text:'source'};
  }});}finally{await a.dispose();}
  assert.deepEqual(seen,[2,9]);
});

test('native adapter uses one handle and waits for async Kit rejection before accepting a repair', async()=>{
  const events=[],messages=[],tools=new Map(),listeners=new Map();
  let creates=0,disposes=0,sid,followup;
  const ctx={agents:{async create(opts){
    creates++;sid=opts.sessionId;
    opts.setup({tools:{restrict:p=>assert.deepEqual(p,{allow:[]}),register:t=>tools.set(t.name,t)},
      systemPrompt:{section:s=>{
        assert.ok(s.text.includes(readFileSync(new URL('../docs/modeling/core.md',import.meta.url),'utf8').trim()));
        assert.ok(!s.text.includes('下月单独发布'));
      }},on:(k,v)=>listeners.set(k,v)});
    return {agent:{followup:m=>{messages.push(m);},whenIdle:()=>followup()},dispose:async()=>{disposes++;}};
  }}};
  const a=await openFullAgent(ctx,{cwd:'.',model:{},createUserMessage:v=>v,trace:e=>events.push(e)});
  try {
    for(const stage of ['timeline','skeleton']){
      let concluded=0;
      followup=async()=>{
        assert.deepEqual([...tools.keys()],['full_read_users','full_lookup','full_list_evidence','full_read_replies','full_read_records','full_read_rule','full_save','full_repair']);
        if(stage==='timeline'){
          const lookup=tools.get('full_read_rule');
          for(const topic of ruleTopics) {
            const page=JSON.parse((await lookup.execute({topic})).text);
            assert.equal(page.text,readFileSync(new URL(`../docs/modeling/${topic}.md`,import.meta.url),'utf8').trim());
          }
          await assert.rejects(()=>lookup.execute({topic:'../README.md'}),/Unknown modeling/);
          const guide=tools.get('full_save').parameters.properties.links.items.properties.kind.description;
          for(const [key,value] of Object.entries(modelingRelations))assert.ok(guide.includes(`${key}: ${value.direction}`));
          assert.deepEqual(JSON.parse((await tools.get('full_read_users').execute({limit:3})).text),{items:[],done:true});
          await assert.rejects(()=>tools.get('full_read_records').execute({seqs:[1]}),/forbidden/);
        }
        const save=v=>tools.get('full_save').execute(v,{concludeTurn:()=>concluded++});
        await assert.rejects(()=>save({bad:true}),/invalid evidence/);
        assert.equal(concluded,0);
        await save({ok:true});assert.equal(concluded,1);
        listeners.get('session/event')({id:sid},{type:'turn/end',data:{reason:{kind:'completed'}}});
      };
      assert.deepEqual(await a.ask({stage,instruction:stage,input:{},readUsers:async n=>{assert.equal(n,3);return {items:[],done:true};},
        read:async()=>{throw Error('forbidden');},validate:async v=>{
        await Promise.resolve();if(v.bad)throw Error('invalid evidence');
      }}),{ok:true});
    }
  }finally{await a.dispose();}
  assert.deepEqual([creates,disposes],[1,1]);
  assert.deepEqual(messages.map(m=>JSON.parse(m.content[0].text).stage),['timeline','skeleton']);
  assert.equal(events.filter(e=>e.event==='rejected').length,2);
  assert.equal(events.find(e=>e.event==='agent').handbookHash,handbookHash);
  assert.deepEqual(events.filter(e=>e.event==='rule-read').map(e=>[e.topic,e.handbookHash]),ruleTopics.map(topic=>[topic,handbookHash]));
});

test('fresh and resumed agents receive the same opening, only the current handbook page, once per open handle',async()=>{
  const page=id=>readFileSync(new URL(`../docs/modeling/${id}.md`,import.meta.url),'utf8').trim();
  const initial=['purpose','core','organization'], path=id=>`docs/modeling/${id}.md`;
  for(const resume of [false,true]){
    const messages=[],events=[],tools=new Map(),on=new Map(),id='cognitive-secretary-reading';
    const open=async o=>{
      o.setup({systemPrompt:{section:({text})=>{
        for(const topic of [...initial,...ruleTopics])assert.ok(text.includes(path(topic)));
        for(const topic of initial)assert.ok(text.includes(page(topic)));
        for(const topic of ruleTopics)assert.ok(!text.includes(page(topic)));
      }},tools:{restrict(){},register:t=>tools.set(t.name,t)},on:(k,f)=>on.set(k,f)});
      return {dispose(){},agent:{followup:m=>messages.push(JSON.parse(m.content[0].text)),whenIdle:async()=>{
        await tools.get('full_save').execute({},{concludeTurn(){}});
        on.get('session/event')({id},{type:'turn/end',data:{reason:{kind:'completed'}}});
      }}};
    };
    const a=await openFullAgent({agents:{[resume?'resume':'create']:open}},{cwd:'.',sessionId:id,resume,model:{},createUserMessage:m=>m,trace:e=>events.push(e)});
    const stages=resume?['review','review']:['timeline','timeline','skeleton','fill','review','review'];
    try {
      for(const stage of stages)await a.ask({stage,framework:'test',instruction:'task',input:{},validate(){}});
    }finally{await a.dispose();}
    const expected=resume?[['revisions'],[]]:[[],[],['task-boundaries'],['evidence'],['revisions'],[]];
    assert.deepEqual(messages.map(m=>(m.reading??[]).map(p=>p.topic)),expected);
    for(const m of messages)for(const p of m.reading??[])assert.deepEqual(p,{topic:p.topic,path:path(p.topic),text:page(p.topic)});
    assert.deepEqual(events.find(e=>e.event==='agent').startupPaths,initial.map(path));
    assert.deepEqual(events.filter(e=>e.event==='rule-attached').map(e=>e.paths),expected.filter(v=>v.length).map(v=>v.map(path)));
    assert.ok(!events.some(e=>e.event==='rule-read'));
  }
  assert.deepEqual(stageRules('locate').map(p=>p.topic),['task-boundaries']);
  assert.deepEqual(stageRules('update').map(p=>p.topic),['evidence','revisions']);
});

test('reopened secretary resumes its own persisted conversation, never silently forks, and does not reopen completed work',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'secretary-binding-')),path=join(dir,'clone.sqlite');
  let store=new CognitiveStore(path);
  t.after(()=>{store.close();rmSync(dir,{recursive:true,force:true});});
  store.commit({expectedRevision:0,operations:[{type:'source.add',source:{id:'s',kind:'dsh',locator:'imported-fixture',title:'test'},primary:true}]});
  const actions=[],turns=[],target={cursor:1,fingerprint:'fixture'};
  let crash=true,missing=false;
  const sources={tail:async()=>target,validate:async()=>true,fullUserPage:async(s,{seq})=>({
    next:{seq:seq+1,part:0},done:seq===1,items:[{seq,part:0,complete:true,text:'sample'}],directory:[]})};
  const handle=(opts,id)=>{
    const tools=new Map(),listeners=new Map();
    opts.setup({tools:{restrict:()=>{},register:t=>tools.set(t.name,t)},systemPrompt:{section:()=>{}},on:(k,v)=>listeners.set(k,v)});
    let stage;
    return {dispose:async()=>{},agent:{followup:m=>{stage=JSON.parse(m.content[0].text).stage;turns.push([id,stage]);},whenIdle:async()=>{
      if(stage==='briefing'){
        await assert.rejects(()=>tools.get('full_save').execute({},{concludeTurn(){assert.fail()}}),/不保存/);
        listeners.get('session/event')({id},{type:'assistant/message',data:{stream:[{type:'chunk',chunk:{type:'finish',reason:{kind:'stop'}}}],message:{content:[{type:'text',text:'明白。'}]}}});
        listeners.get('session/event')({id},{type:'turn/end',data:{reason:{kind:'completed'}}});
        return;
      }
      if(turns.length===3 && crash){crash=false;throw Error('interrupt');}
      const value=stage==='timeline'?{items:[]} : stage==='skeleton'?{tasks:[],reason:'synthetic'}:{tasks:[],facts:[],links:[],remove:[],note:'reviewed'};
      if(stage==='timeline')await tools.get('full_read_users').execute({limit:1});
      await tools.get('full_save').execute(value,{concludeTurn(){}});
      listeners.get('session/event')({id},{type:'turn/end',data:{reason:{kind:'completed'}}});
    }}};
  };
  const ctx={sessionPersistence:{stat:async()=>null},agents:{
    create:async o=>{actions.push(['create',o.sessionId]);return handle(o,o.sessionId);},
    resume:async o=>{actions.push(['resume',o.resumeSessionId]);if(missing)throw Error('missing persisted session');return handle(o,o.resumeSessionId);}
  }};
  const run=()=>runNativeFullBuild(ctx,{store,sources,sourceId:'s',cwd:dir,model:{},createUserMessage:m=>m});
  await assert.rejects(run,/interrupt/);
  store.close();store=new CognitiveStore(path);missing=true;
  await assert.rejects(run,/missing persisted session/);
  missing=false;assert.equal((await run()).status,'finished');
  await run();
  assert.deepEqual(actions.map(a=>a[0]),['create','resume','resume']);
  assert.equal(new Set([...actions.map(a=>a[1]),...turns.map(a=>a[0])]).size,1);
  assert.deepEqual(turns.map(a=>a[1]),['briefing','timeline','timeline','timeline','skeleton','review']);
});
