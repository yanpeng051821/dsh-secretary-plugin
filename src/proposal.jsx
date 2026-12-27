import React, { useState, useEffect } from 'react';
import { Check, X } from 'lucide-react';
import { Button } from './ui.jsx';
import { fieldLabels, Value } from './object-details.jsx';
import { changeLabels } from './understanding.mjs';

export function Proposal({ proposal: p, state, api, act }) {
  const [review, setReview] = useState(null), [error, setError] = useState('');
  useEffect(() => { let active = true; setReview(null); api(`proposal-review?id=${encodeURIComponent(p.id)}`).then(r => { if (active) setReview(r); }).catch(e => { if (active) setError(e.message); }); return () => { active = false; }; }, [p.id, state.revision]);
  return <section className="cs-proposal"><header><h3>{p.summary}</h3><small>{state.sources[p.sourceId]?.title} · 基于 v{p.baseRevision}</small></header><p>{p.reason}</p>{error && <p className="cs-error">{error}</p>}
    {p.operations.filter(op => op.change).map((op, index) => <p key={index}><strong>{changeLabels[op.change.kind]}</strong> · {op.change.reason}</p>)}
    {review && <>{review.conflicts.length > 0 && <div className="cs-error" role="alert">相关内容已修改，不能直接合入。请保留当前值，拒绝提案后重新分析。<ul>{review.conflicts.map(c => <li key={`${c.collection}:${c.id}`}>{c.title}</li>)}</ul></div>}
      <div className="cs-proposal-diff">{review.changes.map((c, i) => <section key={i}><h4>{c.title} · {fieldLabels[c.field.replace(/^fields\./, '')] ?? c.field}</h4><div><span>原值</span><Value value={c.base ?? '未设置'}/></div><div><span>当前值</span><Value value={c.current ?? '未设置'}/></div><div><span>拟议值</span><Value value={c.proposed ?? '移除'}/></div></section>)}</div></>}
    <details><summary>原始操作 · {p.operations.length} 项</summary><pre>{JSON.stringify(p.operations, null, 2)}</pre></details><div className="cs-actions"><Button icon={Check} className="primary" disabled={!review || review.revision !== state.revision || !!review.conflicts.length} onClick={() => act('proposal', { id: p.id, decision: 'accept', expectedRevision: review.revision })}>确认合入当前版本</Button><Button icon={X} onClick={() => act('proposal', { id: p.id, decision: 'reject', expectedRevision: state.revision })}>拒绝并暂停追踪</Button></div>
  </section>;
}
