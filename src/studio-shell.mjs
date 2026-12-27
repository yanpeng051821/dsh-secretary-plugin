import './notebook-frame-theme.mjs';
import { setStudioLocale, t } from './studio-locale.mjs';
// This module is bundled into an opaque-origin iframe. It has no DSH API or credentials.
export function start(mount){
  const parentWindow=window.parent;
  const post=(kind,data={})=>parentWindow.postMessage({kind,...data},'*');
  const container=document.getElementById('editor');
  function download(blob,filename){
    if(!(blob instanceof Blob))throw new TypeError(t('文件生成失败'));
    const a=document.createElement('a');
    a.download=String(filename).replace(/[\\/:*?"<>|\u0000-\u001f]/g,'_');
    a.href=URL.createObjectURL(blob);
    a.click();
    setTimeout(()=>URL.revokeObjectURL(a.href),60000);
  }
  const save=draft=>post('studio-save',{draft});
  const restore=()=>post('studio-restore');
  // A frame is an independent focus scope. Commit pending text here before
  // allowing a save or a navigation in the host, in postMessage order.
  let flush;
  document.addEventListener('keydown',e=>{
    if(!(e.metaKey||e.ctrlKey)||e.altKey||e.shiftKey||e.key.toLowerCase()!=='s')return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if(!e.repeat&&!e.isComposing)post('studio-save-request');
  },true);
  window.addEventListener('message',e=>{
    if(e.source!==parentWindow)return;
    if(e.data?.type==='notebook-locale')return setStudioLocale(e.data.locale);
    if(e.data?.kind!=='studio-flush')return;
    const {id,manual}=e.data;
    try{
      if(!flush)throw Error();
      flush(manual);
      post('studio-flushed',{id});
    }catch{
      post('studio-flushed',{id,issue:t('请先完成编辑器中的操作，再保存。')});
    }
  });
  const receive=async ev=>{
    if(ev.source!==parentWindow||ev.data?.kind!=='studio-load')return;
    window.removeEventListener('message',receive);
    try{
      const {tree,markdown,draft}=ev.data;
      await mount({container,tree,markdown,draft,save,restore,download,onFlush:fn=>{flush=fn;}});
      post('studio-ready');
    }catch{
      post('studio-failed');
    }
  };
  window.addEventListener('message',receive);
  document.addEventListener('click',e=>{
    const a=e.target.closest?.('a');
    if(a&&(!a.hasAttribute('download')||!a.href.startsWith('blob:')))e.preventDefault();
  },true);
  document.addEventListener('dragover',e=>e.preventDefault());
  document.addEventListener('drop',e=>e.preventDefault());
  post('studio-mounted');
}
