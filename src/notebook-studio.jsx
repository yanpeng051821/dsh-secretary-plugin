import { useText } from './locale.mjs';
import {sendNotebookTheme,useNotebookTheme} from './notebook-theme.mjs';
import React,{useState,useEffect,useLayoutEffect,useRef,useCallback} from 'react';
import { ArrowLeft, Check, Expand, Minimize, RotateCcw, AlertCircle } from 'lucide-react';
import { Button, IconButton, Modal } from './ui.jsx';

const assets=new Map();
function asset(api,mode) {
  if(!assets.has(mode))assets.set(mode,api('notebook-editor?mode='+mode).then(r=>r.html).catch(e=>{assets.delete(mode);throw e;}));
  return assets.get(mode);
}

// Serialize writes per editor. An older iframe cannot target another source or batch.
function Editor({api,slot,setSave,exitGuard,manualSave}) {
  const t=useText();
  const frame=useRef(),[initial,setInitial]=useState(null),[ready,setReady]=useState(false);
  useNotebookTheme(frame);
  const [failure,setFailure]=useState(false),[reload,setReload]=useState(0);
  useEffect(()=>{
    let active=true,mounted=false,timer,version=0,queued,saving,issue,waiting,serial=0;
    setSave('正在打开');setFailure(false);setReady(false);setInitial(null);
    const {series,sourceId,batch,mode}=slot;
    const write=async()=>{
      clearTimeout(timer);
      if(saving)return saving;
      if(queued===undefined||issue)return;
      // Keep only the latest snapshot while a request is in flight. Never
      // advance the expected version until this particular write succeeds.
      saving=(async()=>{
        while(queued!==undefined&&!issue){
          const draft=queued;queued=undefined;
          if(active)setSave('保存中…');
          try{
            const result=await api('notebook-draft-save',{mode,series,sourceId,batch,version,draft});
            version=result.version;
          }catch(e){
            issue=e.message||'副本未保存，请重试。';
            if(queued===undefined)queued=draft;
            if(active)setSave({issue});
          }
        }
        if(active&&!issue)setSave('已保存');
      })();
      try{await saving;}finally{saving=null;}
    };
    const flush=async(manual=false)=>{
      if(manual)issue=null;
      do {await write();} while(!issue&&(saving||queued!==undefined));
      return !issue;
    };
    const warn=e=>{if(saving||queued!==undefined||waiting||issue){e.preventDefault();e.returnValue='';}};
    // The frame acknowledges the last editor event before we drain writes.
    // A delayed frame cannot make an unsaved edit look successful.
    exitGuard.current=async manual=>{
      if(!mounted||!frame.current)return !manual;
      const id=++serial;
      const error=await new Promise(resolve=>{
        const timeout=setTimeout(()=>waiting?.finish('编辑器没有响应，请重试。'),5000);
        waiting={id,finish:message=>{clearTimeout(timeout);waiting=null;resolve(message);}};
        frame.current.contentWindow.postMessage({kind:'studio-flush',id,manual},'*');
      });
      if(!active)return false;
      if(error){setSave({issue:error});return false;}
      return flush(manual);
    };
    const receive=ev=>{
      if(!frame.current||ev.source!==frame.current.contentWindow||ev.origin!=='null')return;
      const {kind,draft}=ev.data??{};
      if(kind==='studio-save'&&draft){
        queued=draft;
        if(!issue)setSave('未保存');
        clearTimeout(timer);timer=setTimeout(write,420);
      }
      if(kind==='studio-restore'){
        queued=null;
        flush(true).then(ok=>{if(ok&&active)setReload(n=>n+1);});
      }
      if(kind==='studio-save-request')void manualSave();
      if(kind==='studio-flushed'&&waiting&&waiting.id===ev.data.id)waiting.finish(ev.data.issue);
      if(kind==='studio-failed'){setFailure(true);setSave('打开失败');}
      if(kind==='studio-ready'){
        mounted=true;
        setReady(true);
        setSave(version?'已保存':'本地副本');
      }
    };
    window.addEventListener('message',receive);
    window.addEventListener('beforeunload',warn);
    const q=new URLSearchParams({series,sourceId,batch,mode});
    Promise.all([asset(api,slot.mode),api('notebook-draft?'+q)]).then(([html,doc])=>{
      if(!active)return;
      version=doc.version;
      setInitial({html,doc});
    }).catch(()=>{if(active){setFailure(true);setSave('打开失败');}});
    return ()=>{
      active=false;waiting?.finish();void write();
      window.removeEventListener('message',receive);
      window.removeEventListener('beforeunload',warn);
    };
  },[slot,api,exitGuard,setSave,manualSave,reload]);
  function load(){
    sendNotebookTheme(frame.current,t.language);
    const {tree,markdown,draft}=initial.doc;
    frame.current.contentWindow.postMessage({kind:'studio-load',tree,markdown,draft},'*');
  }
  return <>
    {!ready&&!failure&&<div className="nb-studio-wait" role="status">{t('正在打开导图…')}</div>}
    {failure?<div className="cs-empty"><AlertCircle size={20}/>{t('导图编辑器未能打开')}<Button icon={RotateCcw} onClick={()=>setReload(n=>n+1)}>{t('重试')}</Button></div>:
      initial&&<iframe className="nb-reader" title={t(slot.mode==='simple'?'可视化编辑':'Markdown 编辑')} ref={frame} sandbox="allow-scripts allow-downloads" srcDoc={initial.html} onLoad={load}/>}
  </>;
}

export function NotebookStudio({api,target,close}){
  const t=useText();
  const [slot,setSlot]=useState({...target,mode:target.mode||'simple'}),[save,setSave]=useState('正在打开'),[wide,setWide]=useState(false);
  const area=useRef(),frameArea=useRef(),busy=useRef(false);
  const [intent,setIntent]=useState(null),[request,setRequest]=useState(''),exitGuard=useRef(async()=>true);
  const leave=mode=>{
    if(mode==='close')close();
    else setSlot({...target,mode});
  };
  const manualSave=useCallback(async()=>{
    if(busy.current)return;
    busy.current=true;setRequest('save');setSave('保存中…');
    try{await exitGuard.current(true);}
    finally{busy.current=false;setRequest('');}
  },[]);
  const switchTo=async mode=>{
    if(mode===slot.mode||busy.current)return;
    busy.current=true;setRequest(mode);
    try{
      if(await exitGuard.current(false))leave(mode);
      else setIntent(mode);
    }finally{busy.current=false;setRequest('');}
  };
  useEffect(()=>{
    const sync=()=>setWide(document.fullscreenElement===area.current);
    document.addEventListener('fullscreenchange',sync);
    const hotkey=e=>{
      if(e.key==='Escape')setWide(false);
      if((e.metaKey||e.ctrlKey)&&!e.altKey&&!e.shiftKey&&e.key.toLowerCase()==='s'){
        e.preventDefault();e.stopImmediatePropagation();
        if(!e.isComposing&&!e.repeat&&!intent)void manualSave();
      }
    };
    document.addEventListener('keydown',hotkey,true);
    return ()=>{document.removeEventListener('keydown',hotkey,true);document.removeEventListener('fullscreenchange',sync);};
  },[manualSave,intent]);
  async function expand(){
    try{
      if(document.fullscreenElement===area.current)await document.exitFullscreen();
      else if(area.current?.requestFullscreen)await area.current.requestFullscreen();
      else setWide(!wide);
    }catch{setWide(!wide);}
  }
  const leaving=!!request&&request!=='save';
  useLayoutEffect(()=>{frameArea.current.inert=leaving;},[leaving]);
  return <section ref={area} className={'nb-studio'+(wide?' wide':'')} aria-label={t('导图编辑')}>
    <header className="nb-tools">
      <button className="nb-studio-back" title={t('返回导图')} aria-label={t('返回导图')} disabled={!!request} onClick={()=>switchTo('close')}><ArrowLeft size={16}/><span>{t('返回导图')}</span></button>
      <div className="nb-choice" aria-label={t('编辑方式')} role="group">
        <button title={t('可视化编辑 · SimpleMindMap')} disabled={!!request} aria-pressed={slot.mode==='simple'} onClick={()=>switchTo('simple')}>{t('画布')}</button>
        <button title={t('Markdown 编辑 · Markmap')} disabled={!!request} aria-pressed={slot.mode==='markmap'} onClick={()=>switchTo('markmap')}>Markdown</button>
      </div>
      <span className="nb-edit-title">{slot.title}</span>
      <span className="nb-save" role="status" title={t('仅保存在本机。画布与 Markdown 各有副本，笔记保持不变。')}>{save.issue?<><AlertCircle size={14}/>{t('未保存')}</>:<>{save==='已保存'&&<Check size={14}/>}{t(save)}</>}</span>
      <Button className="primary" aria-keyshortcuts="Meta+s Control+s" disabled={!!request||save==='正在打开'||save==='打开失败'} onClick={manualSave} title={t('保存当前副本 (⌘ / Ctrl + S)')}>{t('保存')}</Button>
      <IconButton title={t(wide?'退出专注':'专注编辑')} icon={wide?Minimize:Expand} onClick={expand}/>
    </header>
    {save.issue&&<div className="cs-error" role="alert">{t.message(save.issue)}</div>}
    <div className="nb-studio-frame" ref={frameArea}>
      <Editor api={api} key={slot.mode} slot={slot} setSave={setSave} exitGuard={exitGuard} manualSave={manualSave}/>
    </div>
    {intent&&<Modal title={t('仍有未保存的改动')} close={()=>setIntent(null)}>
      <div className="cs-modal-body">{t.message(save.issue)} {t('离开会丢失本页尚未保存的编辑。')}</div>
      <footer className="cs-modal-footer"><Button onClick={()=>setIntent(null)}>{t('继续编辑')}</Button>
        <Button onClick={()=>{leave(intent);setIntent(null);}}>{t('放弃未保存的改动')}</Button></footer>
    </Modal>}
  </section>;
}
