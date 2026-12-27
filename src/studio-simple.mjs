import MindMap from 'simple-mind-map/index.js';
import Drag from 'simple-mind-map/src/plugins/Drag.js';
import Select from 'simple-mind-map/src/plugins/Select.js';
import KeyboardNavigation from 'simple-mind-map/src/plugins/KeyboardNavigation.js';
import AssociativeLine from 'simple-mind-map/src/plugins/AssociativeLine.js';
import OuterFrame from 'simple-mind-map/src/plugins/OuterFrame.js';
import Painter from 'simple-mind-map/src/plugins/Painter.js';
import TouchEvent from 'simple-mind-map/src/plugins/TouchEvent.js';
import Search from 'simple-mind-map/src/plugins/Search.js';
import MiniMap from 'simple-mind-map/src/plugins/MiniMap.js';
import Export from 'simple-mind-map/src/plugins/Export.js';
import ExportPDF from 'simple-mind-map/src/plugins/ExportPDF.js';
import { layoutPreview, layoutStyles } from './studio-layouts.mjs';
import { layoutList, CONSTANTS, noneRichTextNodeLineHeight } from 'simple-mind-map/src/constants/constant.js';
import { nodeIconList } from 'simple-mind-map/src/svg/icons.js';
import nodeContents from 'simple-mind-map/src/core/render/node/nodeCreateContents.js';
import JSZip from 'jszip';
import { label as ui, locale, t } from './studio-locale.mjs';

for (const p of [Drag,Select,KeyboardNavigation,AssociativeLine,OuterFrame,Painter,TouchEvent,Search,MiniMap,Export,ExportPDF]) {
  MindMap.usePlugin(p);
}

// Provide balanced *display* lines through the library's specifyText hook.
// Stored titles, indexed text and editable text never contain these breaks.
const createText=nodeContents.createTextNode;
const measure=document.createElement('canvas').getContext('2d');
nodeContents.createTextNode=function(value){
  const title=typeof value==='string'?value:this.getData('text');
  const size=this.getStyle('fontSize',false);
  measure.font=this.getStyle('fontWeight',false)+' '+size+'px '+font;
  const width=s=>measure.measureText(s).width;
  const max=this.mindMap.opt.textAutoWrapWidth-10;
  const lines=title.split('\n').flatMap(line=>{
    const total=width(line);
    if(total<=max || line.length>400) return [line];
    const target=total/Math.ceil(total/max);
    const out=[];
    let part='';
    for(const word of line.match(/[a-zA-Z0-9_.%/-]+|./gu)??[]){
      const next=part+word;
      if(part && (width(next)>max || width(part)>=target-size*.4 && !/^[，。；：、）】》]/u.test(word))) {
        out.push(part);part='';
      }
      part+=word;
    }
    if(part) out.push(part);
    return out;
  });
  return createText.call(this,lines.join('\n'));
};

const colors = {
  默认:['#0f1115','#f3f4f6','#b5bbc3'],
  松石:['#17674f','#e5f3ee','#78b09d'], 靛青:['#3556a2','#e7eeff','#879fd4'],
  紫藤:['#6a4c9b','#f1ebfa','#b49bdb'], 陶土:['#a54a29','#ffefe6','#d5967c'],
  墨灰:['#303d42','#eef2f4','#93a2ac'], 海蓝:['#086481','#e3f4f8','#77adbf']
};
const font = '-apple-system, BlinkMacSystemFont, system-ui, "PingFang SC", "Microsoft Yahei", sans-serif';
// SVG colours must also resolve outside the iframe in downloaded files.
function nativeColors(){
  const style=getComputedStyle(document.querySelector('.sm-studio'));
  const read=name=>style.getPropertyValue(name).trim();
  return {paper:read('--paper'),ink:read('--ink'),inverse:read('--inverse'),accent:read('--accent'),secondary:read('--secondary')};
}
function theme(name) {
  const host=nativeColors(), native=name==='默认';
  const [ink,light,line]=colors[name];
  const dark=host.paper.startsWith('#') ? parseInt(host.paper.slice(1,3),16)<120 :
    Number(host.paper.match(/[0-9]+/)?.[0])<120;
  const main=native?host.ink:ink;
  const sub=native?(dark?'#34363b':light):light;
  const narrow=matchMedia('(max-width:530px)').matches;
  const base={fontFamily:font,shape:'rectangle',borderWidth:0,borderRadius:8};
  return {
    backgroundColor:host.paper,lineStyle:'curve',lineColor:native&&dark?'#656973':line,lineWidth:1.45,
    associativeLineColor:host.accent,associativeLineTextColor:host.ink,generalizationLineColor:main,iconSize:16,
    root:{...base,fillColor:main,fontSize:19,fontWeight:'bold',color:native?host.inverse:'#fff',paddingX:narrow?11:20,paddingY:13,borderRadius:10},
    second:{...base,fillColor:sub,fontSize:16,fontWeight:'bold',color:main,paddingX:narrow?10:15,paddingY:9,marginX:narrow?36:70,marginY:24},
    node:{...base,fillColor:host.paper,fontSize:14,color:host.ink,paddingX:11,paddingY:6,marginX:48,marginY:12},
    generalization:{...base,fontSize:14,fillColor:sub,color:main},
  };
}

const check = (ok,message='文件结构不完整，请检查格式。') => { if (!ok) throw new Error(t(message)); };
const escape = s => s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
const idPattern = /^[a-z0-9_-]{1,128}$/iu;
const validId = id => typeof id === 'string' && idPattern.test(id) && !Object.hasOwn(Object.prototype,id);
const makeId = () => Array.from(crypto.getRandomValues(new Uint32Array(4)),x=>x.toString(16).padStart(8,'0')).join('');
const markers = new Set(nodeIconList.flatMap(group=>group.list.map(x=>group.type+'_'+x.name)));
const text = value => typeof value === 'string' ? value : '';
const array = value => Array.isArray(value) ? value : [];
const sizeLimit = 6*1024*1024;
const inRange = (v,a,b) => Number.isFinite(v) && v>=a && v<=b;

// Draft and import use the same allowlist. No input-controlled HTML, theme
// object, SVG, image URL, font declaration or executable format reaches SMM.
function normalize(input,collapse=false) {
  const seen = new Set();
  let count = 0;
  function topic(t,depth=0) {
    check(++count<=1800 && depth<52,'导图超过 1800 个节点或 52 层，请拆分后导入。');
    const d=t?.data;
    check(typeof d?.text==='string' && d.text.length<=6000 && (!t.children || Array.isArray(t.children)));
    const uid=validId(d.uid)&&!seen.has(d.uid) ? d.uid : makeId();
    seen.add(uid);
    const data={uid,text:d.text,expand:depth===0 || (d.expand!==false && !(collapse && depth>=1))};
    if (text(d.note)) data.note=d.note;
    for (const k of ['fillColor','color','borderColor','lineColor']) {
      if (/^#[a-f0-9]{6}$/iu.test(text(d[k]))) data[k]=d[k];
    }
    if (Object.values(CONSTANTS.SHAPE).includes(d.shape)) data.shape=d.shape;
    if (['bold','normal'].includes(d.fontWeight)) data.fontWeight=d.fontWeight;
    if (['italic','normal'].includes(d.fontStyle)) data.fontStyle=d.fontStyle;
    if (['underline','line-through','none'].includes(d.textDecoration)) data.textDecoration=d.textDecoration;
    for (const [k,min,max] of [['fontSize',10,48],['borderWidth',0,6],['customTextWidth',20,1000],
      ['customLeft',-30000,30000],['customTop',-30000,30000]]) {
      if(inRange(d[k],min,max)) data[k]=d[k];
    }
    if (['left','right'].includes(d.dir)) data.dir=d.dir;
    if (Array.isArray(d.icon)) data.icon=d.icon.filter(x=>markers.has(x)).slice(0,8);
    if (Array.isArray(d.tag)) data.tag=d.tag.map(text).filter(Boolean).map(t=>t.slice(0,120)).slice(0,12);
    if (validId(d.outerFrame?.groupId)) data.outerFrame={groupId:d.outerFrame.groupId,text:text(d.outerFrame.text)};
    const children=array(t.children).map(c=>topic(c,depth+1));
    if (d.generalization) {
      const list=Array.isArray(d.generalization)?d.generalization:[d.generalization];
      data.generalization=list.filter(g=>text(g?.text)).slice(0,50).map(g=>{
        const item=topic({data:{text:g.text,uid:g.uid,note:g.note}},depth+1).data;
        const [a,b]=array(g.range);
        if(Number.isInteger(a)&&Number.isInteger(b)&&0<=a&&a<=b&&b<children.length) item.range=[a,b];
        return item;
      });
    }
    const targets=array(d.associativeLineTargets).filter(validId).slice(0,100);
    if(targets.length){
      data.associativeLineTargets=targets;
      data.associativeLineText=Object.fromEntries(targets.map(id=>[id,text(d.associativeLineText?.[id])]));
      const offsets=array(d.associativeLineTargetControlOffsets);
      if(offsets.length===targets.length && offsets.every(pair=>array(pair).length===2 && pair.every(p=>
        inRange(p?.x,-1e5,1e5)&&inRange(p?.y,-1e5,1e5)))) {
        data.associativeLineTargetControlOffsets=offsets.map(pair=>pair.map(({x,y})=>({x,y})));
      }
      const point=p=>['left','right','top','bottom'].includes(p?.dir)&&inRange(p.range,-1e5,1e5)?{dir:p.dir,range:p.range}:undefined;
      data.associativeLinePoint=array(d.associativeLinePoint).slice(0,targets.length).map(p=>
        ({startPoint:point(p?.startPoint),endPoint:point(p?.endPoint)}));
    }
    return {data,children};
  }
  const root=topic(input?.root ?? input);
  return {root,layout:layoutList.some(x=>x.value===input?.layout)?input.layout:'logicalStructure',
    palette:Object.hasOwn(colors,text(input?.palette))?input.palette:'默认'};
}

function outlineFromText(s,name,markdown) {
  const root={data:{text:name},children:[]},stack=[root];
  let inside=false;
  for (const line of s.split(/\r?\n/)) {
    if(markdown && /^\s*(?:~~~|```)/u.test(line)) {inside=!inside; continue;}
    if(!line.trim()) continue;
    const m=markdown && line.match(/^(#{1,6})\s+(.+)/u);
    if(markdown && (!m||inside)) {
      const d=stack.at(-1).data;
      d.note=(d.note?d.note+'\n':'')+line;
      continue;
    }
    const n=markdown ? m[1].length : 1+Math.floor(line.match(/^\s*/u)[0].replaceAll('\t','  ').length/2);
    stack.length=Math.min(stack.length,n);
    const item={data:{text:markdown?m[2].trim():line.trim()},children:[]};
    stack.at(-1).children.push(item);
    stack.push(item);
  }
  if(root.data.note&&!root.children.length) root.children.push({data:{text:name,note:root.data.note},children:[]});
  check(root.children.length);
  return root.children.length===1 ? root.children[0] : root;
}

async function xmindInput(file) {
  const zip=await JSZip.loadAsync(await file.arrayBuffer());
  const entry=zip.file('content.json');
  check(entry,'仅支持含 content.json 的新版 XMind 文件。');
  const value=await new Promise((resolve,reject)=>{
    const stream=entry.internalStream('uint8array'), decoder=new TextDecoder();
    let bytes=0,output='';
    stream.on('data',chunk=>{
      bytes+=chunk.length;
      if(bytes>sizeLimit) {stream.pause();reject(new Error(t('解压后的内容超过 6 MB。')));return;}
      output+=decoder.decode(chunk,{stream:true});
    }).on('error',reject).on('end',()=>resolve(output+decoder.decode())).resume();
  });
  const sheet=JSON.parse(value)[0], nodes=new Map();
  function walk(node,depth=0){
    check(node&&depth<52);
    const data={uid:node.id,text:text(node.title)||t('未命名'),note:text(node.notes?.plain?.content),tag:node.labels,expand:node.branch!=='folded'};
    nodes.set(node.id,data);
    return {data,children:array(node.children?.attached).map(c=>walk(c,depth+1))};
  }
  const root=walk(sheet?.rootTopic);
  for(const r of array(sheet.relationships)){
    const d=nodes.get(r?.end1Id);
    if(!d||!nodes.has(r.end2Id)||!validId(r.end2Id)) continue;
    (d.associativeLineTargets??=[]).push(r.end2Id);
    (d.associativeLineText??={})[r.end2Id]=text(r.title);
  }
  return root;
}

async function xmindOutput(root) {
  const zip=new JSZip(),id=makeId(),relationships=[],ids=new Set();
  function topic({data:d,children}) {
    ids.add(d.uid);
    const node={id:d.uid,title:d.text,structureClass:'org.xmind.ui.logic.right',children:{attached:children.map(topic)}};
    const notes=[d.note,...array(d.generalization).map(g=>t('概要')+'　'+g.text)].filter(Boolean).join('\n\n');
    if(notes) node.notes={plain:{content:notes},realHTML:{content:escape(notes)}};
    if(d.tag?.length) node.labels=d.tag;
    for (const target of array(d.associativeLineTargets)) relationships.push({
      id:makeId(),end1Id:d.uid,end2Id:target,title:text(d.associativeLineText?.[target])
    });
    return node;
  }
  const rootTopic={class:'topic',...topic(root)};
  const put=(name,value)=>zip.file(name,JSON.stringify(value));
  put('content.json',[{id,class:'sheet',title:root.data.text,rootTopic,
    relationships:relationships.filter(r=>ids.has(r.end2Id)&&r.end1Id!==r.end2Id)}]);
  put('metadata.json',{activeSheetId:id,dataStructureVersion:'2',layoutEngineVersion:'3',creator:{name:t('DSH 秘书')}});
  put('manifest.json',{'file-entries':{'content.json':{},'metadata.json':{}}});
  return zip.generateAsync({type:'blob',compression:'DEFLATE'});
}

function outlineText(root,markdown) {
  const lines=[];
  const plain=s=>s.replace(/\s+/gu,' ').trim();
  function write({data:d,children},depth){
    const title=plain(d.text);
    if(markdown){
      const md=s=>escape(s).replace(/[\\[\]]/gu,'\\$&').replace(/^(\s*)#/gmu,'$1\\#');
      lines.push((depth<6?'#'.repeat(depth+1)+' ':'  '.repeat(depth-6)+'- ')+md(title));
      if(d.note) lines.push(md(d.note));
      for(const s of array(d.generalization)) lines.push('> '+t('概要')+'　'+md(s.text));
    } else lines.push('\t'.repeat(depth)+title);
    children.forEach(c=>write(c,depth+1));
  }
  write(root,0);
  return lines.join(markdown?'\n\n':'\n')+'\n';
}

const paths={
  undo:'M9 4 4 9l5 5M4 9h10a6 6 0 0 1 0 12h-4',redo:'m15 4 5 5-5 5m5-5H10a6 6 0 0 0 0 12h4',
  child:'M4 4v10a3 3 0 0 0 3 3h3m6-5v10m-5-5h10M3 3h8v5H3z',
  sibling:'M4 4h16v6H4zM4 17h7m6-4v8m-4-4h8',more:'M4 12h1m6 0h1m6 0h1',
  node:'M4 5h5v5H4zm11 9h5v5h-5zM6 10v4a3 3 0 0 0 3 3h6m0-10h6m-3-3v6',
  note:'M5 3h14v12l-6 6H5zM13 21v-6h6M9 8h6M9 12h3',
  layout:'M2 9h6v6H2zm13-6h7v5h-7zm0 13h7v5h-7zM8 12h3m4-7h-2q-2 0-2 2v10q0 2 2 2h2',
  style:'M4 4h16v6H4zm13 6v4h-5v6M10 17h4v5h-4z',
  relation:'M4 6h5c10 0-4 12 6 12h5m-4-4 4 4-4 4M4 3a3 3 0 1 0 0 6 3 3 0 0 0 0-6',
  search:'M16 16l5 5m-3-11a8 8 0 1 1-16 0 8 8 0 1 1 16 0',
  files:'M4 3h11l5 5v13H4zM14 3v6h6M8 13h8m-8 4h5',
  fit:'M3 9V4h6m6 0h6v5m0 6v5h-6m-6 0H3v-5',fold:'m7 3 5 5 5-5M4 12h16m-13 9 5-5 5 5',
  expand:'m7 8 5-5 5 5M4 12h16m-13 4 5 5 5-5',
  map:'M2 5 9 3l6 3 7-2v15l-7 2-6-3-7 2zm7-2v15m6-12v15',
  minus:'M4 12h16',plus:'M4 12h16m-8-8v16',close:'M6 6l12 12M6 18 18 6',
  prev:'m7 15 5-5 5 5',next:'m7 9 5 5 5-5',down:'m7 10 5 5 5-5',
  shrink:'M9 3v6H3m12-6v6h6M9 21v-6H3m12 6v-6h6',
  tag:'M3 3h9l9 9-9 9-9-9zm5 5h.2',help:'M12 2a10 10 0 1 0 0 20 10 10 0 1 0 0-20m-3 7a3 3 0 1 1 5 2c-1 1-2 1-2 3m0 3h.1',
};
const icon = key => '<svg class="si" width="17" height="17" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="'+paths[key]+'"/></svg>';
const style=`
.sm-studio {
  --ink:var(--dsw-alias-label-primary,#0f1115);--secondary:var(--dsw-alias-label-secondary,#61666b);
  --hint:var(--dsw-alias-label-tertiary,#81858c);--paper:var(--dsw-alias-bg-base,#fff);
  --layer:var(--dsw-alias-bg-layer-1,#fff);--hover:var(--dsw-alias-bg-skeleton,#0000000a);
  --line:var(--dsw-alias-border-l2,#0000001a);--accent:var(--dsw-alias-state-business-primary,#4176e6);
  --inverse:var(--dsw-alias-label-primary-foreground,#fff);--sh:0 4px 14px #0000000a,0 1px 3px #00000008;
  position:relative;display:flex;flex-direction:column;background:var(--paper);color:var(--ink);
  overflow:hidden;font:13px/1.5 -apple-system,BlinkMacSystemFont,system-ui,"PingFang SC",sans-serif
}
.sm-studio *{box-sizing:border-box}.sm-studio [hidden]{display:none!important}
.sm-studio :is(button,input,select,textarea){font:inherit;color:inherit}
.sm-studio button{display:inline-flex;align-items:center;justify-content:center;gap:6px;cursor:pointer;white-space:nowrap;height:32px;padding:0 9px;border:none;background:transparent;border-radius:8px;flex-shrink:0}
.sm-studio button:hover,.sm-studio button[aria-pressed=true],.sm-studio button[aria-expanded=true]{background:var(--hover);color:var(--ink)}
.sm-studio button:disabled{opacity:.34;pointer-events:none}
.sm-studio button.primary{background:var(--ink);color:var(--inverse);padding:0 13px;font-weight:500}
.sm-studio button.primary:hover{opacity:.86}
.sm-studio button.danger{color:#ae4339}
.sm-studio .si{flex:none}.sm-studio .si+span+.si{width:13px;margin-left:-3px}
.sm-studio :focus-visible{outline:2px solid var(--accent);outline-offset:-2px}
.sm-studio .s-tools,.sm-studio .s-view,.sm-studio .s-find{display:flex;align-items:center;gap:3px;z-index:3;background:var(--layer);color:var(--secondary)}
.sm-studio .s-tools{padding:8px 14px;border-bottom:1px solid var(--line);min-height:49px;overflow-x:auto;scrollbar-width:thin}
.sm-studio .s-bar{width:1px;height:19px;background:var(--line);margin:0 4px;flex:none}
.sm-studio .s-canvas{flex:1;min-height:0;overflow:hidden;position:relative}
.sm-studio .s-view,.sm-studio .s-find,.sm-studio .s-mini,.sm-studio .s-menu{position:absolute;border-radius:10px;border:1px solid var(--line);box-shadow:var(--sh);padding:4px;background:var(--layer)}
.sm-studio .s-view{left:18px;bottom:17px;max-width:calc(100% - 36px);overflow:auto}
.sm-studio .s-view button{height:30px;font-size:13px;padding:0 7px}
.sm-studio .s-find{right:16px;top:62px;padding-left:10px}
.sm-studio .s-find input{width:min(200px,35vw);border:0;background:transparent;padding:6px}
.sm-studio small,.sm-studio kbd{color:var(--hint);font:12px/1.55 system-ui,sans-serif}
.sm-studio .s-menu{position:absolute;z-index:7;width:235px;max-width:calc(100% - 16px);padding:7px;overflow:auto;max-height:calc(100% - 68px);box-shadow:0 10px 36px  #00000012,0 2px 4px #00000008}
.sm-studio .s-menu>button{justify-content:space-between;width:100%;height:34px;font-size:13px}
.sm-studio .s-menu>small{display:block;padding:6px 9px 3px}.sm-studio .s-menu>small:not(:first-child){border-top:1px solid var(--line);margin-top:6px;padding-top:9px}
.sm-studio .s-menu .s-grid{display:flex;flex-wrap:wrap;gap:3px;padding:3px 4px}
.sm-studio .s-grid button{font-size:13px;height:32px;padding:0 8px}
.sm-studio .s-grid svg{width:20px;height:20px}
.sm-studio .s-grid .swatch{width:19px;height:19px;border-radius:6px;box-shadow:inset 0 0 0 1px var(--line)}
.sm-studio dialog{background:var(--layer);color:var(--ink);box-shadow:0 16px 55px #00000029;border:1px solid var(--line);border-radius:12px;padding:23px;width:min(470px,94%);max-height:92%;overflow:auto}
.sm-studio dialog::backdrop{background:#00000040}
.sm-studio dialog h3{margin:0 0 15px;font-size:17px}
.sm-studio dialog label{display:block;margin:13px 0;color:var(--secondary);font-size:13px}
.sm-studio dialog :is(textarea,input){width:100%;margin-top:6px;display:block;resize:vertical;padding:9px;background:var(--paper);border:1px solid var(--line);border-radius:8px;font-size:15px;line-height:1.6;color:var(--ink)}
.sm-studio dialog footer{display:flex;gap:7px;justify-content:flex-end;margin-top:18px}
/* The note editor has one scrolling text area. Keep actions in reach even in a short iframe. */
.sm-studio .smm-node-note:hover>rect{fill:var(--hover);rx:5px}
.sm-studio dialog.s-details[open]{
  --inset:clamp(16px,3vw,30px);display:flex;flex-direction:column;gap:14px;
  width:min(760px,94%);height:min(820px,84%);padding:0;overflow:hidden;border-radius:15px
}
.sm-studio dialog.s-details.wide[open]{width:min(1040px,97%);height:96%;max-height:96%}
.sm-studio .s-details header,.sm-studio .s-details footer{flex:none;display:flex;align-items:center;gap:8px;margin:0;padding:12px var(--inset)}
.sm-studio .s-details header{border-bottom:1px solid var(--line);color:var(--secondary)}
.sm-studio .s-details h3{display:none}
.sm-studio .s-details header button{width:32px;padding:0}
.sm-studio .s-details textarea{
  display:block;margin:0 var(--inset);width:auto;resize:none;min-width:0;padding:0;border:0;
  color:var(--ink);background:transparent;border-radius:0;outline:none;overflow-wrap:anywhere;caret-color:var(--accent)
}
.sm-studio .s-details textarea:focus-visible{outline:1px solid color-mix(in srgb,var(--accent) 28%,transparent);outline-offset:5px;border-radius:3px}
.sm-studio .s-details .s-heading{field-sizing:content;flex:1;margin:0;font-size:19px;font-weight:600;line-height:1.5;min-height:1.5em;max-height:min(4.5em,22dvh)}
.sm-studio .s-details .s-body{flex:1;min-height:0;line-height:1.85;font-size:16px;scrollbar-width:thin;overscroll-behavior:contain}
.sm-studio .s-details footer{border-top:1px solid var(--line)}
.sm-studio .s-details .s-tags{display:flex;align-items:center;margin:0 auto 0 0;gap:8px;min-width:0;flex:1}
.sm-studio .s-details .s-tags input{min-width:0;font-size:13px;padding:6px 8px;margin:0;border-color:transparent;background:transparent}
.sm-studio .s-details .s-tags input:hover{border-color:var(--line)}
.sm-studio .s-details .s-tags .si{flex:none}
@media(max-width:530px),(max-height:540px){
  .sm-studio dialog.s-details[open]{width:96%;height:96%;max-height:96%;gap:10px}
  .sm-studio .s-details :is(header,footer){padding-block:8px;gap:4px}
  .sm-studio .s-details .s-heading{font-size:18px}
  .sm-studio .s-details .s-tags{gap:0}
  .sm-studio .s-details .s-enlarge{display:none}
}
.sm-studio .s-toast{position:absolute;top:67px;left:50%;transform:translateX(-50%);max-width:86%;z-index:10;color:var(--inverse);background:var(--ink);padding:8px 16px;border-radius:9px;pointer-events:none;text-align:center}
.sm-studio .s-mini{right:18px;bottom:17px;width:180px;height:116px;overflow:hidden;padding:0;cursor:move;touch-action:none}
.sm-studio .s-mini img,.sm-studio .s-mini div{position:absolute;pointer-events:none}
.sm-studio .s-mini div{border:1px solid var(--accent);background:color-mix(in srgb,var(--accent) 10%,transparent)}
.sm-studio .s-tip{position:absolute;right:23px;bottom:25px;pointer-events:none;background:var(--paper);padding:2px 4px;border-radius:4px;max-width:36%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sm-studio .s-tools .s-overflow{display:none}
.sm-studio:lang(en) .s-menu>button{height:auto;min-height:34px;white-space:normal;text-align:left}
.sm-studio:lang(en) .s-menu kbd{white-space:nowrap}
.sm-studio:lang(en) dialog:not(.s-details) p{display:flex;justify-content:space-between;gap:8px;overflow-wrap:anywhere}
.sm-studio:lang(en) dialog:not(.s-details) kbd{text-align:right}
@media(max-width:1110px){.sm-studio:lang(en) .s-tools .aux span{display:none}}
@media(max-width:780px){.sm-studio:lang(en) .s-tools .si+span,.sm-studio:lang(en) .s-tools span+.si{display:none}}
@media(max-width:420px){.sm-studio .s-view button{padding-inline:4px}.sm-studio .s-find{right:8px;max-width:calc(100% - 16px)}.sm-studio .s-find input{min-width:0}.sm-studio .s-find small{white-space:nowrap}}
@media(max-width:960px){.sm-studio .s-tools button{padding:0 7px}.sm-studio .s-tip{display:none}.sm-studio .s-tools .aux span{display:none}}
@media(max-width:660px){.sm-studio .s-tools button{padding:0 6px}.sm-studio .s-tools .si+span,.sm-studio .s-tools span+.si,.sm-studio .s-view span{display:none}.sm-studio .s-tools{padding-inline:6px}.sm-studio .s-view{left:8px;max-width:calc(100% - 16px)}.sm-studio .s-mini{bottom:70px}}
@media(max-width:530px){
  .sm-studio .s-tools .s-extra,.sm-studio .s-tools .s-bar{display:none}
  .sm-studio .s-tools .s-overflow{display:inline-flex}
  .sm-studio .s-tools button{width:clamp(33px,10vw,41px);height:36px}
  .sm-studio .s-tools{padding-block:6px}
}
`;

function element(parent,name,cls='',value='') {
  const el=document.createElement(name);
  el.className=cls;
  if(value) ui(el,{text:value});
  parent.append(el);
  return el;
}
function button(parent,label,fn,{svg,cls='',caption=true,menu=false,hint}={}){
  const b=element(parent,'button',cls);
  b.type='button';
  ui(b,{'aria-label':label,title:hint||label});
  if(svg) b.insertAdjacentHTML('afterbegin',icon(svg));
  if(caption) element(b,'span','',label);
  if(menu) b.insertAdjacentHTML('beforeend',icon('down'));
  b.onclick=fn;
  return b;
}

// The library uses innerHTML in its two connector-label edit boxes. Keep
// labels as plain text and escape them only at that boundary.
function guardLabelEditor(plugin,defaultKey) {
  const show=plugin.showEditTextBox, hide=plugin.hideEditTextBox;
  let placeholder='';
  plugin.showEditTextBox=function(...args) {
    const read=this.getText;
    this.getText=(...params)=>{
      const value=read(...params);
      placeholder=value?'':this.mindMap.opt[defaultKey];
      return escape(value);
    };
    try {
      show(...args);
      this.textEditNode.oninput=()=>{placeholder='';};
    } finally {this.getText=read;}
  };
  // SMM discards text equal to the current default. Only discard the exact
  // untouched placeholder, even if the language changed during editing.
  plugin.hideEditTextBox=function(...args){
    if(!this.showTextEdit)return;
    const options=this.mindMap.opt, current=options[defaultKey];
    options[defaultKey]=placeholder;
    try {return hide(...args);} finally {options[defaultKey]=current;}
  };
}

// SVG titles use balanced lines, often much narrower than the global wrap
// limit. Size the plain-text overlay to the actual title, excluding icons
// and tags. Real-time layout remeasures the node without changing its data.
function fitTitleEditor(mind) {
  const edit=mind.renderer.textEdit;
  const show=edit.showEditTextBox;
  function align(){
    const node=edit.currentNode, box=edit.textEditNode;
    if(!edit.showTextEdit||!node||!box)return;
    const label=node._textData.node;
    // SMM hides the initial label with display:none. Keep it measurable
    // just as SMM does on subsequent keystrokes.
    label.show().opacity(0);
    const rect=label.node.getBoundingClientRect();
    const bounds=node.shapeNode.node.getBoundingClientRect();
    if(!bounds.width||!bounds.height)return;
    const scale=mind.view.scale;
    // Match SVG scaling. Fractional font sizes round each glyph differently.
    const fontSize=node.style.merge('fontSize');
    const line=fontSize*noneRichTextNodeLineHeight*scale;
    const height=Math.min(bounds.height,Math.max(line,rect.height)+2*scale);
    const top=Math.max(bounds.top,Math.min(bounds.bottom-height,rect.top+(rect.height-height)/2));
    const left=Math.max(bounds.left,Math.min(rect.left,bounds.right-2*scale));
    const width=Math.min(bounds.right-left,rect.width+2*scale);
    Object.assign(box.style,{
      left:left+'px',top:top+'px',width:width/scale+'px',height:height/scale+'px',
      minWidth:'0',minHeight:'0',maxWidth:'none',margin:'0',padding:'0',
      transform:'scale('+scale+')',transformOrigin:'top left',boxShadow:'none',
      fontSize:fontSize+'px',lineHeight:String(noneRichTextNodeLineHeight),
      overflow:'auto',scrollbarWidth:'none',whiteSpace:'pre-wrap',
      wordBreak:'normal',lineBreak:'auto',overflowWrap:'anywhere',textWrap:'balance'
    });
  }
  edit.showEditTextBox=function(params){
    show.call(this,params);
    align();
  };
  edit.updateTextEditNode=align;
  mind.on('view_data_change',align);
}

export async function mount({container,tree,draft,save,restore,download,onFlush}) {
  container.classList.add('sm-studio');
  container.replaceChildren();
  element(container,'style').textContent=style+layoutStyles;
  const tools=element(container,'div','s-tools'), canvas=element(container,'div','s-canvas');
  const view=element(container,'div','s-view'), find=element(container,'div','s-find');
  const menu=element(container,'div','s-menu'), toast=element(container,'div','s-toast');
  const mini=element(container,'div','s-mini'), tip=element(container,'small','s-tip','双击修改标题 · 拖动节点调整层级');
  const dialog=element(container,'dialog'), file=element(container,'input');
  toast.setAttribute('role','status');
  tools.setAttribute('role','toolbar');
  ui(tools,{'aria-label':'导图工具'});
  ui(canvas,{'aria-label':'思维导图'});
  file.type='file'; file.accept='.xmind,.md,.markdown,.json,.smm,.txt';
  file.hidden=menu.hidden=toast.hidden=mini.hidden=find.hidden=true;
  const lifetime=new AbortController();
  const listen=(el,type,fn,capture=false)=>el.addEventListener(type,fn,{signal:lifetime.signal,capture});
  let timer,miniTimer,anchor=null,skipSave=false,refit=false;
  function notify(message) {
    ui(toast,{text:message});
    toast.hidden=false;
    clearTimeout(timer); timer=setTimeout(()=>toast.hidden=true,3100);
  }
  function original() {
    const count=t=>1+array(t.children).reduce((n,c)=>n+count(c),0);
    return normalize(tree,count(tree)>28);
  }
  let initial;
  try {initial=draft ? normalize(draft) : original();}
  catch {initial=original();notify('这份草稿无法打开，当前显示原稿。');}
  let palette=initial.palette;
  // Wrap labels for two columns before fitting. Only the opening view has
  // a readability floor. The explicit overview still fits the entire tree.
  const compact=canvas.clientWidth<=530;
  const defaults=()=>({
    defaultInsertSecondLevelNodeText:t('新主题'),defaultInsertBelowSecondLevelNodeText:t('新分支'),
    defaultGeneralizationText:t('概要'),defaultAssociativeLineText:t('关联'),defaultOuterFrameText:t('外框')
  });
  const mind=new MindMap({
    el:canvas,data:initial.root,layout:initial.layout,themeConfig:theme(palette),fit:true,fitPadding:compact?15:58,
    addHistoryOnInit:false,maxHistoryCount:70,addHistoryTime:50,enableShortcutOnlyWhenMouseInSvg:false,
    alwaysShowExpandBtn:true,isShowExpandNum:false,expandBtnSize:19,hoverRectColor:nativeColors().accent,expandBtnStyle:{color:nativeColors().secondary,fill:nativeColors().paper,strokeColor:nativeColors().secondary},enableDblclickBackToRootNode:true,
    ...defaults(),
    openRealtimeRenderOnNodeTextEdit:true,selectTextOnEnterEditText:true,
    textAutoWrapWidth:compact?Math.max(104,Math.floor((canvas.clientWidth-126)/2)):318,enableFreeDrag:false,
    onlyPainterNodeCustomStyles:true,disabledClipboard:true,customHyperlinkJump:()=>{},
    noteIcon:{style:{size:24},icon:'<svg viewBox="0 0 24 24"><title>'+t('查看或编辑节点内容')+'</title>'+
      '<path fill-rule="evenodd" d="M5 3h9l5 5v13H5zM6.6 4.6v14.8h10.8V9.5H13V4.6zM14.5 5.7V8h2.3zM9 11h6v1.5H9zm0 3.6h4.5v1.5H9z"/></svg>'},
    customNoteContentShow:{show(){},hide(){}},maxCanvasSize:7500,minExportImgCanvasScale:1.5,
    errorHandler:()=>notify('这次操作没有完成，请检查内容后重试。')
  });
  // Seed undo before attaching the save listener. The default async first
  // history snapshot otherwise writes an untouched draft on every open.
  mind.command.originAddHistory();
  // The library's deferred hover test can run after a connector was committed.
  // Only inspect a live drag and drop stale work before touching its origin.
  const lines=mind.associativeLine;
  let hoverFrame=0;
  lines.checkOverlapNode=(x,y)=>{
    const origin=lines.creatingStartNode;
    cancelAnimationFrame(hoverFrame);
    hoverFrame=requestAnimationFrame(()=>{
      if(origin&&origin===lines.creatingStartNode) AssociativeLine.prototype.checkOverlapNode.call(lines,x,y);
    });
  };
  fitTitleEditor(mind);
  guardLabelEditor(mind.associativeLine,'defaultAssociativeLineText');
  guardLabelEditor(mind.outerFrame,'defaultOuterFrameText');
  listen(document,'paste',e=>{
    if(!e.target.isContentEditable) return;
    e.preventDefault();e.stopImmediatePropagation();
    document.execCommand('insertText',false,e.clipboardData.getData('text/plain'));
  },true);
  listen(document,'drop',e=>e.preventDefault(),true);
  const exec=(...args)=>mind.execCommand(...args);
  const active=()=>mind.renderer.activeNodeList;
  const one=()=>active()[0];
  const snapshot=()=>({root:mind.getData(),layout:mind.getLayout(),palette});
  function persist() {
    if (!skipSave) save(snapshot());
  }
  function fit() {mind.view.fit();}
  // Keep the opened branch and its immediate children on-screen. Framing the
  // whole graph here would repeatedly shrink unrelated work and the text.
  function frameBranch(node) {
    if (!node || !node.group) return;
    const visible=[node,...(node.getData('expand')?node.children:[])];
    const left=Math.min(...visible.map(n=>n.left))-26;
    const right=Math.max(...visible.map(n=>n.left+n.width))+35;
    const top=Math.min(...visible.map(n=>n.top))-17;
    const bottom=Math.max(...visible.map(n=>n.top+n.height))+17;
    const v=mind.view,w=mind.width,h=Math.max(1,mind.height-60);
    const scale=Math.max(.85,Math.min(v.scale,w/(right-left),h/(bottom-top)));
    if(scale!==v.scale)v.setScale(scale,w/2,h/2);
    function shift(start,end,limit,offset) {
      const a=start*scale+offset,b=end*scale+offset;
      if(b-a>limit||a<0) return -a;
      return b>limit?limit-b:0;
    }
    v.translateXY(shift(left,right,w,v.x),shift(top,bottom,h,v.y));
  }
  let opening=null;
  mind.on('afterExecCommand',(name,node,expand)=>{
    if(name==='SET_NODE_EXPAND') opening={uid:node.getData('uid'),expand};
  });
  function hide() {
    if(anchor) anchor.setAttribute('aria-expanded','false');
    menu.hidden=true; anchor=null;
  }
  function open(btn,paint,width=235) {
    if(anchor===btn) return hide();
    hide();
    anchor=btn;
    btn.setAttribute('aria-expanded','true');
    menu.replaceChildren();
    paint();
    menu.hidden=false;
    menu.style.width=width+'px';
    positionMenu();
    menu.scrollTop=0;
  }
  function positionMenu(){
    if(!anchor)return;
    const r=anchor.getBoundingClientRect(),c=container.getBoundingClientRect();
    menu.style.left=Math.max(8,Math.min(c.width-menu.offsetWidth-8,r.left-c.left))+'px';
    menu.style.top=Math.max(8,Math.min(c.height-menu.offsetHeight-8,r.bottom-c.top+8))+'px';
  }
  listen(document,'studio-locale',()=>{
    Object.assign(mind.opt,defaults());
    const caption=t('查看或编辑节点内容');
    mind.opt.noteIcon.icon=mind.opt.noteIcon.icon.replace(/<title>.*?<\/title>/,'<title>'+caption+'</title>');
    canvas.querySelectorAll('.smm-node-note title').forEach(title=>title.textContent=caption);
    positionMenu();
  });
  const section=s=>element(menu,'small','',s);
  function choice(title,fn,hint='',cls='') {
    const b=button(menu,title,()=>{hide();fn();},{cls});
    if(hint) element(b,'kbd','',hint);
    return b;
  }
  function popup(title,svg,paint,width,cls=''){
    const b=button(tools,title,()=>open(b,paint,width),{svg,menu:true,cls});
    b.setAttribute('aria-haspopup','true');
    return b;
  }
  function modal(title,draw,accept,commit) {
    hide();
    dialog.replaceChildren();
    dialog.className='';
    const header=element(dialog,'header');
    element(header,'h3','',title).id='s-dialog-title';
    dialog.setAttribute('aria-labelledby','s-dialog-title');
    draw(header);
    const foot=element(dialog,'footer');
    if(accept) button(foot,'取消',()=>dialog.close());
    const submit=button(foot,accept||'知道了',()=>{dialog.close();commit?.();},{cls:'primary'});
    dialog.showModal();
    return submit;
  }
  function details(target=one()){
    if(!target) return notify('请先选中要查看的节点。');
    const d=target.getData();
    let title,note,tags;
    const applyDetails=modal('节点内容',header=>{
      dialog.className='s-details';
      const enlarge=button(header,'放大编辑区',()=>{
        const wide=dialog.classList.toggle('wide');
        const name=wide?'还原编辑区':'放大编辑区';
        ui(enlarge,{title:name,'aria-label':name});
        enlarge.innerHTML=icon(wide?'shrink':'fit');
      },{svg:'fit',caption:false,cls:'s-enlarge'});
      button(header,'关闭',()=>dialog.close(),{svg:'close',caption:false});
      title=element(header,'textarea','s-heading');
      header.prepend(title);
      ui(title,{'aria-label':'标题',placeholder:'节点标题'});
      title.rows=1;title.value=d.text;title.maxLength=6000;
      note=element(dialog,'textarea','s-body');
      ui(note,{'aria-label':'备注',placeholder:'添加备注…'});
      note.value=d.note||'';
      note.autofocus=true;
      note.setSelectionRange(0,0);
    },'应用',()=>{
      if(title.value.trim()&&title.value.trim()!==d.text) target.setText(title.value.trim());
      if(note.value!==(d.note||'')) target.setNote(note.value.trim());
      if(tags.value!==array(d.tag).join('，')){
        target.setTag([...new Set(tags.value.split(/[，,]/u).map(x=>x.trim().slice(0,120)).filter(Boolean))].slice(0,12));
      }
    });
    applyDetails.dataset.commitNode='true';
    const label=element(applyDetails.parentElement,'label','s-tags');
    applyDetails.parentElement.prepend(label);
    label.innerHTML=icon('tag');
    tags=element(label,'input');
    ui(tags,{'aria-label':'标签，用逗号分隔',placeholder:'添加标签',title:'多个标签用逗号分隔'});
    tags.value=array(d.tag).join('，');
    note.scrollTop=0;
  }
  mind.on('node_note_click',node=>details(node));
  function selected(fn) {
    return ()=>one()?fn(one()):notify('请先在画布上选中一个节点。');
  }
  const apply=fn=>selected(()=>[...active()].forEach(fn))();
  const command=key=>selected(()=>exec(key));
  function add(kind) {
    if(!one()) mind.renderer.root?.active();
    exec(kind);
  }
  function arrange() {
    section('配色');
    const strip=element(menu,'div','s-grid');
    for (const [name,[ink]] of Object.entries(colors)) {
      const b=button(strip,name,()=>{
        palette=name; mind.setThemeConfig(theme(name)); persist();hide();
      });
      b.prepend(element(b,'span','swatch'));b.firstChild.style.background=ink;
      b.setAttribute('aria-pressed',name===palette);
    }
    section('结构');
    const grid=element(menu,'div','s-layouts');
    for(const {name,value} of layoutList){
      // SMM lists two right-facing fishbones that need an additional renderer.
      // Without it, selecting either one silently resets to logicalStructure.
      const preview=layoutPreview(value);
      if(!preview)continue;
      const b=button(grid,name,()=>{
        hide();
        if(value===mind.getLayout())return;
        refit=true;mind.setLayout(value);persist();
      });
      b.prepend(preview);
      b.setAttribute('aria-pressed',value===mind.getLayout());
    }
  }
  function styles(){
    const data=one()?.getData()||{};
    section('文字');
    const row=element(menu,'div','s-grid');
    for(const [name,key,val,off] of [['加粗','fontWeight','bold','normal'],['斜体','fontStyle','italic','normal'],
      ['下划线','textDecoration','underline','none'],['划掉','textDecoration','line-through','none']]){
      const b=button(row,name,()=>{apply(node=>node.setStyle(key,data[key]===val?off:val));hide();});
      b.setAttribute('aria-pressed',data[key]===val);
    }
    const sizes=element(menu,'div','s-grid');
    for(const n of [12,14,16,18,22,28]) button(sizes,''+n,()=>{apply(x=>x.setStyle('fontSize',n));hide();});
    for(const [key,label,swatches] of [
      ['color','文字颜色',['#222b28','#17674f','#3059ad','#75469b','#a43b34','#835207','#ffffff']],
      ['fillColor','节点底色',['#ffffff','#d6f1e6','#dfeaff','#efe3fc','#ffded8','#fff1bf','#e5e8ea']]]){
      section(label);
      const wrap=element(menu,'div','s-grid');
      swatches.forEach((c,i)=>{
        const name=['默认','绿','蓝','紫','红','黄',key==='color'?'白':'灰'][i];
        const b=button(wrap,()=>t(label)+' '+t(name),()=>{apply(x=>x.setStyle(key,c));hide();},{caption:false});
        b.style.padding='0 6px';element(b,'span','swatch').style.background=c;
      });
    }
    section('形状');
    const grid=element(menu,'div','s-grid');
    for (const [name,value] of Object.entries({矩形:'rectangle',圆角:'roundedRectangle',椭圆:'ellipse',菱形:'diamond',八边形:'octagonalRectangle'})){
      button(grid,name,()=>{apply(x=>x.setShape(value));hide();});
    }
    choice('格式刷',selected(()=>{mind.painter.startPainter();notify('点击目标节点应用样式，按 Esc 结束。');}));
    choice('清除自定义样式',selected(()=>apply(node=>exec('REMOVE_CUSTOM_STYLES',node))));
  }
  function signs() {
    for (const group of nodeIconList) {
      section(group.name);
      const row=element(menu,'div','s-grid');
      for (const option of group.list) {
        const id=group.type+'_'+option.name;
        const b=button(row,()=>t(group.name)+' '+option.name,()=>{
          apply(node=>{
            const before=array(node.getData('icon'));
            const keep=before.filter(x=>!x.startsWith(group.type+'_'));
            node.setIcon(before.includes(id)?keep:[...keep,id]);
          });hide();
        },{caption:false});
        b.setAttribute('aria-pressed',array(one()?.getData('icon')).includes(id));
        b.style.padding='0 5px';
        // Only static, bundled icon library assets are inserted.
        b.insertAdjacentHTML('beforeend',option.icon);
      }
    }
    choice('清空标记',()=>apply(node=>node.setIcon([])));
  }
  function relations(){
    choice('关联线',selected(node=>{
      if(active().length===2) mind.associativeLine.addLine(node,active()[1]);
      else {mind.associativeLine.createLineFromActiveNode();notify('点击要关联的节点，按 Esc 取消。');}
    }));
    choice('添加概要',command('ADD_GENERALIZATION'),'⌘ / Ctrl G');
    choice('添加外框',command('ADD_OUTER_FRAME'));
    section('按住 Ctrl 或 ⌘ 点选多个节点，双击连线或外框添加文字。');
  }
  function nodes() {
    choice('编辑标题',selected(node=>mind.renderer.textEdit.show({node})),'F2');
    choice('添加父节点',command('INSERT_PARENT_NODE'),'Shift Tab');
    choice('上移',command('UP_NODE'),'Ctrl ↑');
    choice('下移',command('DOWN_NODE'),'Ctrl ↓');
    choice('提升一层',command('MOVE_UP_ONE_LEVEL'));
    choice('展开或收起分支',selected(()=>mind.renderer.toggleActiveExpand()),'/');
    section('画布内编辑');
    choice('复制分支',selected(()=>mind.renderer.copy()),'Ctrl C');
    choice('剪切分支',selected(()=>mind.renderer.cut()),'Ctrl X');
    choice('粘贴为子节点',selected(()=>mind.renderer.paste()),'Ctrl V');
    choice('只删除此节点',command('REMOVE_CURRENT_NODE'),'Shift ⌫');
    choice('删除分支',command('REMOVE_NODE'),'删除键','danger');
  }
  async function output(format) {
    try {
      mind.renderer.textEdit.hideEditTextBox();
      const data=normalize(snapshot());
      const name=data.root.data.text.replace(/[\\/:*?"<>|\p{Cc}]/gu,' ').trim().slice(0,80)||t('会话导图');
      let blob;
      if(format==='xmind') blob=await xmindOutput(data.root);
      else if(format==='smm') blob=new Blob([JSON.stringify(data)],{type:'application/json'});
      else if(format==='txt'||format==='md') blob=new Blob([outlineText(data.root,format==='md')],{type:'text/plain;charset=utf-8'});
      else {
        exec('CLEAR_ACTIVE_NODE');
        const result=await mind.doExport.export(format,false,'DSH');
        const content=atob(result.slice(result.indexOf(',')+1));
        const bytes=Uint8Array.from(content,ch=>ch.charCodeAt(0));
        const mime={png:'image/png',svg:'image/svg+xml',pdf:'application/pdf'}[format];
        check(bytes.length>0 && mime);
        blob=new Blob([bytes],{type:mime});
      }
      await download(blob,name+'.'+format);
    } catch {notify('导出失败。导图较大时可尝试 SVG 或分支折叠后重试。');}
  }
  function newDocument(value,reset=false) {
    closeFind();
    skipSave=true;
    palette=value.palette;
    refit=true;
    mind.setThemeConfig(theme(palette),true);
    mind.setLayout(value.layout,true);
    mind.setData(value.root);
    mind.command.clearHistory();
    mind.command.originAddHistory();
    skipSave=false;
    if(reset) restore(); else save(value);
  }
  file.onchange=async()=>{
    const input=file.files[0]; file.value='';
    if(!input) return;
    try {
      check(input.size<=sizeLimit,'文件超过 6 MB，请拆分后导入。');
      const ext=input.name.split('.').pop().toLowerCase();
      check(['md','markdown','txt','json','smm','xmind'].includes(ext));
      const raw=ext==='xmind'?await xmindInput(input):['json','smm'].includes(ext)?JSON.parse(await input.text()):
        outlineFromText(await input.text(),input.name.replace(/\.[^.]+$/u,''),ext!=='txt');
      const value=normalize(raw);
      modal('用本地文件替换草稿？',()=>{
        element(dialog,'p','',()=>locale==='en'
          ?input.name+' will replace the current draft. The original map will be preserved.'
          :input.name+' 将替换当前编辑内容。秘书原稿不受影响。');
        element(dialog,'small','','只读取文字、允许的样式和节点关系。XMind 仅导入第一张画布。');
      },'导入',()=>newDocument(value));
    } catch {notify('导入失败。请使用 6 MB 以内的新版 XMind、SMM、Markdown 或缩进文本。');}
  };
  function files(){
    choice('导入本地文件',()=>file.click(),'XMind / SMM / 文本');
    section('导出整份草稿');
    choice('可编辑源文件',()=>output('smm'),'SMM');
    choice('思维导图',()=>output('xmind'),'XMind');
    choice('带备注的大纲',()=>output('md'),'Markdown');
    choice('缩进标题',()=>output('txt'),'TXT');
    section('导出当前展开的画面');
    for (const f of ['svg','png','pdf']) choice({svg:'矢量图',png:'图片',pdf:'文档'}[f],()=>output(f),f.toUpperCase());
    section('草稿管理');
    choice('恢复秘书原稿',()=>modal('恢复秘书原稿？',()=>{
      element(dialog,'p','','将清除这份编辑草稿。如需保留修改，请先导出可编辑源文件。');
    },'恢复原稿',()=>newDocument(original(),true)),'','danger');
  }
  function help(){
    modal('编辑与快捷键',()=>{
      for(const [a,b] of [
        ['新增下级、同级、上级','Tab、Enter、Shift Tab'],['修改标题','双击或 F2'],['折叠选中分支','/'],
        ['剪切、复制、粘贴','Ctrl X、C、V'],['撤销、重做','Ctrl Z、Y'],['查找标题','Ctrl F'],
        ['平移、缩放','拖动画布、Ctrl 滚轮'],['移动分支','拖动节点到新位置'],
        ['选择多个节点','按住 Ctrl 点选，或右键框选'],['编辑备注','点击节点旁的文稿图标'],
        ['保存当前画布','Ctrl S'],['结束关联或格式刷','Esc']]){
        const row=element(dialog,'p','',a);
        element(row,'kbd','',b).style.float='right';
      }
      element(dialog,'small','','Mac 可用 ⌘ 代替 Ctrl。复制粘贴节点仅限当前画布，导图编辑不会改变会话笔记。');
    });
  }
  const divider=parent=>element(parent,'span','s-bar');
  const tool=(name,svg,fn,caption=false,cls='')=>button(tools,name,fn,{svg,caption,cls});
  const undo=tool('撤销','undo',()=>exec('BACK')),redo=tool('重做','redo',()=>exec('FORWARD'));
  undo.disabled=redo.disabled=true;
  mind.on('back_forward',(index,length)=>{undo.disabled=index<=0;redo.disabled=index+1>=length;});
  divider(tools);
  tool('子主题','child',()=>add('INSERT_CHILD_NODE'),true,'primary');
  tool('同级','sibling',()=>add('INSERT_NODE'),true,'aux');
  const extra=[];
  function group(name,svg,paint,width,cls='aux'){
    extra.push({name,paint,width});
    popup(name,svg,paint,width,cls+' s-extra');
  }
  group('节点','node',nodes,230);
  group('关系','relation',relations,215);
  tool('备注','note',()=>details(),true,'aux');
  divider(tools);
  group('样式','style',styles,265);
  group('标记','tag',signs,275);
  group('布局与主题','layout',arrange,354,'');
  element(tools,'span').style.flex='1';
  tool('搜索标题','search',showFind);
  tool('快捷键','help',help,false,'s-extra');
  popup('文件','files',files,260);
  const more=popup('更多工具','more',()=>{
    for(const {name,paint,width} of extra)choice(name,()=>open(more,paint,width),'›');
    choice('快捷键',help);
  },200,'s-overflow');
  const vbtn=(name,svg,fn,caption=false)=>button(view,name,fn,{svg,caption});
  vbtn('缩小','minus',()=>mind.view.narrow());
  const percent=button(view,'100%',()=>mind.view.setScale(1));
  ui(percent,{title:'还原为 100%'});
  vbtn('放大','plus',()=>mind.view.enlarge());
  vbtn('适应画布','fit',fit);
  divider(view);
  vbtn('收起','fold',()=>{refit=true;exec('UNEXPAND_TO_LEVEL',1);},true);
  vbtn('展开','expand',()=>{refit=true;exec('EXPAND_ALL');},true);
  const levels=button(view,'层级',()=>open(levels,()=>{
    for (const n of [1,2,3,4,5]) choice(()=>locale==='en'?'Expand to level '+n:'展开至第 '+n+' 层',()=>{refit=true;exec('UNEXPAND_TO_LEVEL',n);});
    choice('回到中心主题',()=>mind.renderer.setRootNodeCenter());
    choice('重新排列',()=>{refit=true;exec('RESET_LAYOUT');});
  },170),{menu:true});
  divider(view);
  const overview=vbtn('小地图','map',()=>{mini.hidden=!mini.hidden;overview.setAttribute('aria-pressed',!mini.hidden);tip.hidden=!mini.hidden;drawMini();});
  const img=element(mini,'img'), viewport=element(mini,'div');
  img.alt='';
  function drawMini(){
    if(mini.hidden||!mind.renderer.root)return;
    clearTimeout(miniTimer);
    miniTimer=setTimeout(()=>{
      const {svgHTML,viewBoxStyle,miniMapBoxLeft:x,miniMapBoxTop:y}=mind.miniMap.calculationMiniMap(178,114);
      img.src='data:image/svg+xml;charset=utf-8,'+encodeURIComponent(svgHTML);
      Object.assign(img.style,{left:x+'px',top:y+'px',width:(178-2*x)+'px',height:(114-2*y)+'px'});
      Object.assign(viewport.style,viewBoxStyle);
    },60);
  }
  mini.onpointerdown=e=>{mini.setPointerCapture(e.pointerId);mind.miniMap.onViewBoxMousedown(e);};
  mini.onpointermove=e=>mind.miniMap.onViewBoxMousemove(e);
  mini.onlostpointercapture=()=>mind.miniMap.onMouseup();
  const input=element(find,'input'), count=element(find,'small');
  count.textContent='0 / 0';
  ui(input,{placeholder:'查找节点标题','aria-label':'查找节点标题'});
  function showFind(){find.hidden=false;input.focus();input.select();}
  function closeFind(){find.hidden=true;input.blur();mind.search.endSearch();}
  function search(back=false){
    if(!input.value)return mind.search.endSearch();
    const api=mind.search;
    if(back&&api.searchText===input.value&&api.matchNodeList.length) {
      api.jump((api.currentIndex+api.matchNodeList.length-1)%api.matchNodeList.length);
      api.emitEvent();
    } else api.search(input.value);
  }
  input.oninput=()=>{mind.search.endSearch();search();};
  input.onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing)search(e.shiftKey);};
  button(find,'上一个',()=>search(true),{svg:'prev',caption:false});
  button(find,'下一个',()=>search(),{svg:'next',caption:false});
  button(find,'关闭查找',closeFind,{svg:'close',caption:false});
  mind.on('search_info_change',({currentIndex,total})=>count.textContent=(currentIndex+1)+' / '+total);
  mind.on('data_change',persist);
  let firstRender=true;
  mind.on('node_tree_render_end',()=>{
    if(firstRender&&compact)requestAnimationFrame(()=>{
      if(!lifetime.signal.aborted&&mind.view.scale<.85)frameBranch(mind.renderer.root);
    });
    firstRender=false;
    if(refit){refit=false;requestAnimationFrame(fit);}
    else if(opening){
      const node=mind.renderer.findNodeByUid(opening.uid);
      const selected=opening.expand?node:node?.parent;
      requestAnimationFrame(()=>frameBranch(selected));
    }
    opening=null;
    drawMini();
  });
  mind.on('scale',n=>percent.textContent=Math.round(n*100)+'%');
  mind.on('view_data_change',drawMini);
  listen(container,'pointerdown',e=>{
    if(!menu.contains(e.target)&&!anchor?.contains(e.target))hide();
    if(!canvas.contains(e.target)&&!dialog.contains(e.target))mind.renderer.textEdit.hideEditTextBox();
  },true);
  listen(document,'keydown',e=>{
    if(dialog.open||e.isComposing)return;
    if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='f'){e.preventDefault();showFind();return;}
    if(e.key==='Escape'){
      hide();closeFind();mind.painter.endPainter();
      if(mind.associativeLine.isCreatingLine) mind.associativeLine.cancelCreateLine();
    }
  },true);
  const observer=new ResizeObserver(()=>{mind.resize();drawMini();positionMenu();});
  observer.observe(canvas);
  const textEditors=[mind.renderer.textEdit,mind.associativeLine,mind.outerFrame];
  function commitText(){
    for(const editor of textEditors)editor.hideEditTextBox();
    // The library throttles history events. Commit now so the last edit
    // reaches the host even when the user immediately changes editors.
    mind.command.originAddHistory();
  }
  listen(window,'blur',()=>{
    if(textEditors.some(editor=>editor.showTextEdit))commitText();
  });
  listen(window,'beforeunload',e=>{
    if(textEditors.some(editor=>editor.showTextEdit)||dialog.open&&dialog.querySelector('[data-commit-node]')){
      e.preventDefault();e.returnValue='';
    }
  });
  onFlush?.(manual=>{
    const details=dialog.open&&dialog.querySelector('[data-commit-node]');
    if(details){
      if(!manual)throw Error();
      details.click();
    }
    commitText();
    if(manual)persist();
  });
  return ()=>{lifetime.abort();cancelAnimationFrame(hoverFrame);observer.disconnect();clearTimeout(timer);clearTimeout(miniTimer);mind.destroy();};
}
