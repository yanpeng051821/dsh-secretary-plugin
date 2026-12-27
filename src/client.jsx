import { useText, Language, useHostLanguage } from './locale.mjs';
import React, { useState, useEffect, useCallback } from 'react';
import { ArrowLeft, Bot, MessagesSquare, NotebookPen, Settings2, X } from 'lucide-react';
import { request } from './api.mjs';
import { Button, IconButton, Modal } from './ui.jsx';
import { NotebookWorkspace } from './session-notebook.jsx';
import { SecretaryHub } from './hub.jsx';
import { CreateSecretary } from './create-secretary.jsx';
import { formatTime } from './model.mjs';

const NS = 'cognitiveSecretary';

function SecretarySettings({ secretary, api, close, update }) {
  const t=useText();
  const [name, setName] = useState(secretary.name);
  const [description, setDescription] = useState(secretary.description ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [conflict, setConflict] = useState(false);
  const changed = name.trim() !== secretary.name || description.trim() !== (secretary.description ?? '');

  async function save(event) {
    event.preventDefault();
    if (busy || conflict || !changed || !name.trim()) return;
    setBusy(true);
    setError('');
    const patch = { name: name.trim(), description: description.trim() };
    try {
      const { revision } = await api('commit', {
        requestId: crypto.randomUUID(), expectedRevision: secretary.revision,
        summary: '更新秘书资料', operations: [{ type: 'profile.update', patch }],
      });
      update({ ...secretary, ...patch, revision });
      close();
    } catch (e) {
      setBusy(false);
      setConflict(e.code === 'conflict');
      setError(e.code === 'conflict' ? '资料已在别处修改。请重新读取后再保存。' : e.message);
    }
  }

  async function reload() {
    setBusy(true);
    try {
      const latest = (await request('secretaries')).find(item => item.id === secretary.id);
      if (!latest) throw new Error('找不到这位秘书，请返回秘书列表。');
      update({ ...secretary, ...latest });
      setName(latest.name);
      setDescription(latest.description ?? '');
      setConflict(false);
      setError('');
    } catch (e) { setError(e.message); }
    finally { setBusy(false); }
  }

  return <Modal title={t('秘书设置')} close={() => { if (!busy) close(); }}>
    <form className="cs-profile" onSubmit={save}>
      <div className="cs-modal-body">
        <label>{t('秘书名称')}<input aria-label={t('秘书名称')} value={name} maxLength={100} onChange={e=>setName(e.target.value)} disabled={busy} required/></label>
        <label>{t('描述')}<textarea aria-label={t('描述')} rows={3} placeholder={t('选填')} value={description} maxLength={1000} disabled={busy} onChange={e=>setDescription(e.target.value)}/></label>
        <section aria-label={t.language==='en'?t('已关联的会话'):'关联会话'}>
          <h3>{t.language==='en'?t('已关联的会话'):'关联会话'}</h3>
          {secretary.sources.map(s=><p key={s.id}><MessagesSquare size={15}/>{s.title}</p>)}
          {!secretary.sources.length && <p>{t('尚未关联会话')}</p>}
        </section>
        {error && <div role="alert" className="cs-error">{t.message(error)}</div>}
      </div>
      <footer className="cs-modal-footer">
        <Button disabled={busy} onClick={close}>{t('取消')}</Button>
        {conflict ? <Button className="primary" disabled={busy} onClick={reload}>{t('重新读取')}</Button>
          : <Button className="primary" type="submit" disabled={busy || !name.trim() || !changed}>{t(busy ? '保存中…' : '保存')}</Button>}
      </footer>
    </form>
  </Modal>;
}

function SecretarySpace({ secretary, back, library }) {
  const t=useText();
  const api = useCallback((path, body) => request(path, body, secretary.id), [secretary.id]);
  const [settings, setSettings] = useState(false);
  const [linking, setLinking] = useState(false);
  const [evidence, setEvidence] = useState(null);
  const [error, setError] = useState('');
  const [choice, setChoice] = useState('');
  const sources = secretary.sources.filter(s => s.kind === 'dsh');
  // The catalog reports the notebook attached to the first root, including read-only samples.
  const source = secretary.notebook ? secretary.sources[0]
    : sources.length === 1 ? sources[0] : sources.find(s => s.id === choice);

  async function associate(selected, requestId) {
    const { revision } = await api('associate', { requestId, expectedRevision: secretary.revision, source: selected });
    library.open({ ...secretary, sources: [selected], revision });
    setLinking(false);
  }

  async function openEvidence(ref) {
    setError('');
    try { setEvidence(await api(`evidence?sourceId=${encodeURIComponent(ref.sourceId)}&seq=${ref.seq}`)); }
    catch (e) { setError(e.message); }
  }

  return <main lang={t.language} className="cs-app cs-workspace">
    <div className="cs-shell"><div className="cs-main">
      {error && <div role="alert" className="cs-global-error"><span>{t.message(error)}</span><IconButton icon={X} title={t('关闭提示')} onClick={()=>setError('')}/></div>}
      {source ? <NotebookWorkspace key={source.id} back={back} source={source} api={api} secretary={secretary}
        openEvidence={openEvidence} onSettings={()=>setSettings(true)}/>
        : <section className="nb-space">
          <header className="nb-tools nb-document">
            <IconButton icon={ArrowLeft} title={t('返回秘书列表')} onClick={back}/>
            <div className="nb-heading"><h1>{secretary.name}</h1></div>
            <IconButton icon={Settings2} title={t('秘书设置')} onClick={()=>setSettings(true)}/>
          </header>
          <div className="nb-start">
            <MessagesSquare size={26}/>
            {sources.length ? <>
              <h2>{t('选择要整理的会话')}</h2>
              {sources.map(s=><Button key={s.id} onClick={()=>setChoice(s.id)}>{s.title}</Button>)}
            </> : secretary.sources.length ? <>
              <h2>{t('这份归档没有关联可整理的 DSH 会话')}</h2>
              <p>{t('原有资料已保留。可为其他会话创建秘书。')}</p>
              <Button className="primary" onClick={library.create}>{t('创建秘书')}</Button>
            </> : <>
              <h2>{t('尚未关联会话')}</h2>
              <Button className="primary" onClick={()=>setLinking(true)}>{t('关联会话')}</Button>
            </>}
          </div>
        </section>}
    </div></div>
    {linking && <div className="cs-hub"><CreateSecretary items={library.items} close={()=>setLinking(false)}
      created={library.open} associate={associate}/></div>}
    {settings && <SecretarySettings secretary={secretary} api={api} update={library.open} close={()=>setSettings(false)}/>}
    {evidence && <Modal title={t('来源证据 · #{0}',evidence.seq)} close={()=>setEvidence(null)}>
      <div className="cs-modal-body">
        <p className="cs-muted">{evidence.role} · {formatTime(evidence.time,t.locale)}</p>
        <pre className="cs-evidence-text">{evidence.text}</pre>
        {evidence.truncated && <p className="cs-error">{t('内容已截断，需返回原始来源查看完整记录。')}</p>}
      </div>
    </Modal>}
  </main>;
}

export function SecretaryApp({openImporter,handoff,acceptHandoff}={}) {
  return <SecretaryHub openImporter={openImporter} handoff={handoff} acceptHandoff={acceptHandoff}
    renderSpace={(secretary, back, library) => <SecretarySpace key={secretary.id} secretary={secretary} back={back} library={library}/>}/>;
}

export const inject = ['slots', 'locale', 'layout'];
export function apply(ctx) {
  const style = document.createElement('style');
  style.dataset.plugin = 'cognitive-secretary';
  // Build wrapper installs the stylesheet on the exported module.
  style.textContent = __CS_CSS__;
  document.head.append(style); ctx.effect(() => () => style.remove());
  ctx.effect(() => ctx.locale.register(NS, { zh: { panel: '秘书', prepare:'整理为笔记' }, en: { panel: 'Secretary', prepare:'Create session notes' } }));
  // Keep handoff in this window only. Navigation never grants model permission.
  let pending;
  const acceptHandoff = {current:null};
  ctx.effect(()=>{
    const accept=({detail})=>{
      if(typeof detail?.sessionId==='string'&&typeof detail.workspaceId==='string'){
        const handoff={sessionId:detail.sessionId,workspaceId:detail.workspaceId,requestId:crypto.randomUUID()};
        if(ctx.layout.panelInfo.getSnapshot().activePanelId === 'cognitive-secretary')acceptHandoff.current?.(handoff);
        else pending=handoff;
      }
    };
    window.addEventListener('dsh:prepare-notebook',accept);
    return ()=>window.removeEventListener('dsh:prepare-notebook',accept);
  });
  // Contribute to both native DSH menus. Resolve the clicked row, even when
  // the open conversation is different, and let the picker recheck membership.
  ctx.inject(['contextMenus','workspaces','sessions'], child=>{
    const key='cognitive-secretary.prepare';
    child.slots.inject('contextMenu.icon',()=>child.slots.register(
      {name:'contextMenu.icon', key}, ()=> <NotebookPen size={16} strokeWidth={1.7}/>
    ));
    for(const target of ['session','sessionHeader'])child.effect(()=>child.contextMenus.register({
      id:key,target,order:360,
      observe:()=>[child.workspaces.list,child.sessions.list,child.layout.panelInfo,child.locale],
      resolve:({sessionId})=>{
        if(!sessionId.startsWith('imported-') || child.sessions.list.getSnapshot().byId[sessionId]?.formatStatus==='migration-required')return [];
        if(child.layout.panelInfo.getSnapshot().activePanelId==='cognitive-secretary'&&!acceptHandoff.current)return [];
        const space=child.workspaces.list.getSnapshot().items.find(w=>w.sessionIds.includes(sessionId));
        if(!space)return [];
        return [{id:'prepare',label:child.locale.bind(NS)('prepare'),icon:{key},run:()=>{
          window.dispatchEvent(new CustomEvent('dsh:prepare-notebook',{detail:{sessionId,workspaceId:space.workspaceId}}));
          child.layout.selectPanel('cognitive-secretary');
        }}];
      },
    }));
  });
  function Entry(){
    const [handoff]=useState(()=>pending);
    useEffect(()=>{if(pending===handoff)pending=null;},[handoff]);
    const available=!!document.querySelector('style[data-plugin="session-importer"]')&&ctx.layout?.selectPanel;
    const language=useHostLanguage(ctx.locale);
    return <Language.Provider value={language}><SecretaryApp handoff={handoff} acceptHandoff={acceptHandoff} openImporter={available?()=>ctx.layout.selectPanel('session-importer'):undefined}/></Language.Provider>;
  }
  ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: 'cognitive-secretary', locale: NS }, Entry));
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({ name: 'sidebar.panellist', id: 'cognitive-secretary', order: 10, label: () => ctx.locale.bind(NS)('panel'), locale: NS }, ({ size }) => <Bot size={size ?? 20}/>));
}
