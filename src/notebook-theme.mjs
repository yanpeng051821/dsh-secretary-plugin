import {useEffect} from 'react';
import {useText} from './locale.mjs';

// Opaque frames do not inherit custom properties. Pass only the host's visual aliases.
const names=['label-primary','label-secondary','label-tertiary','label-primary-foreground','bg-base','bg-layer-1','bg-skeleton','bg-module-platform','border-l1','border-l2','border-l3','state-business-primary'];
export function sendNotebookTheme(frame,locale){
  if(!frame?.contentWindow)return;
  if(locale)frame.contentWindow.postMessage({type:'notebook-locale',locale},'*');
  const style=getComputedStyle(frame);
  const values={};
  for(const alias of names){
    const key='--dsw-alias-'+alias;
    const value=style.getPropertyValue(key).trim();
    if(value&&CSS.supports('color',value))values[key]=value;
  }
  values['--notebook-font']=getComputedStyle(frame.closest('.cs-app')||document.body).fontFamily;
  frame.contentWindow.postMessage({kind:'notebook-theme',values},'*');
}
export function useNotebookTheme(ref){
  const {language}=useText();
  useEffect(()=>{
    ref.current?.contentWindow?.postMessage({type:'notebook-locale',locale:language},'*');
  },[ref,language]);
  useEffect(()=>{
    const sync=()=>sendNotebookTheme(ref.current);
    const observer=new MutationObserver(sync);
    for(let n=ref.current?.parentElement??document.body;n;n=n.parentElement)
      observer.observe(n,{attributes:true,attributeFilter:['class','style','data-theme','data-color-scheme']});
    const media=matchMedia('(prefers-color-scheme: dark)');
    media.addEventListener('change',sync);
    return ()=>{observer.disconnect();media.removeEventListener('change',sync);};
  },[ref]);
}
