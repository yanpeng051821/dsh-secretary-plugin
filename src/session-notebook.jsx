import { useText } from './locale.mjs';
import {sendNotebookTheme,useNotebookTheme} from './notebook-theme.mjs';
import React, { useEffect, useRef, useState, useMemo, useCallback } from 'react';
import { FileText, Network, Search, Pencil, LibraryBig, FolderOpen, Settings2, ArrowLeft, MoreHorizontal, ArrowRight, BookOpen, Check, ChevronDown, CircleAlert, Cloud, Download, History, LoaderCircle, Pause, Play, RefreshCw, RotateCcw, X } from 'lucide-react';
import { notebookProgress } from './notebook-progress.mjs';
import { NotebookStudio } from './notebook-studio.jsx';
import { Button, IconButton, Modal } from './ui.jsx';

const when = (n,locale) => new Date(n).toLocaleString(locale,{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'});
// Older imports can carry their storage identity as both names. Keep the
// stored values intact and reject only machine labels and filesystem paths.
function readableName(value) {
  const name = typeof value === 'string' ? value.trim() : '';
  if (/^(?:imported-)?(?:[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}|[\da-f]{24,})$/i.test(name)) return '';
  if (/^(?:未命名会话 · [\da-f]{8}$|file:\/\/|(?:[a-z]:|~|\.\.?)?[/\\])/i.test(name)) return '';
  return name;
}
const stageNames = {source:'读取会话',read:'分段写作',review:'核对原文',directory:'归纳目录',lead:'撰写导读',done:'保存',published:'已完成',unchanged:'已检查',error:'整理失败',paused:'已暂停'};
// A segment is written and checked together. Showing these as two global
// steps made the indicator jump backwards at each new segment.
const synthesisSteps = [['source','读取笔记'],['outline','梳理问答'],['routing','跨章归类'],['synthesis','归纳与核对'],['done','保存']];
const writingSteps = [['source','读取'],['read','撰写与核对'],['directory','编排'],['lead','导读'],['synthesis','最终审视'],['done','保存']];
function SavedProgress({job}) {
  const t=useText();
  if (!job?.failedStage || !job.total) return null;
  const {percent}=notebookProgress({...job,stage:job.failedStage,running:false});
  if (!percent) return null;
  return <div className="nb-meter nb-saved">
    <div className="nb-meter-head"><span>{t('总进度')}</span><b>{percent}%</b></div>
    <progress aria-label={t('已保存进度')} value={percent} max={100}/>
  </div>;
}
const hasCost=value=>Number.isFinite(value)&&value>=0;
const yuan=value=>value>0&&value<0.01?'< ¥0.01':'¥'+value.toFixed(2);
const spentLabel=(value,t)=>value>0&&value<0.01?t('已用不到 ¥0.01'):t('已用约 {0}',yuan(value));
function totalCost(cost) {
  if(!hasCost(cost?.low)||!hasCost(cost?.high))return '';
  const low=yuan(cost.low),high=yuan(cost.high);
  return low===high?low:low+' – '+high;
}

function CostLine({job}) {
  const t=useText();
  const {cost,budgetYuan}=job??{};
  if(!cost&&!hasCost(budgetYuan))return null;
  const range=totalCost(cost);
  return <div className="nb-cost" role="group" aria-label={t('费用估算')}
    title={t(cost?.approximate?'部分用量缺少明细，费用为估算值，以官方账单为准。':'按官方分时价格估算，以实际账单为准。')}>
    {hasCost(cost?.spent)&&<span>{spentLabel(cost.spent,t)}</span>}
    {range&&<span>{t('预计总额')} {range}</span>}
    <span>{hasCost(budgetYuan)?t('本次预算上限 {0}',yuan(budgetYuan)):t('本次预算不限')}</span>
  </div>;
}

function JobStatus({job,follow}) {
  const t=useText();
  const paused=job?.stage==='paused', failed=job?.stage==='error';
  const Icon=job?.running?LoaderCircle:failed?CircleAlert:paused?Pause:Check;
  const label=job?.running?'整理中':failed?'整理失败':paused?'已暂停':job?.stage==='unchanged'?'会话没有新内容':'已保存';
  return <div className="nb-info-status" role="status">
    <span data-stage={job?.stage} title={t.message(job?.message,t(label))||t('笔记已保存')}>
      <Icon size={14} aria-hidden="true" className={job?.running?'nb-spin':undefined}/>{t(label)}
    </span>
    {follow&&<span>{t('自动更新已开启')}</span>}
  </div>;
}

function UsageDetails({job,label='用量明细',open=true}) {
  const t=useText();
  const meter=job?.meter;
  const count=n=>(n??0).toLocaleString(t.locale);
  const classified=meter?.calls>0;
  const spent=job?.cost?.spent;
  const subtotal=classified&&hasCost(meter.reported)&&(!hasCost(spent)||yuan(meter.reported)!==yuan(spent));
  return <details className="nb-cost-details" open={open}>
    <summary tabIndex={0}>{t(label)}<ChevronDown size={16} aria-hidden="true"/></summary>
    {!job?<p className="cs-muted">{t('这份笔记没有用量记录。')}</p>:<>
      <dl className="nb-usage">
        <div><dt>{t('模型')}</dt><dd>{t('DSH 官方 Flash')}</dd></div>
        <div><dt>{t('请求次数')}</dt><dd>{count(job.calls)}</dd></div>
        <div><dt>{t('Token 总量')}</dt><dd>{count(job.tokens)}</dd></div>
        {job.reused>0&&<div title={t('直接沿用已有结果，无需再次请求模型')}><dt>{t('复用次数')}</dt><dd>{count(job.reused)}</dd></div>}
      </dl>
      <CostLine job={job}/>
      {classified&&<div className="nb-token-breakdown">
        <span>{t('输入（未命中缓存）')}<b>{count(meter.input)}</b></span>
        <span>{t('输入（命中缓存）')}<b>{count(meter.cached)}</b></span>
        <span>{t('输出')} <b>{count(meter.output)}</b></span>
      </div>}
      {(classified||hasCost(spent))&&<small>
        {subtotal&&t('已分类用量约 {0}。',yuan(meter.reported))}
        {meter?.oldTokens>0&&t('另有 {0} 个早期 token 未分类，已按后续用量比例估入总额。',count(meter.oldTokens))}
        {meter?.unreported>0&&t('另有 {0} 次请求缺少用量，按预留金额估算。',count(meter.unreported))}
        {t('按 Flash 分时价格估算，实际扣费以官方账单为准。')}
      </small>}
    </>}
  </details>;
}

function BudgetDialog({api,id,mode,prior,restart,name,close,start,disabled,rev}) {
  const t=useText();
  const synthesis=mode==='synthesis';
  const [estimate,setEstimate]=useState(null);
  const [input,setInput]=useState(null);
  useEffect(()=>{
    let current=true;
    const timeout=setTimeout(()=>{if(current)setEstimate({});},12_000);
    async function load() {
      try {
        const result=await api('notebook-estimate',{sourceId:id,mode,...(restart&&{restart:true}),...(synthesis&&{rev})});
        if(current)setEstimate(result??{});
      } catch {
        // Old hosts may not yet expose a quote. Explicit consent is still required.
        if(current)setEstimate({});
      } finally { clearTimeout(timeout); }
    }
    void load();
    return ()=>{current=false;clearTimeout(timeout);};
  },[api,id,mode,restart,synthesis,rev]);
  const text=input??String(estimate?.limitedTo??prior?.budgetYuan??'');
  const spent=estimate?.spent??prior?.cost?.spent;
  const budget=text.trim()===''?null:Number(text);
  const invalid=budget!==null&&(!/^(?:\d+(?:\.\d{1,2})?|\.\d{1,2})$/.test(text.trim())||
    budget<=0||!Number.isSafeInteger(Math.round(budget*100)));
  const problem=invalid?'请输入大于 0 的金额，最多两位小数。':
    budget!==null&&hasCost(spent)&&budget<=spent?'上限需高于已用金额，留空可取消限制。':'';
  const range=totalCost(estimate);
  const quoteMissing=!!estimate&&(!range||(synthesis&&!estimate.quote));
  const title=synthesis?(prior?'继续整理已有笔记':'整理已有笔记'):prior?(prior.stage==='paused'?'继续整理':'重试整理'):restart?'从头整理':mode==='incremental'?'增量更新':'整理会话';
  const intro=prior?'复用已完成的步骤，预算包含之前已用的费用。':restart?'从头整理并保留历史版本。':mode==='incremental'?'整理新增的会话内容。':'从会话开头整理。';
  return <Modal title={t(title)} close={close}>
    <div className="cs-modal-body nb-consent">
      <strong>{name}</strong>
      {synthesis?<p>{t('确认后，仅将已保存的笔记原稿脱敏后发给官方 Flash，按用量计费。不会重读原会话，也不包含手工修改与附件。')}{t(prior?'继续使用已保存的步骤。':'整理完成后可从回答下方查看引用依据。')}</p>:
        <p>{t(intro)}{t('确认后，DSH 将脱敏会话和笔记原稿发给官方 Flash。预计费用包含整理和最后的全文核对。')}</p>}
      <div className="nb-quote" role="status">
        <div><span>{t('预计总额')}{synthesis&&estimate?.chapters&&' · '+t.count(estimate.chapters,'章','chapter')+' / '+t.count(estimate.sections,'节','section')}{Number.isSafeInteger(estimate?.segments)&&' · '+t.count(estimate.segments,'段','segment')}</span>
          <strong>{range||t(!estimate?'正在本地估算…':'暂时无法估算')}</strong></div>
        {hasCost(spent)&&spent>0&&<small>{t.language==='en'?spentLabel(spent,t):'含'+spentLabel(spent,t)}</small>}
      </div>
      {quoteMissing&&<p role="alert">{t('费用预估未完成。请重新打开最新版笔记后再试。')}</p>}
      <label className="nb-limit">{t('本次预算上限（元）')}
        <input inputMode="decimal" autoComplete="off" value={text} onChange={e=>setInput(e.target.value)}
          aria-invalid={!!problem} placeholder={t('不限')}/>
      </label>
      {problem&&<div role="alert" className="nb-budget-error">{t(problem)}</div>}
      <small className="nb-budget-help">{t('按官方分时价预估，以账单为准。')}{prior?.reason==='budget'?t('可调高上限或留空取消限制。'):''}{t('按单次最大用量预留费用，预算过低时可能在发出请求前暂停。')}</small>
    </div>
    <footer className="cs-modal-footer">
      <Button onClick={close}>{t('取消')}</Button>
      <Button className="primary" disabled={disabled||!estimate||!!problem||quoteMissing} onClick={()=>start(budget,estimate.quote)}>{t('确认整理')}</Button>
    </footer>
  </Modal>;
}

function Progress({job,showCost=true}) {
  const t=useText();
  const stage=job.stage==='review'?'read':job.stage;
  const steps=job.mode==='synthesis'?synthesisSteps:writingSteps;
  const phase=job.mode!=='synthesis'&&['outline','routing'].includes(stage)?'synthesis':stage;
  const index=steps.findIndex(([key])=>key===phase);
  // Keep the estimate steady between completions, including read/review transitions.
  const {percent,count,eta}=useMemo(()=>notebookProgress(job,Date.now(),t.language),
    [t,stage,job.finalPass,job.mode,job.readWeight,job.running,job.started,job.phaseStarted,job.phaseBase,job.done,job.total,job.reused]);
  const message=job.message==='已整理 '+job.done+' / '+job.total+' 段'?'撰写与核对正文':job.message;
  return <div className="nb-progress" role="status">
    <div className="nb-steps">{steps.map(([key,name],i)=><span key={key} aria-current={i===index?'step':undefined} className={i===index?'active':i<index?'complete':''}>
      {i===index?<LoaderCircle className="nb-spin" size={14}/>:i<index?<Check size={13}/>:<i/>}{t(name)}</span>)}</div>
    <div className="nb-meter">
      <div className="nb-meter-head"><strong>{t.message(message,t(steps[index]?.[1]??'整理中'))}</strong>{percent!=null&&<b>{percent}%</b>}</div>
      <progress aria-label={t('整理总进度')} value={percent??undefined} max={100}/>
      {(count||eta)&&<div className="nb-meter-meta">
        {count&&<span>{count}</span>}{eta&&<span className="nb-eta">{eta}</span>}
      </div>}
    </div>
    {showCost&&<CostLine job={job}/>}
    {job.draft?.length>0&&<div className="nb-sketch"><small>{t('最近整理的小节 · 草稿')}</small>
      {job.draft.map((title,i)=><div key={i+title}><FileText size={13}/><span>{title}</span></div>)}</div>}
  </div>;
}

const views=[['note',FileText,'笔记'],['map',Network,'导图'],['time',History,'时间线']];

function Reader({frame,data,onMessage}) {
  const t=useText();
  useNotebookTheme(frame);
  const html=useMemo(()=>{
    const bundle=JSON.stringify([{...data.book,externalLibrary:true,sample:data.sample,initialView:data.initialView}]).replaceAll('<','\\u003c');
    return __CS_READER__.replace('@@BUNDLE@@',()=>bundle);
  },[data]);
  React.useLayoutEffect(()=>{
    const handler=ev=>{
      if(frame.current&&ev.source===frame.current.contentWindow&&ev.origin==='null')onMessage(ev.data??{});
    };
    window.addEventListener('message',handler);
    return ()=>window.removeEventListener('message',handler);
  },[frame,onMessage]);
  return <iframe title={t('笔记、导图与时间线')} ref={frame} onLoad={()=>sendNotebookTheme(frame.current,t.language)} sandbox="allow-scripts" srcDoc={html} className="nb-reader"/>;
}

export function NotebookWorkspace({back,source,api,secretary,openEvidence,onSettings}){
  const t=useText();
  const started=useRef(false);
  const [review,setReview]=useState({});
  const [reviewState,setReviewState]=useState({});
  const [paper,setPaper]=useState({});
  const reviewing=!!reviewState.open;
  const header=useRef(null),libraryTrigger=useRef(null);
  React.useLayoutEffect(()=>{
    if(header.current)header.current.inert=!!paper.open;
    if(!paper.open&&libraryTrigger.current){
      libraryTrigger.current.focus({preventScroll:true});
      libraryTrigger.current=null;
    }
  },[paper.open]);
  const [studio,setStudio]=useState(null);
  const frame=useRef(null),inFlight=useRef(false),more=useRef(null);
  const [view,setView]=useState(secretary.initialView||'note');
  const viewRef=useRef(view);
  const [editing,setEditing]=useState(false),[dirty,setDirty]=useState(false),[saving,setSaving]=useState(false);
  const [editError,setEditError]=useState(''),[saved,setSaved]=useState('');
  const [manual,setManual]=useState({edited:false,version:0});
  const [loaded,setLoaded]=useState(false);
  const command=(command,value)=>frame.current?.contentWindow?.postMessage({type:'reader-command',command,value},'*');
  useEffect(()=>{
    if(!saved)return;
    const h=setTimeout(()=>setSaved(''),2800);
    return ()=>clearTimeout(h);
  },[saved]);
  useEffect(()=>{
    if(!dirty&&!saving&&!reviewState.dirty&&!reviewState.waiting&&!paper.dirty&&!paper.waiting)return;
    const warn=e=>{e.preventDefault();e.returnValue='';};
    window.addEventListener('beforeunload',warn);
    return ()=>window.removeEventListener('beforeunload',warn);
  },[dirty,saving,reviewState.dirty,reviewState.waiting,paper.dirty,paper.waiting]);
  const [status,setStatus]=useState(null),[data,setData]=useState(null),[batch,setBatch]=useState(0);
  const [series,setSeries]=useState(''),[pending,setPending]=useState(false),[error,setError]=useState(secretary.startError||'');
  const [info,setInfo]=useState(false),[confirm,setConfirm]=useState(''),[retry,setRetry]=useState(0);
  useEffect(()=>{
    const close=e=>document.querySelectorAll('.nb-export[open]').forEach(d=>{if(e.type==='blur'||!d.contains(e.target)||e.key==='Escape')d.open=false;});
    const escape=e=>{if(e.key==='Escape')close(e);};
    document.addEventListener('pointerdown',close);
    document.addEventListener('keydown',escape);
    window.addEventListener('blur',close);
    return ()=>{document.removeEventListener('pointerdown',close);document.removeEventListener('keydown',escape);window.removeEventListener('blur',close);};
  },[]);
  const id=source?.id, query='?sourceId='+encodeURIComponent(id), ticket=useRef(0);
  const job=status?.job?.mode==='synthesis'&&status.job.rev!==status.rev?null:status?.job;
  const running=!!job?.running, sample=status?.summary?.sample;
  const ready=!!status?.rev, stopped=['paused','error'].includes(job?.stage);
  const progress=running?notebookProgress(job).percent:null;
  const infoStatus=running?(t(['outline','routing','synthesis'].includes(job.stage)?'审视中':'整理中')+(progress==null?'':' '+progress+'%')):stopped?t(stageNames[job.stage]):'';
  useEffect(()=>{
    if(loaded&&!sample)command('info-status',infoStatus);
  },[loaded,sample,infoStatus]);
  function closeInfo(){
    setInfo(false);
    command('focus-info');
  }
  const firstFailure=!ready&&!running&&job?.stage==='error';
  const sessionName=readableName(source?.title);
  const notebookName=readableName(secretary.name)||sessionName||t('会话笔记');
  const refresh=useCallback(async()=>{
    const key=++ticket.current;
    const result=await api('notebook-status'+query);
    if(ticket.current===key)setStatus(result);
  },[api,query]);
  useEffect(()=>{
    if(!id)return;
    let active=true,timer;
    const poll=async()=>{
      try{await refresh();}catch(e){if(active)setError(e.message);}
      if(active)timer=setTimeout(poll,running?1400:status?.follow?8000:30000);
    };
    void poll();
    return ()=>{active=false;ticket.current++;clearTimeout(timer);};
  },[refresh,running,!!status?.follow,retry,id]);
  useEffect(()=>{
    if(!status?.rev||studio||editing||saving||reviewing||paper.open||data?.loadedRev===status.rev&&data.synthesisRun===status.synthesisRun&&series===data?.selectedSeries&&retry===data?.retry)return;
    let active=true;
    api('notebook'+query+'&series='+encodeURIComponent(series)).then(result=>{
      if(!active)return;
      setBatch(result.book.batches.length-1);
      setLoaded(false);
      setData({...result,initialView:viewRef.current,loadedRev:status.rev,synthesisRun:status.synthesisRun,selectedSeries:series,retry});
    }).catch(e=>{if(active)setError(e.message);});
    return ()=>{active=false;};
  },[api,query,status?.rev,status?.synthesisRun,series,retry,!!studio,editing,saving,reviewing,paper.open]);
  async function action(name,args={}){
    if(pending)return;
    setPending(true);setError('');setConfirm('');
    ++ticket.current;
    try{
      const result=await api('notebook-'+name,{sourceId:id,...args});
      setStatus(result);
      if(name==='start'){
        setSeries('');
        if(args.mode==='synthesis'&&viewRef.current==='time')viewRef.current='note';
      }
    }catch(e){setError(e.message);}
    finally{setPending(false);}
  }
  const resume=confirm==='resume';
  const restart=confirm==='full'&&ready;
  const mode=resume?job?.mode:confirm;
  useEffect(()=>{
    if(!status||!secretary.startNotebook||started.current)return;
    started.current=true;
    if(!status.rev&&!status.job)setConfirm('full');
  },[status,secretary.startNotebook]);
  const current=data&&(batch===-1?data.book.full:data.book.batches[batch]);
  useEffect(()=>{
    if(!loaded||!current)return;
    let active=true;
    const params=new URLSearchParams({sourceId:id,series:data.series,batch});
    api('notebook-documents?'+params).then(result=>{
      if(active)command('documents',{...result,batch});
    }).catch(()=>{
      if(active)command('documents',{files:[],issue:'文档库读取失败，请重新打开笔记后重试。',batch});
    });
    return ()=>{active=false;};
  },[api,id,data,batch,loaded,current]);
  const hasTopics=!!current?.synthesis?.groups?.length;
  const displayTitle=hasTopics||current?.finalReview?
    readableName(manual.title)||readableName(current.title)||notebookName:notebookName;
  const exportScope=hasTopics?'synthesis':'final';
  // Only an older notebook without its final review needs a separate, quoted action.
  const canSynthesize=loaded&&!hasTopics&&!sample&&!running&&!stopped&&data?.loadedRev===status?.rev&&
    data?.series===data?.editions[0]?.series&&batch===data?.book.batches.length-1&&
    current?.main.reduce((n,g)=>n+g.parts.length,0)>=2;
  function cancelEdit(){
    if(dirty)setConfirm('discard');
    else command('discard');
  }
  function edit(){
    setEditError('');setSaved('');
    setEditing(true);command('begin');
  }
  async function save({version,changes,reset=false}){
    if(inFlight.current||!current)return;
    inFlight.current=true;
    setSaving(true);setEditError('');
    try{
      const {doc}=await api('notebook-edit',{sourceId:id,series:data.series,batch,version,changes,reset});
      command('saved',doc);
      setSaved(reset?'已恢复原稿':'已保存');
    }catch(e){
      setEditError(e.message||'未能保存，请重试。');
      command('failed');
    }finally{setSaving(false);inFlight.current=false;}
  }
  async function reviewAction(msg){
    if(inFlight.current||!current)return;
    inFlight.current=true;
    try{
      const args={sourceId:id,series:data.series,batch,version:msg.version};
      const result=await api('notebook-edit',{...args,changes:msg.changes,reviewVersion:msg.reviewVersion});
      command('review-saved',result.doc);
      setManual(state=>({...state,title:result.doc.title,edited:!!result.doc.edited,version:result.doc.editVersion}));
    }catch(e){command('review-failed',t.message(e.message,t('保存失败，请重试。'))||t('保存失败，请重试。'));}
    finally{inFlight.current=false;}
  }
  function receive(msg){
    const {type,n,batch:at,view:next}=msg;
    if(!Number.isInteger(at)||!(at===-1?data.book.full:data.book.batches[at]))return;
    if(type==='cs-notebook-batch'){
      if(!views.some(([v])=>v===next))return;
      setBatch(at);setView(next);viewRef.current=next;
      setManual({title:msg.title,edited:!!msg.edited,version:msg.version??0});
      setReview(msg.review??{});setLoaded(true);return;
    }
    if(at!==batch)return;
    if(type==='reader-document-state'){
      setPaper({open:!!msg.open,dirty:!!msg.dirty,waiting:!!msg.waiting});
      return;
    }
    if(type==='reader-document-save'){
      if(!paper.open||editing||saving||studio||typeof msg.id!=='string'||typeof msg.text!=='string')return;
      const args={sourceId:id,series:data.series,batch,id:msg.id,text:msg.text,version:msg.version};
      api('notebook-document-save',args)
        .then(result=>command('document-result',{...result,batch}))
        .catch(e=>command('document-result',{batch,id:msg.id,issue:e.message||'未能保存，请重试。'}));
      return;
    }
    if(type==='reader-document-download'){
      if(!paper.open||typeof msg.name!=='string'||typeof msg.text!=='string'||msg.text.length>1048576)return;
      const a=document.createElement('a');
      const name=msg.name.split(/[\\/]/).pop().replace(/\.md$/i,'').replace(/[:*?"<>|\x00-\x1f\u202a-\u202e\u2066-\u2069]/g,'-');
      a.download=(name.slice(0,120)||t('文档'))+'.md';
      a.href=URL.createObjectURL(new Blob([msg.text],{type:'text/markdown;charset=utf-8'}));
      a.click();
      setTimeout(()=>URL.revokeObjectURL(a.href),30000);
      return;
    }
    if(type==='reader-info'){
      if(!sample&&!editing&&!reviewing&&!paper.open&&!confirm&&!studio)setInfo(true);
      return;
    }
    if(type==='reader-review-state'){setReviewState({open:!!msg.open,dirty:!!msg.dirty,waiting:!!msg.waiting});return;}
    if(type==='reader-review-save'){if(reviewState.open&&!editing&&!saving)void reviewAction(msg);return;}
    if(type==='reader-finished'){
      setEditing(false);setDirty(false);setEditError('');return;
    }
    if(editing){
      if(type==='reader-save')void save(msg);
      if(type==='reader-dirty')setDirty(!!msg.dirty);
      if(type==='reader-problem')setEditError(msg.message);
      if(type==='reader-cancel')cancelEdit();
      return;
    }
    if(type==='cs-notebook-edit'&&loaded)setStudio({title:displayTitle,sourceId:id,series:data.series,batch});
    if(type==='cs-notebook-proof'&&!sample&&Number.isSafeInteger(n)&&n>0&&
      Object.values(current.items).some(x=>x.refs.includes(n)||x.facts?.some(f=>f.refs?.includes(n))))openEvidence({sourceId:id,seq:n-1});
  }
  useEffect(()=>{
    if(!editing)return;
    const keys=e=>{
      if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='s'){e.preventDefault();if(!confirm&&!saving)command('save');}
    };
    window.addEventListener('keydown',keys);
    return ()=>window.removeEventListener('keydown',keys);
  },[editing,saving,confirm]);
  async function download(format){
    const url=new URL('api/cognitive-secretary/notebook-export',document.baseURI);
    url.search=new URLSearchParams({sourceId:id,secretaryId:secretary.id,series:data.series,batch,format,scope:exportScope});
    try{
      const response=await fetch(url,{credentials:'same-origin'});
      if(!response.ok)throw new Error('导出失败，请重试。');
      const a=document.createElement('a');
      a.href=URL.createObjectURL(await response.blob());
      a.download=(manual.title||current.title||t('会话笔记')).replace(/[\\/:*?"<>|]/g,'-').slice(0,92)+'.'+format;
      a.click();setTimeout(()=>URL.revokeObjectURL(a.href),5000);
    }catch(e){setError(e.message);}
  }
  if(!id)return <div className="cs-empty"><Button icon={ArrowLeft} onClick={back}>{t('返回秘书列表')}</Button>{onSettings&&<Button icon={Settings2} onClick={onSettings}>{t('秘书设置')}</Button>}</div>;
  const readError=!editing&&error&&<div role="alert" className="nb-error">
    <span>{t.message(error)}</span>
    <Button onClick={()=>{setError('');setRetry(n=>n+1);}}>{t('重新读取')}</Button>
  </div>;
  const actions=running?<Button icon={Pause} disabled={pending} onClick={()=>action('pause')}>{t('暂停')}</Button>:
    stopped?<Button icon={firstFailure?RotateCcw:Play} className={firstFailure?'primary':''} disabled={pending} onClick={()=>setConfirm('resume')}>{t(job.reason==='budget'?'调整预算':job.stage==='paused'?'继续整理':'重试整理')}</Button>:
    <Button icon={ready?RefreshCw:ArrowRight} className={ready?'':'primary'} disabled={pending} onClick={()=>setConfirm(ready?'incremental':'full')}>{t(ready?'增量更新':'开始整理')}</Button>;
  return <section className="nb-space" data-editing={!!studio}>
    <header className="nb-tools nb-document" ref={header}>
      <IconButton icon={ArrowLeft} title={t('返回秘书列表')} disabled={saving||reviewing} onClick={()=>dirty?setConfirm('leave'):back()}/>
      <div className="nb-heading">
        <h1 title={notebookName}>{displayTitle}</h1>
        {loaded&&review.changed>0&&!editing&&!reviewing&&
          <button className="nb-updates" aria-label={t('查看更新')} title={t('查看本次更新的 {0} 节',review.changed)}
            onClick={()=>command('review')}><History size={14}/>{t('查看更新')}<span> · {review.changed}</span></button>}
      </div>
      {data&&!reviewing&&<>
        <span role="status" className="nb-caption">{t(saving?'正在保存…':editing?(dirty?'未保存':''):saved|| (manual.edited?'已编辑':''))}</span>
        {!(editing&&hasTopics)&&<div className="nb-choice nb-views" role="group" aria-label={t('阅读方式')}>
          {views.map(([key,Icon,label])=><button key={key} data-view={key} disabled={!loaded||saving}
            aria-pressed={view===key} onClick={()=>command('view',key)}><Icon size={15}/>{t(label)}</button>)}
        </div>}
        {editing?<div className="nb-edit-actions">
          <Button disabled={saving} onClick={cancelEdit}>{t('取消')}</Button>
          <Button className="primary" icon={Check} title={t('保存修改 (⌘/Ctrl + S)')} disabled={saving} onClick={()=>command('save')}>{t('保存')}</Button>
        </div>:<>
          <IconButton icon={Pencil} title={t('编辑')} tooltip disabled={!loaded||saving} onClick={edit}/>
          <IconButton icon={LibraryBig} title={t('文档库')} tooltip disabled={!loaded||saving} onClick={e=>{libraryTrigger.current=e.currentTarget;command('library');}}/>
          <IconButton icon={Search} title={t('搜索笔记')} tooltip disabled={!loaded} onClick={()=>command('search')}/>
        </>}
      </>}
      {!reviewing&&!editing&&<details ref={more} className="nb-export nb-more"><summary aria-label={t('更多功能')} data-tooltip><MoreHorizontal size={19}/></summary>
        <div onClick={e=>{if(e.target.closest('button'))more.current.open=false;}}>
          {data&&!sample&&<>
            {data.series===data.editions[0].series?actions:<Button onClick={()=>setSeries('')}>{t('回到当前版')}</Button>}
            {canSynthesize&&<Button icon={Network} disabled={pending} onClick={()=>setConfirm('synthesis')}>{t('整理已有笔记')}</Button>}
          </>}
          {data?.editions.length>1&&<select value={data.series} aria-label={t('全量整理版本')} onChange={e=>{more.current.open=false;setSeries(e.target.value);}}>
            {data.editions.map((ed,i)=><option key={ed.series} value={ed.series}>{t(!i?'当前版':'历史版')} · {when(ed.created,t.locale)}</option>)}</select>}
          {current&&<>
            {!sample&&<hr/>}
            <button disabled={!loaded} onClick={()=>download('md')}><Download size={15}/>{t('导出 Markdown')}</button>
            <button disabled={!loaded} onClick={()=>download('xmind')}><Download size={15}/>{t('导出 XMind')}</button>
            <button onClick={()=>command('local')}><FolderOpen size={15}/>{t('打开本机文稿')}</button>
            {manual.edited&&<button onClick={()=>setConfirm('reset')}><RotateCcw size={15}/>{t('恢复本版原稿')}</button>}
          </>}
          {!sample&&onSettings&&<><hr/><button onClick={onSettings}><Settings2 size={15}/>{t('秘书设置')}</button></>}
        </div>
      </details>}
    </header>
    {editError&&<div className="nb-error" role="alert">{t.message(editError,t('未能保存，请重试。'))}<IconButton title={t('关闭提示')} icon={X} onClick={()=>setEditError('')}/></div>}
    {!info&&readError}
    {!error&&(!status||ready&&!data)&&<div role="status" className="cs-loading">{t('正在打开笔记…')}</div>}
    {status&&!ready&&<div className="nb-start">
      {firstFailure?<div className="nb-start-failure" role="alert">
        <h2><CircleAlert size={21} aria-hidden="true"/>{t(stageNames.error)}</h2>
        {sessionName&&sessionName!==notebookName&&<strong className="nb-session-title" title={sessionName}>{sessionName}</strong>}
        <p>{t.message(job.message)}</p>
      </div>:<>
        <BookOpen size={27} strokeWidth={1.5}/>
        <p>{t(running?'正在整理':stopped?stageNames[job.stage]:'关联会话')}</p>
        <h2 className="nb-session-title" title={sessionName||notebookName}>{sessionName||notebookName}</h2>
        {running?<Progress job={job}/>:<p>{stopped?t.message(job.message):t('整理后可在笔记、导图和时间线之间切换。')}</p>}
      </>}
      {stopped&&<SavedProgress job={job}/>}
      {stopped&&<CostLine job={job}/>}
      <div className="nb-row">{actions}{running&&<small>{t('可以离开此页，整理会继续。')}</small>}</div>
    </div>}
    {data&&<Reader data={data} frame={frame} onMessage={receive}/>}
    {data&&info&&!confirm&&<Modal title={t('整理详情')} close={closeInfo} status={<JobStatus job={job} follow={status.follow}/>}>
      <div className="cs-modal-body nb-info">
        {status.followNeedsConsent&&<p>{t('自动更新已暂停。新版每次更新都会重新审视整份笔记，可能增加费用。请确认后重新开启。')}</p>}
        {stopped&&job.message&&job.message!==stageNames[job.stage]&&<p>{t.message(job.message)}</p>}
        {running&&<Progress job={job} showCost={false}/>}
        {stopped&&<SavedProgress job={job}/>}
        {job?.mode==='synthesis'?<>
          <UsageDetails job={job} label={t('全文整理用量')}/>
          {current?.receipt&&<UsageDetails job={current.receipt} label={t('前期整理用量')} open={false}/>}
        </>:<>
          <UsageDetails job={job?.stage==='unchanged'&&current?.receipt||job}/>
          {current?.synthesis?.receipt&&<UsageDetails job={current.synthesis.receipt} label={t('全文整理用量')} open={false}/>}
        </>}
        {!!current?.warnings?.length&&<details className="nb-warnings" open={current.warnings.length<=3}>
          <summary tabIndex={0}>{t('注意事项')}<span>{t.language==='en'?current.warnings.length:current.warnings.length+' 条'}</span><ChevronDown size={16} aria-hidden="true"/></summary>
          <ul>{current.warnings.map((w,i)=><li key={i}>{t.message(String(w),String(w))}</li>)}</ul>
        </details>}
      </div>
      <footer className="cs-modal-footer nb-info-actions">
        {readError}
        {!running&&<>
          {(!stopped||status.follow)&&<Button disabled={pending} icon={Cloud} onClick={()=>status.follow?action('follow',{enabled:false}):setConfirm('follow')}>{t(status.follow?'停止自动更新':'开启自动更新')}</Button>}
          <Button disabled={pending} icon={RotateCcw} onClick={()=>setConfirm('full')}>{t('从头整理')}</Button>
        </>}
        {(running||stopped)&&actions}
      </footer>
    </Modal>}
    {studio&&<NotebookStudio api={api} target={studio} close={()=>setStudio(null)}/>}
    {['reset','discard','leave'].includes(confirm)?<Modal title={t(confirm==='reset'?'恢复当前版本的原稿？':'放弃未保存的修改？')} close={()=>setConfirm('')}>
      <div className="cs-modal-body">{t(confirm==='reset'?'将撤销对本版笔记的手工修改。其他版本和自由画布不受影响。':'本次输入还没有保存。')}</div>
      <footer className="cs-modal-footer"><Button onClick={()=>setConfirm('')}>{t(confirm==='reset'?'取消':'继续编辑')}</Button>
        <Button onClick={()=>{
          setConfirm('');
          if(confirm==='reset')void save({version:manual.version,reset:true});
          else if(confirm==='leave')back();
          else command('discard');
        }}>{t(confirm==='reset'?'恢复原稿':'放弃修改')}</Button>
      </footer>
    </Modal>:confirm==='follow'?<Modal title={t('开启自动更新')} close={()=>setConfirm('')}>
      <div className="cs-modal-body nb-consent"><strong>{sessionName||notebookName}</strong><p>{t('此会话有新内容时，DSH 会将脱敏会话和笔记原稿发给官方 Flash，增量整理并重新审视整份笔记，按用量计费。自动更新不沿用手动整理的预算上限，可在整理详情中关闭。')}</p></div>
      <footer className="cs-modal-footer"><Button onClick={()=>setConfirm('')}>{t('取消')}</Button><Button className="primary" onClick={()=>action('follow',{enabled:true})}>{t('允许自动更新')}</Button></footer>
    </Modal>:confirm&&!running&&<BudgetDialog key={id+confirm} api={api} id={id} mode={mode} restart={restart}
      prior={resume?job:null} rev={data?.loadedRev} name={sessionName||notebookName} close={()=>setConfirm('')} disabled={pending}
      start={(budgetYuan,quote)=>action('start',{mode,authorized:true,budgetYuan,...(mode==='synthesis'&&{quote}),...(restart&&{restart:true})})}/>}
  </section>;
}
