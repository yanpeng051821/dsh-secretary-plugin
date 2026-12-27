import { readFile } from 'node:fs/promises';
import { fail } from './store.mjs';
import { digest } from './sources.mjs';
import { editedEdition } from './session-notebook-edits.mjs';
import { finalOutline } from './session-notebook-export.mjs';

const editors = new Set(['simple','markmap']);
const assets = new Map();
export async function studioAsset(mode) {
  if(!editors.has(mode))fail('invalid','未知编辑模式');
  if(!assets.has(mode)){
    const asset=await readFile(new URL('../dist/studio-'+mode+'.html',import.meta.url),'utf8');
    assets.set(mode,asset);
  }
  return assets.get(mode);
}

// Build a title-only outline for the two editors. Body and checks stay on the matching node.
export function studioSource(doc) {
  const lines=[];
  function convert(node,path,depth){
    const text=node.title;
    const note=[node.body,...(node.facts?.map(f=>'• '+f)??[])].filter(Boolean).join('\n\n');
    lines.push('#'.repeat(depth)+' '+text.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replace(/[\\[\]*_`~]/gu,'\\$&'));
    const data={text,uid:'note-'+path};
    if(note)data.note=note;
    const children=node.children.map((kid,i)=>convert(kid,path+'-'+i,depth+1));
    return {data,children};
  }
  const root=finalOutline(doc);
  if(!doc.synthesis && Object.keys(doc.items).length===1 && !doc.main.some(w=>w.edited || w.parts.some(p=>p.edited))) {
    let last=root;
    while(last.children.length===1)last=last.children[0];
    root.children=[last];
  }
  const tree=convert(root,'0',1);
  return {tree,markdown:lines.join('\n\n')};
}

function slot(notebooks,{mode,sourceId,series,batch}){
  if(!editors.has(mode)||!Number.isSafeInteger(batch)||typeof series!=='string'||!series)
    fail('invalid','无效的导图版本');
  const doc=editedEdition(notebooks,{sourceId,series,batch});
  return {key:digest([sourceId,series,batch,mode]),doc};
}
function dbFor(notebooks){
  const db=notebooks.db;
  db.exec('CREATE TABLE IF NOT EXISTS notebook_drafts (slot TEXT PRIMARY KEY, version INTEGER NOT NULL, updated INTEGER NOT NULL, json TEXT)');
  return db;
}
export function getStudio(notebooks,args){
  const {key,doc}=slot(notebooks,args);
  const row=dbFor(notebooks).prepare('SELECT * FROM notebook_drafts WHERE slot=?').get(key);
  return {...studioSource(doc),version:row?.version??0,updated:row?.updated,draft:row?.json?JSON.parse(row.json):null};
}
function allowed(value,depth=0) {
  if(depth>140)return false;
  if(value && typeof value==='object'){
    return Object.entries(value).every(([k,v])=>!['__proto__','constructor','prototype'].includes(k)&&allowed(v,depth+1));
  }
  return true;
}
export function saveStudio(notebooks,args) {
  const {key}=slot(notebooks,args),{version,draft,mode}=args;
  if(!Number.isSafeInteger(version)||version<0)fail('invalid','编辑稿版本号无效');
  if(draft!==null && (!draft||typeof draft!=='object'||Array.isArray(draft)||!allowed(draft)||
    (mode==='simple'?!draft.root?.data||typeof draft.root.data.text!=='string':typeof draft.markdown!=='string')))
    fail('invalid','编辑稿格式无效');
  const json=draft===null?null:JSON.stringify(draft);
  if(json&&Buffer.byteLength(json)>4*1024*1024)fail('too-large','编辑稿超过 4 MB，请先导出到本地。');
  const db=dbFor(notebooks),updated=Date.now();
  const result=version===0?db.prepare('INSERT OR IGNORE INTO notebook_drafts VALUES(?,1,?,?)').run(key,updated,json):
    db.prepare('UPDATE notebook_drafts SET json=?,version=version+1,updated=? WHERE slot=? AND version=?').run(json,updated,key,version);
  if(result.changes!==1)fail('conflict','其他窗口已保存新版。请先导出本页副本，再重新打开。');
  return {version:version+1,updated};
}
