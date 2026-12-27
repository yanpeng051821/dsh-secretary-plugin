import { useText } from './locale.mjs';
import React, { useState, useEffect, useCallback } from 'react';
import { NotebookText, Plus, Search, RefreshCw, Network, History, Import } from 'lucide-react';
import { request } from './api.mjs';
import { Button } from './ui.jsx';
import { CreateSecretary } from './create-secretary.jsx';

const date = (value,locale) => new Date(value).toLocaleDateString(locale, { month: 'short', day: 'numeric' });
function NotebookLinks({ name, open }) {
  const t=useText();
  return <div className="cs-volume-links">
    {[[Network,'导图','map'], [History,'时间线','time']].map(([Icon,label,view])=>{
      const title = t('打开 {0} 的{1}',name,t(label));
      return <button key={view} type="button" title={title} aria-label={title} onClick={()=>open(view)}>
        <Icon size={15} strokeWidth={1.7}/><span>{t(label)}</span>
      </button>;
    })}
  </div>;
}

export function SecretaryHub({ renderSpace, openImporter, handoff, acceptHandoff }) {
  const t=useText();
  const [filter,setFilter]=useState('全部');
  const [items, setItems] = useState(null), [active, setActive] = useState(null), [creating, setCreating] = useState(null), [query, setQuery] = useState(''), [error, setError] = useState('');
  const load = useCallback(async () => { try { setItems(await request('secretaries')); setError(''); } catch (e) { setError(e.message); } }, []);
  useEffect(() => { if (active) return; void load(); const timer = setInterval(load, 5000); return () => clearInterval(timer); }, [active, load]);
  useEffect(() => {
    if (handoff?.sessionId && !active) setCreating(handoff);
  }, [handoff?.sessionId, handoff?.workspaceId, handoff?.requestId]);
  useEffect(() => {
    if (!acceptHandoff || active || creating) return;
    acceptHandoff.current = setCreating;
    return () => { acceptHandoff.current = null; };
  }, [active, creating, acceptHandoff]);
  if (active) return renderSpace(active, () => setActive(null), {
    items, open: setActive, create: () => { setActive(null); setCreating({}); },
  });
  const filters=['全部','整理中','已整理','未整理'];
  const group=item=>item.notebookRunning?'整理中':item.notebook?'已整理':'未整理';
  const visible = (items ?? []).filter(item=>filter==='全部'||filter===group(item)).filter(s => `${s.name} ${s.description} ${s.notebook?.title??''}`.toLowerCase().includes(query.trim().toLowerCase()));
  return <main lang={t.language} className="cs-app cs-hub"><div className="cs-hub-scroll"><div className="cs-hub-content">
    <header className="cs-hub-header"><h1>{t('秘书')}</h1>{!!items?.length && <Button icon={Plus} className="primary" onClick={() => setCreating({})}>{t('创建秘书')}</Button>}</header>
    {error && <div className="cs-error" role="alert">{t.message(error)}<Button icon={RefreshCw} onClick={load}>{t('重试')}</Button></div>}
    {!!items?.length && <div className="cs-hub-toolbar"><div className="nb-filters" role="group" aria-label={t('整理状态')}>{filters.map(label=><button key={label} aria-pressed={filter===label} onClick={()=>setFilter(label)}>{t(label)}</button>)}</div><label className="cs-search"><Search size={15}/><input aria-label={t('搜索秘书')} placeholder={t('搜索笔记或秘书')} value={query} onChange={e => setQuery(e.target.value)}/></label></div>}
    {!items && !error && <p className="cs-link-empty" role="status">{t('正在读取秘书…')}</p>}
    {items?.length === 0 && <div className="cs-empty cs-hub-empty">
      <div className="cs-empty-mark"><NotebookText size={23}/></div>
      <h2>{t('还没有秘书')}</h2>
      <p>{t('选择一个会话，整理成笔记、导图和时间线。')}</p>
      <div className="cs-hub-begin">
        {openImporter && <Button icon={Import} onClick={() => openImporter()}>{t('导入会话')}</Button>}
        <Button icon={Plus} className="primary" onClick={() => setCreating({})}>{t('创建秘书')}</Button>
      </div>
    </div>}
    {!!items?.length && !visible.length && <div className="cs-empty"><Search size={30}/><h2>{t('没有匹配的秘书')}</h2><Button onClick={() => {setQuery('');setFilter('全部');}}>{t('显示全部')}</Button></div>}
    <div className="nb-library">{visible.map(item=>{
      const doc=item.notebook;
      const open=initialView=>setActive({...item,initialView});
      const status=doc?.sample?'实验快照':group(item);
      const label=(doc?.title||item.description||item.sources[0]?.title||'').trim();
      return <article key={item.id} className="nb-volume">
        <button aria-label={t('进入 {0}',item.name)} title={t('打开笔记')} onClick={()=>open('note')}>
          <span className="nb-file-icon"><NotebookText size={20} strokeWidth={1.6}/></span>
          <span className="nb-volume-title"><b>{item.name}</b>{label!==item.name&&<span>{label}</span>}</span>
          <span className="nb-volume-stats">{doc?.topics ? t.count(doc.topics,'个专题','topic')+' · '+t.count(doc.questions,'条问答','Q&A','Q&As')
            : doc ? t.count(doc.roots,'条主线','theme')+' · '+t.count(doc.size,'节','section') : t.count(item.sources.length,'个会话','session')}</span>
          <span className="nb-volume-when"><span>{t(status)}</span><time>{date(item.notebookAt||item.updatedAt,t.locale)}</time></span>
        </button>
        {doc && <NotebookLinks name={item.name} open={open}/>}
      </article>;
    })}</div>
  </div></div>{creating && <CreateSecretary key={JSON.stringify([creating.requestId,creating.sessionId,creating.workspaceId])} handoff={creating} openImporter={openImporter} items={items} close={() => setCreating(null)} created={item => { setCreating(null); setActive(item); }}/>}</main>;
}
