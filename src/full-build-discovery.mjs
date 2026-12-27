import {digest} from './sources.mjs';
import {quoteAt} from './full-build-reconcile.mjs';

// Evidence-only enrichment. A task is a reading location, never an ownership
// assertion. No free-form tool text, commands or model claims enter the graph.
const sensitive=/(?:secret|passw|passwd|private|token|credential|auth|cookie|key|\.env|\/(?:Users|home)\/|(?:\d+\.){3}\d+|[a-z0-9]{32,})/i;
function extract(text){
  const lines=text.trimEnd().split(/\r?\n/);
  const trailer=/^📊 \[meta: (\{[^{}]+\})\]$/.exec(lines.pop());
  if(!trailer||lines.some(l=>/📊 \[meta:|permission denied|no such file|not found|traceback|failed|(?:^|\s)(?:error|fatal)\b/i.test(l)))return [];
  let meta;
  try{meta=JSON.parse(trailer[1]);}catch{return [];}
  if(meta.exit_code!==0||meta.timed_out!==false)return [];
  const paths=new Map(),sections=new Map();
  let section=null;
  for(const [i,line] of lines.entries()){
    const name=line.trim();
    const file=/^(?:={3,}\s+)?(\/(?:[\w-][\w.-]*\/)*[\w-][\w.-]*\.(?:sh|py|js|mjs|jar|yaml|yml|json|cfg|properties|conf|toml|ini))(?:\s+={3,})?$/i.exec(name)?.[1];
    if(file&&file.length<=200&&!sensitive.test(file)&&!paths.has(file))
      paths.set(file,{path:file,line:i+1});
    if(/^[A-Z][A-Z0-9_-]{1,22}$/.test(name)&&!sensitive.test(name)){
      section={label:name,line:i+1,values:new Map()};
      if(sections.has(name))section=null;
      else sections.set(name,section);
      continue;
    }
    if(!section)continue;
    const m=/^(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d\.\d{3})\s+INFO\s+[\w.]+\s+-\s+([A-Z][A-Z _]{1,45}):\s*(\d{1,10}(?:\.\d{1,8})?)(?:,|$)/.exec(name);
    if(!m||sensitive.test(m[2])||!Number.isFinite(Date.parse(m[1].replace(' ','T')+'Z'))){section=null;continue;}
    if(!section.values.has(m[2]))section.values.set(m[2],{line:i+1,time:m[1],metric:m[2],value:m[3]});
  }
  const hints=[];
  if(paths.size>=2&&paths.size<=24)hints.push({kind:'inventory',items:[...paths.values()]});
  const groups=[...sections.values()].filter(g=>g.values.size);
  if(groups.length>=2&&groups.length<=6){
    const common=[...groups[0].values.keys()].filter(k=>groups.every(g=>g.values.has(k))).slice(0,6);
    if(common.length)hints.push({kind:'sample',items:groups.flatMap(g=>common.map(k=>({
      label:g.label,labelLine:g.line,...g.values.get(k)
    })))});
  }
  return hints;
}

function locations(view,job,sourceId){
  const anchors=new Map(),objects=new Map(),placements=new Map(),byObject=new Map();
  for(const op of job.operations){
    if(op.type==='object.create')objects.set(op.object.id,op.object);
    if(op.type==='placement.put'&&op.placement.sourceId===sourceId){
      const p=op.placement;
      placements.set(p.id,p);
      if(!byObject.has(p.objectId))byObject.set(p.objectId,[]);
      byObject.get(p.objectId).push(p);
    }
  }
  const taskIds=new Set(job.finalGraph.tasks.filter(t=>objects.get(t.id)?.type==='task'&&
    placements.get('node-'+t.id)?.objectId===t.id).map(t=>t.id));
  const cites=(object,seq)=>object?.evidence?.some(e=>e.seq===seq&&e.sourceId===sourceId);
  const add=(seq,parentId,kind)=>{
    if(!anchors.has(seq))anchors.set(seq,{parentId,kind});
    else if(anchors.get(seq)?.parentId!==parentId)anchors.set(seq,null);
  };
  for(const task of job.finalGraph.tasks){
    for(const seq of new Set(task.refs)){
      if(taskIds.has(task.id)&&cites(objects.get(task.id),seq))add(seq,task.id,'direct');
      else anchors.set(seq,null);
    }
  }
  const issued=new Set(job.issued),users=new Set(job.userSeqs);
  const enclosingTask=p=>{
    const seen=new Set();
    while(p&&!seen.has(p.id)){
      if(taskIds.has(p.objectId)&&p.id==='node-'+p.objectId)return p.objectId;
      seen.add(p.id);
      p=placements.get(p.parentId);
    }
  };
  for(const fact of job.finalGraph.facts){
    const obj=objects.get(fact.id),nodes=byObject.get(fact.id);
    if(!obj?.fields||!nodes?.some(p=>p.id==='node-'+fact.id))continue;
    const destinations=new Set(nodes.map(p=>enclosingTask(placements.get(p.parentId))));
    const [parentId]=destinations;
    const intended=[fact.taskId??fact.parentId,...fact.alsoUnder??[]];
    const unique=destinations.size===1&&parentId&&intended.every(id=>id===parentId);
    for(const kind of ['userHistory','conditionTurns']){
      for(const q of obj.fields[kind]??[]){
        const {seq,text}=q;
        if(!issued.has(seq)||!users.has(seq)||!fact.refs?.includes(seq)||!cites(obj,seq)||
          typeof text!=='string'||!text||text.endsWith('…'))continue;
        const row=view.get(seq),actual=row?.user&&quoteAt(view,seq);
        if(row?.message?.seq!==seq||actual?.text!==text)continue;
        if(unique)add(seq,parentId,kind);
        else anchors.set(seq,null);
      }
    }
  }
  return anchors;
}

function describe({kind,items},origin,seq){
  if(kind==='inventory')return {
    type:'resource',title:'文件清单 · #'+seq,
    summary:'在 #'+origin+' 后的工具输出中列出以下路径。仅证明当时列出，执行情况待核。\n'+items.map(i=>i.path).join('\n')
  };
  return {
    type:'observation',title:'分组采样 · #'+seq,
    summary:'在 #'+origin+' 后读到的日志样本。原标签与实例、版本的对应关系待核，不能据此确认持续运行或配置生效。\n'+
      items.map(i=>[i.label,i.time,i.metric,i.value].join(' ')).join('\n')
  };
}

export function discover(view,job,sourceId){
  const audit={version:1,scanned:0,candidates:[],reads:[],added:[],skipped:{}};
  const skip=why=>{audit.skipped[why]=(audit.skipped[why]??0)+1;};
  const anchors=locations(view,job,sourceId),users=[...job.userSeqs].sort((a,b)=>a-b);
  const directory=new Map(),winners=new Map();
  for(const {seq,type} of job.directory??[]){
    if(Number.isSafeInteger(seq)&&seq>=0&&seq<=job.target.cursor)
      directory.set(seq,directory.has(seq)?null:type);
  }
  const result=(seq,origin)=>{
    const row=view.get(seq),e=row?.evidence,t=row?.tool;
    if(!row?.toolKey||t?.seq!==seq||t.type!=='tool-result'||t.isError!==false||
      e?.seq!==seq||e.truncated!==false||typeof e.text!=='string'||e.text.length>16000)return;
    const link=view.priorCall(row.toolKey,seq),call=link?.callSeq;
    if(link?.match!=='matched'||!Number.isSafeInteger(call)||call<=origin||call>=seq||directory.get(call)!=='tool-call')return;
    const prior=view.get(call);
    if(prior?.toolKey!==row.toolKey||prior.tool?.seq!==call||prior.tool.type!=='tool-call'||
      !prior.tool.tool||prior.tool.tool!==link.callTool||t.tool&&t.tool!==prior.tool.tool)return;
    return {call,text:e.text,hash:digest([sourceId,origin,call,seq,row.toolKey,e.text])};
  };
  let index=-1;
  if(view.priorCall)for(const seq of [...directory.keys()].sort((a,b)=>a-b)){
    if(directory.get(seq)!=='tool-result')continue;
    while(index+1<users.length&&users[index+1]<seq)index++;
    const origin=users[index],location=anchors.get(origin);
    if(!location||view.get(origin)?.user!==true)continue;
    const {parentId,kind:anchor}=location;
    if(audit.scanned>=2048){skip('scan-limit');break;}
    audit.scanned++;
    const row=result(seq,origin);
    if(!row){skip('unverified');continue;}
    for(const part of extract(row.text)){
      const {kind,items}=part,key=origin+'/'+kind;
      const c={kind,origin,parentId,anchor,seq,call:row.call,hash:row.hash,count:items.length};
      audit.candidates.push(c);
      const old=winners.get(key);
      if(!old||c.count>old.count||c.count===old.count&&seq>old.seq)winners.set(key,c);
    }
  }
  const facts=[...job.finalGraph.facts],operations=[...job.operations];
  const ids=new Set([...job.finalGraph.tasks,...facts].map(f=>f.id));
  for(const c of winners.values()){
    if(audit.added.length>=32){skip('add-limit');break;}
    const {kind,seq,call,origin,parentId,anchor}=c;
    const row=result(seq,origin);
    if(!row||row.hash!==c.hash||view.get(origin)?.user!==true)throw Error('补读证据已变，请核对来源');
    const part=extract(row.text).find(p=>p.kind===kind);
    if(!part)throw Error('补读结果不一致');
    audit.reads.push({origin,call,seq,kind,anchor});
    const id='observed-'+digest([sourceId,origin,call,seq,kind]).slice(0,24);
    if(ids.has(id)){skip('existing');continue;}
    ids.add(id);
    const {type,title,summary}=describe(part,origin,seq);
    const refs=[origin,call,seq],certainty='observation';
    facts.push({id,type,title,summary,parentId,certainty,refs});
    operations.push({type:'object.create',object:{id,type,title,certainty,
      fields:{summary,discovery:{origin,call,seq,...part}},evidence:refs.map(seq=>({sourceId,seq}))}},
      {type:'placement.put',placement:{id:'node-'+id,parentId:'node-'+parentId,objectId:id,sourceId,order:operations.length}});
    audit.added.push({id,origin,call,seq,kind,anchor});
  }
  return {graph:{...job.finalGraph,facts},operations,audit};
}
