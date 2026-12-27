import React, { useEffect, useState } from 'react';
import { ChevronLeft, ChevronRight, FileText } from 'lucide-react';
import { request } from './api.mjs';
import { changeLabels } from './understanding.mjs';
import { formatTime } from './model.mjs';
import { IconButton } from './ui.jsx';
import { fieldLabels, Value } from './object-details.jsx';

const describe = (value, objects) => !value ? null : value.from
  ? `${objects[value.from]?.title ?? value.from} → ${objects[value.to]?.title ?? value.to}：${value.basis}`
  : value.summary || [value.title, value.status].filter(Boolean).join(' · ');

export function UnderstandingHistory({ objectId, secretaryId, revision, objects, sources, evidence }) {
  const [offset, setOffset] = useState(0), [data, setData] = useState(null), [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    setData(null); setError('');
    request(`understanding-history?objectId=${encodeURIComponent(objectId)}&offset=${offset}`, undefined, secretaryId)
      .then(rows => { if (active) setData(rows); }).catch(e => { if (active) setError(e.message); });
    return () => { active = false; };
  }, [objectId, secretaryId, revision, offset]);
  const refs = (label, values) => !!values?.length && <details className="cs-advanced"><summary>{label} · {values.length}</summary>{values.map((ref, i) =>
    <button className="cs-evidence" key={i} onClick={() => evidence(ref)}><FileText size={14}/>{sources[ref.sourceId]?.title ?? ref.sourceId} · #{ref.seq}</button>)}</details>;
  return <section aria-label="认识沿革">
    {error ? <p role="alert" className="cs-error">{error}</p> : !data ? <p>读取记录中…</p> : !data.items.length ? <p className="cs-muted">暂无逐项变更记录。早期修改可在「版本记录」查看。</p> : <>
      {data.items.map(r => <article className="cs-evolution-entry" key={r.id}>
        <header><strong>{changeLabels[r.kind] ?? r.kind}</strong><small>v{r.revision} · {r.target === 'relation' ? '关系' : '对象'}</small></header>
        <p>{r.reason}</p>
        {r.before && <div><small>此前</small> {describe(r.before, objects)}</div>}
        {r.after && <div><small>此后</small> {describe(r.after, objects)}</div>}
        {!!r.differences?.length && <details className="cs-advanced"><summary>属性变化 · {r.differences.length}</summary><dl className="cs-detail-fields">{r.differences.map(d => {
          const key = d.key.replace(/^fields\./, '');
          return <React.Fragment key={d.key}><dt>{fieldLabels[key] ?? ({ title: '名称', certainty: '认识性质', from: '起点', to: '终点', basis: '依据' })[key] ?? key}</dt><dd><Value value={d.before === undefined ? '未设置' : d.before}/> → <Value value={d.after === undefined ? '已移除' : d.after}/></dd></React.Fragment>;
        })}</dl></details>}
        {r.approvedProposalId && <small>秘书提出 · 用户确认</small>}
        <small>记录于 {formatTime(r.at)}{r.effectiveAt && ` · 生效于 ${formatTime(r.effectiveAt)}`}</small>
        {refs('本次证据', r.evidence)}{['correction', 'transition'].includes(r.kind) && refs('先前判断的证据', r.before?.evidence)}
      </article>)}
      {data.total > 12 && <div className="cs-actions"><IconButton icon={ChevronLeft} title="较新记录" disabled={!offset} onClick={() => setOffset(Math.max(0, offset - 12))}/><small>{offset + 1}–{offset + data.items.length} / {data.total}</small><IconButton icon={ChevronRight} title="较早记录" disabled={offset + data.items.length >= data.total} onClick={() => setOffset(offset + 12)}/></div>}
    </>}
  </section>;
}
