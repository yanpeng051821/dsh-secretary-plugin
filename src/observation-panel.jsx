import React, {useEffect,useState} from 'react';
import { ArrowRight, GitBranch, ScanText } from 'lucide-react';
import { observation } from './work-observation.mjs';
import { typeLabels, modelingRelations } from './model.mjs';

const actions={admission:['插件','核对启动条件'],context:['插件 → Agent','准备建模规则与上下文'],
  agent:['插件','运行秘书任务'],'agent-create':['插件 → DSH','创建秘书 Agent'],dispatch:['插件 → Agent','派发建模任务'],'source-read':['插件','读取会话范围'],
  'model-step':['Agent → 模型','处理建模请求'],'model-response':['模型 → Agent','返回模型响应'],
  'evidence-read':['Agent ↔ Kit','补读会话证据'],'cognition-read':['Agent ↔ Kit','查询已有认知'],
  decode:['插件','解析提交'],stage:['Agent → Kit','送审草稿'],retry:['插件','调整后重试'],
  'draft-check':['Kit','校验整份草稿'],'source-check':['Kit','复核来源'],commit:['Kit → 导图','提交事务'],review:['Kit','转入人工审阅']};
const outcomes={started:'开始',passed:'完成',failed:'失败',skipped:'跳过',interrupted:'已中断'};
const clock=v=>v?new Date(v).toLocaleTimeString('zh-CN',{hour12:false}):'';
const short=id=>id?`引用 ${id.slice(0,6)}`:'根层';

export function ObservationPanel({run,liveDraft,go,api,sourceId,decodeCode=x=>x}){
  const v=observation(run,liveDraft);
  const [committed,setCommitted]=useState(null);
  const key=run&&v.revision!==null?`${run.batchId}:${v.revision}`:null;
  useEffect(()=>{
    let active=true;
    if(key&&api)api(`committed-shape?sourceId=${encodeURIComponent(sourceId)}&batchId=${encodeURIComponent(run.batchId)}`).then(data=>{
      if(active&&data?.revision===v.revision)setCommitted({key,data});
    }).catch(()=>{});
    return ()=>{active=false;};
  },[key,api,sourceId]);
  if(!v)return null;
  const published=key&&committed?.key===key?committed.data:null;
  const projection=published??v.draft??v.shape,rows=projection?.rows??[],names=new Map(rows.filter(r=>r.id&&r.title).map(r=>[r.id,r.title]));
  for(const r of rows)if(r.kind==='placement.put'&&r.object)names.set(r.id,names.get(r.object)??short(r.object));
  const name=id=>names.get(id)??short(id);
  const items=rows.map((r,i)=><li key={i}>{r.kind==='relation.put'?<><span>{name(r.from)}</span><b>{modelingRelations[r.type]?.label??'关联'}</b><ArrowRight size={12}/>{name(r.to)}</>:
    r.kind==='placement.put'?<><span>{name(r.parent)}</span><b>导图下级</b><ArrowRight size={12}/>{name(r.id)}</>:
    <><b>{r.kind==='object.update'?'修改':'新增'} · {typeLabels[r.type]??'对象'}</b>{name(r.id)}</>}</li>);
  const receipt=v.revision!==null,decision=v.events.findLast(r=>r.stage==='review'&&['accepted','rejected'].includes(r.code));
  return <section className="cs-observer" aria-label="秘书建模现场">
    <div className="cs-panel-title"><h3>建模现场</h3><span>{run.outcome==='running'?'当前运行':'运行回放'} · 会话处理引擎 · 尝试 {v.attempt}</span></div>
    <div className="cs-observer-grid"><div><h4><ScanText size={16}/>插件与 Agent</h4>
      <ol className="cs-observer-feed">{v.events.map((e,i)=>{const [actor,action]=actions[e.stage]??['插件','执行'];
        return <li key={i}><time>{clock(e.at)}</time><div><small>{actor}</small><strong>{action}{e.seq!=null?` #${e.seq}`:''}</strong></div>
          <span className={e.outcome==='failed'?'cs-error':''}>{e.outcome==='failed'&&e.code?decodeCode(e.code):outcomes[e.outcome]}</span></li>;})}</ol>
      {!v.events.length&&<p className="cs-muted">等待第一条事件。</p>}</div>
      <div><h4><GitBranch size={16}/>{receipt?'正式导图':'导图草稿'}</h4>
        {receipt?<><p>已写入版本 {v.revision}。</p><button className="cs-link" onClick={()=>go('map')}>查看认知导图</button></>:
          <p className="cs-muted">{decision?.code==='rejected'?'审阅已拒绝，本次未写入。':run.outcome==='review'?'草案待人工审阅，尚未写入。':v.operations!=null?`最近暂存 ${v.operations} 项，未见提交回执。`:
            run.outcome==='running'?'尚无通过校验的草稿。':'本次没有导图提交回执。'}</p>}
        {items.length>0&&<><ul className="cs-observer-graph">{items}</ul><small>{published?'该版本写入的结构':v.draft?'实时草稿':'最后暂存的结构'} · {projection.total} 项{items.length<projection.total?`，显示前 ${items.length} 项`:''}</small></>}
      </div></div>
  </section>;
}
