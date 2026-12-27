import { estimateSynthesis, forecastSynthesis, synthesizeNotebook } from './notebook-synthesis.mjs';
import { notebookProgress } from './notebook-progress.mjs';
import { estimateNotebookCost } from './notebook-estimate.mjs';
import { peakTime, newMeter, addUsage, costOf, requestAllowance, budgetGuard } from './notebook-cost.mjs';
import { setTimeout as wait } from 'node:timers/promises';
import { randomUUID } from 'node:crypto';
import { fail } from './store.mjs';
import { redact, digest } from './sources.mjs';
import { applyEdits, guardTopicReplacement, inheritEdits } from './session-notebook-edits.mjs';
import { installPaperStore } from './notebook-paper-store.mjs';
import { installReviews, withReview, markReviewed, editAndInvalidateReview, inheritReviews } from './notebook-review.mjs';
import { buildSessionNotebook, pendingNotebookBlocks } from './session-notebook-engine.mjs';

// A legacy follow=1 only covered incremental writing, without whole-book review.
const followWithReview = 2;
const waitingForResume = job => ['paused','error'].includes(job?.stage);
const finalStages = new Set(['outline','routing','synthesis']);
const providerReasons = new Set(['QUOTA','ACCOUNT_QUOTA','RATE_LIMIT','SERVER','TIMEOUT','TRANSPORT','EMPTY_RESPONSE',
  'STREAM_CLOSED','AUTH','INVALID_CREDENTIAL','MISSING_CREDENTIAL','CONTENT_REFUSED','INVALID_REQUEST',
  'CONTEXT_WINDOW_EXCEEDED','UNKNOWN','ABORTED']);
const transientReasons = new Set(['TIMEOUT','TRANSPORT','RATE_LIMIT','SERVER','STREAM_CLOSED','EMPTY_RESPONSE','length','incomplete']);

class ModelFailure extends Error {
  constructor(finish, failure){
    super('incomplete');
    const reason=providerReasons.has(failure?.code)?failure.code:finish==='max-tokens'?'length':'incomplete';
    this.code=['QUOTA','ACCOUNT_QUOTA'].includes(reason)?'quota':reason==='RATE_LIMIT'?'throttled':
      ['AUTH','INVALID_CREDENTIAL','MISSING_CREDENTIAL'].includes(reason)?'configuration':reason==='TIMEOUT'?'timeout':'provider';
    this.reason=reason;
    this.delay=failure?.providerRetryAfterMs;
  }
}

const model = Object.freeze({provider:'deepseek-official', model:'deepseek-flash'});
const calendar = new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai'});
function day(time) {
  const d = new Date(typeof time === 'number' && time < 1e11 ? time * 1000 : time);
  return time && Number.isFinite(+d) ? calendar.format(d) : '未知日期';
}
const clean = text => redact(text)
  .replace(/\bsk-[A-Za-z0-9_-]{10,}/g,'[已隐藏]')
  .replace(/([?&](?:token|key|sig|auth|signature)=)[^\s&#]+/gi,'$1[已隐藏]')
  .replace(/\/(?:Users|home)\/[^\s，。、；）】]+/gu,'〔本地文件〕');
export function notebookInput(view) {
  const rows=[];
  for (let seq=0;seq<view.count;seq++){
    const row=view.get(seq), m=row.message;
    if (!m || !['user','assistant'].includes(m.role)) continue;
    // Mixed assistant messages can contain tool calls. Use only projected dialogue there.
    const text=row.userParts?.map((hash,i)=>view.userPart(seq,i,hash)).join('')
      ?? row.fullUserText ?? (!row.tool && row.evidence?.text || m.text);
    const body=clean(text).trim();
    if (body) rows.push({n:seq+1,day:day(m.time),name:m.role==='user'?'用户':'助手',body});
  }
  return rows;
}
// Only these labels may reach the UI. A provider error can contain prompt text or credentials.
const rejection = {
  json:'返回的内容无法解析', format:'笔记格式不符合要求', references:'引用的原文编号有误',
  support:'笔记内容与引用的原文不符', length:'标题或正文长度不符合要求', coverage:'目录没有覆盖全部小节',
};
function safeFailure(e,job,hasEdition) {
  if(finalStages.has(job.stage) && e?.code==='invalid-output'){
    const reason=Object.hasOwn(rejection,e.reason)?e.reason:'format';
    return {reason,message:'最终审视未通过检查，'+rejection[reason]+'。已完成的步骤可复用。'+(hasEdition?'已保留上一版笔记。':'')};
  }
  const previous=hasEdition?'上一版笔记已保留。':'';
  const segment=['read','review'].includes(job.stage) && job.done<job.total;
  const location=segment?'第 '+(e?.failedSegment??(job.done+1))+' 段（共 '+job.total+' 段）':'';
  const progress=segment&&job.done>0?(e?.failedSegment?'已保存 '+job.done+' 段':'前 '+job.done+' 段已保存')+'，重试时可继续。':
    job.stage==='directory'?'正文进度已保存，可重试整理目录。':'请重试。';
  if(e?.code==='invalid-output'||e?.code==='notebook-directory'){
    const reason=typeof e.reason==='string' && Object.hasOwn(rejection,e.reason)?e.reason:undefined;
    const problem=reason?rejection[reason]:e.code==='notebook-directory'?'目录核验未通过':'笔记核验未通过';
    return {reason,message:location+problem+'。'+progress+previous};
  }
  const failures={
    'source-changed':'原会话历史有变化，请核对来源后重新全量整理。'+previous,
    'unsupported':'当前会话还没有可读的 DSH 历史记录。',
    'missing':'找不到对应会话，请核对关联来源。',
    'configuration':'请检查 DSH 官方 Flash 的凭证和网络连接。',
    'provider':'官方 Flash 未完成响应，请检查 DSH 模型设置后重试。',
    'quota':'DSH 官方 Flash 额度不足，请补充额度后继续整理。',
    'throttled':'DSH 官方 Flash 当前请求过多，请稍后继续整理。',
    'timeout':'DSH 官方 Flash 响应超时，请稍后继续整理。',
    'empty':'会话暂无可整理的对话。',
    'conflict':'整理期间来源发生变化。'+previous,
  };
  const message=Object.hasOwn(failures,e?.code)?failures[e.code]:
    /前缀|历史.*变|重新全量/.test(e?.message)?failures['source-changed']:'本次整理未完成，请重试。'+previous;
  const resumable=['quota','throttled','timeout','provider','configuration'].includes(e?.code);
  return {message:message+(resumable&&segment&&job.done?'已保存 '+job.done+' / '+job.total+' 段。':'')};
}

export class SessionNotebooks {
  constructor(store,sources,ctx,busy=()=>false){
    this.quotes=new Map();
    this.store=store; this.db=store.db; this.sources=sources; this.ctx=ctx; this.busy=busy;
    this.db.exec(`CREATE TABLE IF NOT EXISTS notebook_editions (
      rev INTEGER PRIMARY KEY, source TEXT NOT NULL, series TEXT NOT NULL, created INTEGER NOT NULL,
      summary TEXT NOT NULL, document TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS notebook_series ON notebook_editions(source,series,rev);
      CREATE TABLE IF NOT EXISTS notebook_syntheses(
        rev INTEGER PRIMARY KEY REFERENCES notebook_editions(rev) ON DELETE CASCADE,
        run TEXT NOT NULL, content TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS notebook_edits(
        source TEXT NOT NULL, series TEXT NOT NULL, batch INTEGER NOT NULL,
        version INTEGER NOT NULL, updated INTEGER NOT NULL, patch TEXT NOT NULL,
        PRIMARY KEY(source,series,batch));
      CREATE TABLE IF NOT EXISTS notebook_jobs(
        source TEXT PRIMARY KEY, status TEXT NOT NULL, follow INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS notebook_checkpoints(
        source TEXT, run TEXT, signature TEXT, answer TEXT, PRIMARY KEY(source,run,signature));`);
    installReviews(this.db);
    installPaperStore(this.db);
    for(const row of this.db.prepare('SELECT source,status FROM notebook_jobs').all()){
      const job=JSON.parse(row.status);
      if(job.running) this.save(row.source,{...job,running:false,stage:'paused',failedStage:job.stage,message:'整理中断，继续时会复用已完成的步骤。'},false);
    }
  }
  source(id){
    const state=this.store.read();
    if(typeof id!=='string'||!Object.hasOwn(state.sources,id)) fail('missing','会话未关联');
    return state.sources[id];
  }
  last(id){
    return this.db.prepare('SELECT rev,series,created,summary FROM notebook_editions WHERE source=? ORDER BY rev DESC LIMIT 1').get(id);
  }
  status(id){
    const last=this.last(id), row=this.db.prepare('SELECT status,follow FROM notebook_jobs WHERE source=?').get(id);
    const summary=last && JSON.parse(last.summary);
    const edit=summary && this.db.prepare(`SELECT version,updated,json_extract(patch,'$.document.title') AS title FROM notebook_edits
      WHERE source=? AND series=? AND batch=?`).get(id,last.series,summary.batch-1);
    if(edit?.title)summary.title=edit.title;
    const job=row && JSON.parse(row.status);
    // Older versions deleted all checkpoints after a rejected draft, even on a first run.
    if(job?.stage==='error' && !job.failedStage && ['生成的笔记未通过核验，保留上一版，请重试。','目录未通过核验，保留上一版，请重试。'].includes(job.message)){
      const segment=job.message.startsWith('生成的笔记') && Number.isSafeInteger(job.done) && job.done>=0 && job.done<job.total;
      job.message=(segment?'第 '+(job.done+1)+' 段（共 '+job.total+' 段）核验未通过':job.message.split('，')[0])+'。'+(last?'上一版笔记已保留。':'')+
        (job.mode==='incremental'?'重试将重新整理本批内容。':'上次未保存进度，重试将从头整理。');
    }
    const synthesis=last&&this.db.prepare('SELECT run FROM notebook_syntheses WHERE rev=?').get(last.rev);
    // The hub polls status. Count the saved topics once per published run.
    if(synthesis){
      if(this.topicStats?.run!==synthesis.run){
        const {content}=this.db.prepare('SELECT content FROM notebook_syntheses WHERE rev=?').get(last.rev);
        const topics=JSON.parse(content).groups.flatMap(group=>group.topics);
        this.topicStats={run:synthesis.run,topics:topics.length,questions:topics.reduce((n,t)=>n+t.questions.length,0)};
      }
      summary.topics=this.topicStats.topics;
      summary.questions=this.topicStats.questions;
    }
    return {...(synthesis&&{synthesisRun:synthesis.run}),rev:last?.rev??0,updated:edit?.updated??last?.created,editVersion:edit?.version??0,summary,
      follow:row?.follow===followWithReview,...(row?.follow===1&&{followNeedsConsent:true}),job};
  }
  save(id,job,follow){
    const consent = follow==null ? null : follow ? followWithReview : 0;
    this.db.prepare(`INSERT INTO notebook_jobs VALUES(?,?,coalesce(?,0)) ON CONFLICT(source) DO UPDATE
      SET status=excluded.status,follow=coalesce(?,follow)`)
      .run(id,JSON.stringify(job),consent,consent);
  }
  read(id,series){
    const source=this.source(id),last=this.last(id);
    if(!last)return null;
    const editions=this.db.prepare('SELECT series,min(created) AS created,count(*) AS size FROM notebook_editions WHERE source=? GROUP BY series ORDER BY min(rev) DESC').all(id);
    const key=series||last.series;
    const rows=this.db.prepare(`SELECT document,summary,s.content FROM notebook_editions e
      LEFT JOIN notebook_syntheses s USING(rev) WHERE source=? AND series=? ORDER BY e.rev`).all(id,key);
    const list=rows.map(r=>{
      const doc=JSON.parse(r.document);
      if(r.content)doc.synthesis=JSON.parse(r.content);
      return doc;
    });
    if(!list.length)fail('missing','找不到此版本');
    const sample=!!JSON.parse(rows[0].summary).sample;
    const book=sample?list[0]:{name:source.title,topic:source.title,batches:list};
    const edits=new Map(this.db.prepare('SELECT batch,version,patch FROM notebook_edits WHERE source=? AND series=?')
      .all(id,key).map(row=>[row.batch,row]));
    const reviews=new Map(this.db.prepare('SELECT batch,version,ids FROM notebook_reviews WHERE source=? AND series=?')
      .all(id,key).map(row=>[row.batch,row]));
    const present=(doc,i)=>withReview(applyEdits(doc,edits.get(i)),reviews.get(i));
    if(book.full)present(book.full,-1);
    book.batches.forEach(present);
    return {editions,series:key,sample,book};
  }
  edit(args){
    return editAndInvalidateReview(this,args);
  }
  review(args){
    return markReviewed(this,args);
  }
  record(id,series,document,{sample=false}={}){
    const doc=sample?document.batches.at(-1)??document.full:document;
    const summary={title:doc.title,roots:doc.main.length,size:Object.keys(doc.items).length,batch:sample?document.batches.length:doc.batch,sample,warnings:doc.warnings?.length||0};
    this.db.prepare('INSERT INTO notebook_editions(source,series,created,summary,document) VALUES(?,?,?,?,?)')
      .run(id,series,Date.now(),JSON.stringify(summary),JSON.stringify(document));
  }
  setFollow(id,value){
    const source=this.source(id),s=this.status(id);
    if(source.kind!=='dsh'||s.summary?.sample||!s.rev||typeof value!=='boolean')fail('invalid','请先完成一次会话整理');
    if(value&&waitingForResume(s.job))fail('conflict','请先完成上次整理，再开启自动更新');
    this.save(id,s.job??{},value);
    if(!value && this.active?.automatic) this.active.controller.abort();
    this.nextPoll=Date.now()+15000;
    return this.status(id);
  }
  async tick(id){
    if(!id || this.active || this.busy() || this.nextPoll>Date.now())return;
    const s=this.status(id);
    if(!s.follow||s.summary?.sample||waitingForResume(s.job))return;
    this.nextPoll=Date.now()+60000;
    this.start({sourceId:id,mode:'incremental',authorized:true},true);
  }
  previous(id, mode, rev){
    return ['incremental','synthesis'].includes(mode)?JSON.parse(this.db.prepare('SELECT document FROM notebook_editions WHERE source=? AND rev=?').get(id,rev).document):null;
  }
  async estimate({sourceId:id,mode,restart=false,rev}){
    const source=this.source(id),s=this.status(id);
    if(source.kind!=='dsh'||s.summary?.sample)fail('forbidden','仅支持整理已关联的 DSH 原始会话');
    if(mode==='synthesis'){
      if(!s.rev||s.rev!==rev||restart)fail('conflict','请打开最新版笔记再整理');
      guardTopicReplacement(this.db,id,rev);
      const prior=s.job, stopped=waitingForResume(prior);
      const resume=stopped && prior.mode==='synthesis' && prior.rev===rev;
      if(prior?.running||stopped&&prior.mode!=='synthesis')fail('conflict','请先完成正在整理的笔记');
      const spent=resume?prior.cost.spent:0;
      const progress=resume?(notebookProgress({...prior,stage:prior.failedStage}).percent??0)/100:0;
      const estimate=estimateSynthesis(this.previous(id,mode,rev),{spent,progress});
      const quote=randomUUID();
      this.quotes.set(id,{quote,rev,run:prior?.run,expires:Date.now()+15*60_000});
      if(estimate.chapters<2)fail('invalid','整理已有笔记需要至少两个章节');
      return {...estimate,quote,limitedTo:resume?prior.budgetYuan:null};
    }
    if(!['full','incremental'].includes(mode)||mode==='incremental'&&!s.rev)fail('invalid','请先全量整理');
    const prior=s.job, resume=!restart&&prior?.mode===mode&&['paused','error'].includes(prior.stage);
    const previous=this.previous(id,mode,s.rev);
    const rows=await this.sources.fullIndex.withSource(source,view=>notebookInput(view),
      {checkpoint:previous?.checkpoint??{cursor:-1}});
    const blocks=rows.length?pendingNotebookBlocks(rows,previous):[];
    const spent=resume?(prior.cost?.spent??costOf(newMeter(prior.tokens)).spent):0;
    const done=resume?(['read','review'].includes(prior.failedStage)?prior.done:
      ['directory','lead','done'].includes(prior.failedStage)?blocks.length:0):0;
    const estimate=estimateNotebookCost(blocks,{spent,done,peak:peakTime()});
    if(resume&&['directory','lead','done'].includes(prior.failedStage)){
      const remaining=prior.failedStage==='directory'&&prior.total?
        Math.max(0,1-prior.done/prior.total):0;
      for(const k of ['low','high']){
        const planned=estimate[k]-spent;
        const lead=Math.min(planned,k==='low' ? .005 : .03);
        estimate[k]=spent+lead+(planned-lead)*remaining;
      }
    }
    if(resume && finalStages.has(prior.failedStage) && prior.reviewPlan){
      const p=notebookProgress({...prior,stage:prior.failedStage,finalPass:false,running:false}).percent??0;
      for(const k of ['low','high'])estimate[k]=spent+prior.reviewPlan[k]*(1-p/100);
    }else{
      const extra=forecastSynthesis(blocks,previous,peakTime());
      for(const k of ['low','high'])estimate[k]+=extra[k];
    }
    return {...estimate,limitedTo:resume?prior.budgetYuan??null:null};
  }
  start({sourceId:id,mode,authorized,restart=false,budgetYuan,quote},automatic=false){
    const source=this.source(id),s=this.status(id);
    if(source.kind!=='dsh'||s.summary?.sample)fail('forbidden','仅支持整理已关联的 DSH 原始会话');
    if(authorized!==true||automatic&&(!s.follow||mode!=='incremental'||waitingForResume(s.job)))fail('forbidden','请确认授权此次整理');
    const synthesis=mode==='synthesis';
    if(synthesis){
      const offer=this.quotes.get(id);
      if(automatic||s.job?.running||(waitingForResume(s.job)&&s.job.mode!=='synthesis')||!offer||offer.quote!==quote||offer.rev!==s.rev||offer.run!==s.job?.run||Date.now()>offer.expires)
        fail('conflict','请重新预估当前笔记的整理费用并确认');
      guardTopicReplacement(this.db,id,s.rev);
    }else if(!['full','incremental'].includes(mode)||mode==='incremental'&&!s.rev)fail('invalid','请先全量整理');
    if(this.active||this.busy())fail('conflict','秘书正在处理其他任务');
    if(typeof restart!=='boolean'||restart&&(automatic||mode!=='full'))fail('invalid','只能手动从头全量整理');
    const prior=s.job, retry=!restart && prior?.mode===mode && (!synthesis||prior.rev===s.rev) && ['paused','error'].includes(prior.stage);
    if(budgetYuan===undefined)budgetYuan=retry?prior.budgetYuan??null:null;
    if(budgetYuan!==null&&(!Number.isFinite(budgetYuan)||budgetYuan<=0||budgetYuan>Number.MAX_SAFE_INTEGER/100||
        Number(budgetYuan.toFixed(2))!==budgetYuan))fail('invalid','请填写大于零的金额，最多两位小数');
    this.quotes.delete(id);
    const run=retry?prior.run:randomUUID(), controller=new AbortController();
    if(!retry)this.db.prepare('DELETE FROM notebook_checkpoints WHERE source=?').run(id);
    const job={run,mode,budgetYuan,finalPass:true,running:true,stage:'source',message:synthesis?'读取笔记原稿':'读取会话',started:Date.now(),
      ...(synthesis&&{rev:s.rev}),
      origin:retry?(prior.origin??prior.started):Date.now(),maskVersion:retry?(prior.maskVersion??1):2,
      interruptions:retry?(prior.interruptions??{}):{},calls:retry?prior.calls:0,tokens:retry?prior.tokens:0,reused:0,automatic};
    job.meter=retry&&prior.meter?prior.meter:newMeter(job.tokens);
    job.cost=costOf(job.meter);
    this.save(id,job);
    this.active={id,controller,automatic};
    const signal=controller.signal;
    this.active.promise=this.execute(id,source,job,s.rev,signal).catch(e=>{
      const failure=signal.aborted?{stage:'paused',failedStage:job.stage,message:'已暂停，继续时复用本次已完成的步骤。'}:
        e?.code==='budget'?{stage:'paused',failedStage:job.stage,reason:'budget',message:'剩余预算不足以发起下一次请求，已暂停。调整预算后可继续。'}:
        {stage:'error',failedStage:job.stage,...safeFailure(e,job,!!s.rev)};
      this.save(id,{...job,running:false,...failure,ended:Date.now()},false);
    }).finally(()=>{this.active=null;});
    return this.status(id);
  }
  async execute(id,source,job,rev,signal){
    const last=this.last(id);
    const previous=this.previous(id,job.mode,rev);
    let checkpoint;
    const synthesis=job.mode==='synthesis';
    const rows=synthesis?null:await this.sources.fullIndex.withSource(source,view=>{
      checkpoint={cursor:view.count-1,fingerprint:view.count?view.fingerprint(view.count-1):null};
      if(previous?.checkpoint?.fingerprint && previous.checkpoint.fingerprint===checkpoint.fingerprint)return null;
      return notebookInput(view);
    },{signal,checkpoint:previous?.checkpoint??{cursor:-1}});
    signal.throwIfAborted();

    const finish=(stage,message)=>{
      this.save(id,{...job,running:false,stage,message,ended:Date.now()});
      this.db.prepare('DELETE FROM notebook_checkpoints WHERE source=?').run(id);
    };
    if(!synthesis&&!rows)return finish('unchanged','会话没有新内容');
    if(!synthesis&&!rows.length)fail('empty','empty');
    // Each step may issue a first request and a repair. Evict both on rejection, even
    // if a paused run supplied one of the answers. Earlier steps remain resumable.
    const stepSignatures=new Map();
    const inFlight=new Map(),newSegments=new Set();
    const remove=this.db.prepare('DELETE FROM notebook_checkpoints WHERE source=? AND run=? AND signature=?');
    const onRejected=step=>{
      for(const signature of stepSignatures.get(step)??[])remove.run(id,job.run,signature);
    };
    const guard=budgetGuard(job,signal);
    let plan,directoryStart,reviewEstimate;
    const concurrency=!synthesis&&!job.automatic&&rows.length>=500?16:1;
    const onPlan=blocks=>{
      plan=estimateNotebookCost(blocks,{peak:peakTime()});
      reviewEstimate=forecastSynthesis(blocks,previous,peakTime());
      // The writing lanes run in parallel but the directory depends on its
      // preceding window. For long parallel jobs the two phases take similar
      // wall time. Cost, by contrast, is still dominated by writing.
      job.readWeight=concurrency>1&&blocks.length>=32?55:90;
    };
    const updateCost=()=>{
      const {spent,approximate}=costOf(job.meter);
      let remaining=1;
      if(finalStages.has(job.stage))remaining=1-(notebookProgress({...job,finalPass:false}).percent??0)/100;
      else if(job.stage==='read'||job.stage==='review')remaining=1-.90*job.done/job.total;
      else if(job.stage==='directory')remaining=.10-.095*job.done/Math.max(1,job.total);
      else if(job.stage==='lead')remaining=.005;
      else if(job.stage==='done')remaining=0;
      job.cost={spent,approximate};
      if(!plan||remaining<=0)return;
      const n=job.done-job.phaseBase;
      if(job.stage==='directory'&&directoryStart!=null&&n>=54){
        // Correct for retries and chapter capacity pressure seen on this run.
        const tail=Math.max(0,spent-directoryStart)*(job.total-job.done)/n;
        job.cost.low=spent+tail*.75+.005;
        job.cost.high=spent+tail*1.5+.03;
      }else{
        job.cost.low=spent+plan.low*remaining;
        job.cost.high=spent+plan.high*remaining;
      }
      if(reviewEstimate){
        job.cost.low+=reviewEstimate.low;
        job.cost.high+=reviewEstimate.high;
      }
    };
    const phase=stage=>stage==='review'?'read':stage;
    let measuring=false;
    const onProgress=p=>{
      signal.throwIfAborted();
      stepSignatures.delete(0);
      if(phase(p.stage)!==phase(job.stage)){
        job.phaseStarted=Date.now();
        job.phaseBase=p.done;
        measuring=false;
      }
      if(p.segment){
        // Cached segments can complete *after* a separate worker has started
        // its first request. Exclude them from measured throughput too.
        if(!newSegments.has(p.segment))job.phaseBase++;
        stepSignatures.delete(p.segment);
      }
      Object.assign(job,{stage:p.stage,done:p.done,total:p.total,message:p.message});
      updateCost();
      if(p.draft)job.draft=[...(job.draft??[]),...p.draft].slice(-3);
      this.save(id,job);
    };
    const generate=async(req,maxTokens,allowance)=>{
      job.calls++;this.save(id,job);
      let answer='',finish,failure,usage;
      const peak=peakTime();
      try {
        for await(const c of this.ctx.llm.stream({...model,sessionId:'cognitive-secretary-notes-'+randomUUID(),
          system:req.system,reasoningEffort:'off',temperature:0,maxTokens,
          signal:AbortSignal.any([signal,AbortSignal.timeout(180000)]),
          messages:[{role:'user',content:[{type:'text',text:req.content}]}]})){
          signal.throwIfAborted();
          if(c.type==='text-delta')answer+=c.text;
          if(c.type==='usage')usage=c.usage;
          if(c.type==='finish'){finish=c.reason.kind;failure=c.reason.failure;}
        }
      } finally {
        if(usage)job.tokens+=addUsage(job.meter,usage,peak);
        else if(answer||!finish){
          job.meter.unreported++;
          job.meter.estimated+=allowance;
        }
        updateCost();
      }
      signal.throwIfAborted();
      if(finish==='stop'&&answer.trim())return answer;
      throw new ModelFailure(finish,failure);
    };
    const lookup=this.db.prepare('SELECT answer FROM notebook_checkpoints WHERE source=? AND run=? AND signature=?');
    const key=(kind,system,content,maxTokens)=>digest([model,kind,system,content,maxTokens]);
    let firstRequest,blocked;
    const ask=async req=>{
      signal.throwIfAborted();
      const signature=key(req.kind,req.system,req.content,req.maxTokens);
      const step=req.segment??0;
      if(!stepSignatures.has(step))stepSignatures.set(step,new Set());
      stepSignatures.get(step).add(signature);
      let cached=lookup.get(id,job.run,signature);
      if(!cached&&req.priorSignature&&req.priorSignature!==signature){
        stepSignatures.get(step).add(req.priorSignature);
        cached=lookup.get(id,job.run,req.priorSignature);
      }
      if(cached){job.reused++;return cached.answer;}
      if(blocked)throw blocked;
      if(inFlight.has(signature)){
        job.reused++;
        return inFlight.get(signature);
      }
      if(req.segment)newSegments.add(req.segment);
      if(!measuring){
        job.phaseStarted=Date.now();
        job.phaseBase=job.done;
        if(job.stage==='directory')directoryStart=job.cost.spent;
        measuring=true;
      }
      const request=async()=>{
        for(let attempt=0;;attempt++){
          signal.throwIfAborted();
          if(blocked)throw blocked;
          const maxTokens=attempt?Math.min(6400,2*req.maxTokens):req.maxTokens;
          const allowance=requestAllowance(req,maxTokens);
          try{return await guard(allowance,()=>{
            if(blocked)throw blocked;
            return generate(req,maxTokens,allowance);
          });}
          catch(e){
            signal.throwIfAborted();
            if(e?.code==='budget'){blocked=e;throw e;}
            const reason=e instanceof ModelFailure?e.reason:e?.name==='TimeoutError'?'TIMEOUT':'transport';
            if(e?.code==='quota'||e?.code==='configuration')blocked=e;
            job.interruptions[reason]=(job.interruptions[reason]??0)+1;
            const transient=transientReasons.has(reason)||
              /ECONNRESET|ETIMEDOUT|EAI_AGAIN|fetch failed|network error|socket hang up|50[234]/i.test(e?.message);
            if(!transient||attempt>=3||job.automatic)throw e;
            const delay=Math.max(Number(e.delay)||0,(reason==='RATE_LIMIT'?15000:1800)*2**attempt);
            if(delay>120000)throw e;
            await wait(delay+Math.random()*1200,undefined,{signal});
          }
        }
      };
      // A single fresh response establishes availability before filling the queue.
      const pending=(async()=>{
        if(firstRequest)await firstRequest;
        const call=request();
        firstRequest??=call;
        const answer=await call;
        this.db.prepare('INSERT OR REPLACE INTO notebook_checkpoints VALUES(?,?,?,?)').run(id,job.run,signature,answer);
        return answer;
      })();
      inFlight.set(signature,pending);
      try{return await pending;}
      finally{inFlight.delete(signature);}
    };
    const receipt=()=>({...model,mode:job.mode,run:job.run,started:job.origin,budgetYuan:job.budgetYuan,
      meter:job.meter,cost:job.cost,interruptions:job.interruptions,ended:Date.now(),
      calls:job.calls,tokens:job.tokens,reused:job.reused,automatic:job.automatic});
    let doc=previous;
    if(!synthesis){
      try{
        doc=await buildSessionNotebook({rows,previous,ask,
          onProgress:p=>p.stage==='done'?undefined:onProgress(p),onPlan,onRejected,signal,
          legacyKey:job.maskVersion===1?key:null,concurrency});
      } catch(e){
        if(e?.code==='notebook-directory')onRejected(0);
        throw e;
      }
      signal.throwIfAborted();
      if(previous&&doc.sourceHash===previous.sourceHash)return finish('unchanged','会话没有新内容');
    }

    // A revised draft and its review are published atomically. Completed
    // writing/directory calls stay resumable if the final pass is interrupted.
    reviewEstimate=null;
    plan=job.reviewPlan=estimateSynthesis(doc);
    delete job.draft;
    let result;
    try{
      result=await synthesizeNotebook({doc,ask,onProgress,signal});
    }catch(e){
      if(e?.code==='invalid-output')onRejected(0);
      throw e;
    }
    signal.throwIfAborted();
    const publish=()=>{
      this.db.exec('BEGIN IMMEDIATE');
      try{
        if(this.source(id).locator!==source.locator||(this.last(id)?.rev??0)!==rev)fail('conflict','笔记已更新');
        const series=previous?last.series:job.run;
        if(!synthesis){
          const review=result.finalReview?{finalReview:result.finalReview}:{};
          this.record(id,series,{...doc,...review,checkpoint,receipt:receipt()});
          if(previous){
            inheritEdits(this.db,id,series,previous,result.groups?{...doc,synthesis:result}:{...doc,...review},rev);
            inheritReviews(this.db,id,series,previous,doc);
          }
        }
        if(result.groups){
          if(synthesis)guardTopicReplacement(this.db,id,rev,true);
          const content=synthesis?{...result,receipt:receipt()}:result;
          this.db.prepare('INSERT OR REPLACE INTO notebook_syntheses(rev,run,content) VALUES(?,?,?)')
            .run(this.last(id).rev,job.run,JSON.stringify(content));
        }
        finish('published','笔记与导图已保存');
        this.db.exec('COMMIT');
      }catch(e){this.db.exec('ROLLBACK');throw e;}
    };
    if(synthesis)return publish();
    await this.sources.fullIndex.withSource(source,()=>{
      signal.throwIfAborted();
      publish();
    },{signal,checkpoint});
  }
  async pause(id){
    this.source(id);
    if(this.active?.id===id){this.active.controller.abort();await this.active?.promise;}
    if(this.status(id).follow)this.setFollow(id,false);
    return this.status(id);
  }
  async dispose(){this.active?.controller.abort();await this.active?.promise;}
}
