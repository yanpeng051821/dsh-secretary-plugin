import React, { useState, useEffect } from 'react';
import { X, Save, Plus, Trash2, FileText, ExternalLink, Link2, Pencil, Maximize2, Minimize2 } from 'lucide-react';
import { Button, IconButton } from './ui.jsx';
import { ObjectDetails, FieldEditor, Provenance, fieldLabels, relationLabels, relationBasis } from './object-details.jsx';
import { typeLabels, protectedFields, fieldPatch, objectTypes } from './model.mjs';
import { statusLabel } from './directory.jsx';
import { DraftLinks } from './draft-reader.jsx';
import { documentTitle, draftMetadata, displayText } from './reading.mjs';
import { UnderstandingHistory } from './understanding-history.jsx';

export function Inspector({ api, state, placement, object: directObject, commit, close, sourceId, evidence, setModal, secretaryId, openObject }) {
  const object = directObject ?? state.objects[placement?.objectId], key = object?.id ?? placement?.id;
  const storageKey = `cognitive-secretary-draft-${secretaryId}-${key}`;
  const fresh = () => ({ revision: state.revision, savedAt: Date.now(), title: object?.title ?? placement?.label ?? '', status: object?.status ?? '', fields: structuredClone(object?.fields ?? {}), baseFields: structuredClone(object?.fields ?? {}), certainty: object?.certainty ?? 'inference', occurredAt: object?.occurredAt ?? '', learnedAt: object?.learnedAt ?? '', protected: object?.protected ?? false });
  const restored = () => { try { const value = JSON.parse(localStorage.getItem(storageKey)); if (value && Date.now() - value.savedAt < 7 * 86400000 && typeof value.fields === 'object') return value; localStorage.removeItem(storageKey); } catch {} return null; };
  const [draft, setDraft] = useState(() => restored() ?? fresh()), [dirty, setDirty] = useState(() => !!restored()), [tab, setTab] = useState('overview'), [editing, setEditing] = useState(false), [error, setError] = useState('');
  const [expanded, expand] = useState(false);
  const [newKey, setNewKey] = useState(''), [newType, setNewType] = useState('text');
  const edit = patch => { const next = { ...draft, protected: true, ...patch, savedAt: Date.now() }; setDraft(next); setDirty(true); localStorage.setItem(storageKey, JSON.stringify(next)); };
  useEffect(() => { if (!dirty) setDraft(fresh()); }, [state.revision]);
  async function save() {
    try {
      const operations = object ? [{ type: 'object.update', id: object.id, patch: { title: draft.title, status: draft.status, fields: fieldPatch(draft.baseFields, draft.fields), certainty: draft.certainty, occurredAt: draft.occurredAt || null, learnedAt: draft.learnedAt || null, protected: draft.protected } }] : [{ type: 'placement.put', placement: { ...placement, label: draft.title } }];
      await commit(operations, '用户修正认知', draft.revision); localStorage.removeItem(storageKey); setDirty(false); setEditing(false); setError('');
    } catch (e) { setError(e.message); }
  }
  const relations = object ? Object.values(state.relations).filter(r => r.from === object.id || r.to === object.id) : [];
  const refs = object ? Object.values(state.placements).filter(p => p.objectId === object.id) : [];
  const fields = object ? Object.entries(draft.fields).filter(([k]) => !protectedFields.has(k) && k !== 'kind' && !(object.type === 'artifact' && draftMetadata.has(k))) : [];
  const restore = () => { localStorage.removeItem(storageKey); setDraft(fresh()); setDirty(false); setError(''); setEditing(false); };
  return <aside className={expanded ? 'cs-inspector is-expanded' : 'cs-inspector'}><header><div><small>{object ? typeLabels[object.type] ?? object.type : '组织分组'}</small><h2>{object ? documentTitle(object) : placement.label}</h2></div>
      <div className="cs-actions">
        <IconButton icon={expanded ? Minimize2 : Maximize2} title={expanded ? '还原栏宽' : '加宽阅读'} onClick={() => expand(v => !v)}/>
        <IconButton icon={X} title="关闭详情" onClick={close}/>
      </div></header>
    {object && <nav className="cs-detail-tabs" aria-label="对象详情">{[['overview', '概览'], ['properties', '属性'], ['relations', `关联 ${relations.length}`], ['evidence', `来源 ${object.evidence.length}`], ['changes', '沿革']].map(([id, label]) => <button key={id} className={tab === id ? 'selected' : ''} onClick={() => setTab(id)}>{label}</button>)}</nav>}
    <div key={tab} className="cs-inspector-body">
      {tab === 'changes' && object && <UnderstandingHistory key={object.id} objectId={object.id} secretaryId={secretaryId} revision={state.revision} sources={state.sources} objects={state.objects} evidence={evidence}/>}
      {(tab === 'overview' || !object) && <>{!editing && object ? <><div className="cs-section-heading"><span className="cs-badge">{statusLabel(object.status)}</span><IconButton icon={Pencil} title="编辑基本信息" onClick={() => setEditing(true)}/></div><ObjectDetails object={object}/>
        <DraftLinks key={sourceId} object={object} state={state} sourceId={sourceId} api={api}/></> : <><label>名称<input value={draft.title} onChange={e => edit({ title: e.target.value })}/></label>{object && <><label>状态<input value={draft.status} onChange={e => edit({ status: e.target.value })}/></label><label>认识性质<select value={draft.certainty} onChange={e => edit({ certainty: e.target.value })}><option value="requirement">要求</option><option value="observation">观测</option><option value="inference">推断</option><option value="unresolved">未决</option></select></label><FieldEditor label="概要" value={draft.fields.summary ?? ''} change={summary => edit({ fields: { ...draft.fields, summary } })}/><label className="cs-check"><input type="checkbox" checked={draft.protected} onChange={e => edit({ protected: e.target.checked })}/>秘书修改时须经我确认</label></>}</>}
      {placement && <details className="cs-advanced"><summary>组织位置</summary><label>上级分组<select value={placement.parentId ?? ''} onChange={e => commit([{ type: 'placement.put', placement: { ...placement, parentId: e.target.value || null, position: null } }], '移动组织入口')}><option value="">根层级</option>{Object.values(state.placements).filter(p => p.sourceId === sourceId && p.id !== placement.id).map(p => <option key={p.id} value={p.id}>{displayText(p.label || state.objects[p.objectId]?.title)}</option>)}</select></label><div className="cs-actions"><Button icon={Plus} onClick={() => setModal({ kind: 'create', parentId: placement.id })}>添加下级</Button><Button icon={Trash2} onClick={() => setModal({ kind: 'remove', placement })}>移除入口</Button></div></details>}</>}
      {tab === 'properties' && object && <>{fields.map(([k, value]) => <FieldEditor key={k} label={fieldLabels[k] ?? k} path={k} value={value} change={v => edit({ fields: { ...draft.fields, [k]: v } })}/>)}
        <details className="cs-advanced"><summary>添加属性</summary><label>属性标识<input list="cs-suggested-fields" value={newKey} onChange={e => setNewKey(e.target.value)}/><datalist id="cs-suggested-fields">{(objectTypes[object.type]?.fields ?? []).filter(k => !Object.hasOwn(draft.fields, k)).map(k => <option key={k} value={k}>{fieldLabels[k] ?? k}</option>)}</datalist></label><label>值类型<select value={newType} onChange={e => setNewType(e.target.value)}><option value="text">文本</option><option value="number">数字</option><option value="boolean">是 / 否</option></select></label><Button icon={Plus} disabled={!/^[a-zA-Z][\w.-]{0,63}$/.test(newKey) || protectedFields.has(newKey) || Object.hasOwn(draft.fields, newKey) || ['constructor', 'prototype', '__proto__'].includes(newKey)} onClick={() => { edit({ fields: { ...draft.fields, [newKey]: newType === 'number' ? 0 : newType === 'boolean' ? false : '' } }); setNewKey(''); }}>添加属性</Button></details>
        <details className="cs-advanced"><summary>时间</summary><label>发生时间<input placeholder="ISO 8601，未知留空" value={draft.occurredAt} onChange={e => edit({ occurredAt: e.target.value })}/></label><label>获知时间<input placeholder="ISO 8601，未知留空" value={draft.learnedAt} onChange={e => edit({ learnedAt: e.target.value })}/></label></details></>}
      {tab === 'relations' && object && <><section><h3>业务关系</h3>{relations.map(r => { const other = r.from === object.id ? r.to : r.from; return <div className="cs-relation" key={r.id}><strong>{r.from === object.id ? '指向' : '来自'} · {relationLabels[r.kind] ?? r.kind}</strong><button className="cs-link" onClick={() => openObject(other)}>{documentTitle(state.objects[other])}</button><small>{displayText(relationBasis(r.basis))}</small><IconButton icon={Trash2} title="移除业务关系" onClick={() => setModal({ kind: 'removeRelation', relation: r })}/></div>; })}<Button icon={Link2} onClick={() => setModal({ kind: 'relation', from: object.id })}>建立关系</Button></section><section><h3>组织入口</h3>{refs.map(p => <p key={p.id} className="cs-muted">{state.sources[p.sourceId]?.title} / {displayText(p.label || object.title)}</p>)}<Button icon={Plus} onClick={() => setModal({ kind: 'reference', objectId: object.id })}>添加引用</Button></section></>}
      {tab === 'evidence' && object && <>{object.evidence.map((ref, i) => <button key={i} className="cs-evidence" onClick={() => evidence(ref)}><FileText size={14}/><span>{state.sources[ref.sourceId]?.title} · #{ref.seq}{ref.note && <small>{ref.note}</small>}</span><ExternalLink size={13}/></button>)}{!object.evidence.length && <p className="cs-muted">尚无来源引用</p>}<Provenance object={object}/><small className="cs-object-id">{object.id}</small></>}
      {error && <div className="cs-error">{error}<p>当前修改未保存，草稿仍保留。请重新读取当前值后核对修改。</p></div>}
    </div>{(dirty || editing) && <footer className="cs-inspector-save"><Button icon={Save} className="primary" onClick={save} disabled={!dirty}>保存修改</Button><Button onClick={restore}>恢复当前值</Button></footer>}
  </aside>;
}
