import { displayText, documentTitle } from './reading.mjs';
import React, { useState, useMemo } from 'react';
import { Search, ShieldCheck, FilterX, ArrowDownWideNarrow, History, Download, Boxes } from 'lucide-react';
import { Button, Modal } from './ui.jsx';
import { taskMemberships } from './task-scope.mjs';
import { typeLabels, formatTime, needsVerification, sessionSources, sessionSourceId } from './model.mjs';

export { typeLabels } from './model.mjs';
export const statusLabel = value => ({ historical: '历史记录', historical_restarted_and_observed_not_accepted: '历史：重启后观察，未验收', historical_parallel_observed_not_accepted: '历史：并行观察，未验收', open: '进行中' })[value] ?? value;
export const certaintyLabels = { requirement: '要求', observation: '观测', inference: '推断', unresolved: '未决' };
const date = formatTime;
const actors = { user: '用户', secretary: '秘书', system: '系统' };
function SelectFilter({ title, value, change, options }) {
  return <label>{title}<select aria-label={`筛选${title}`} value={value} onChange={e => change(e.target.value)}><option value="">全部</option>{options.map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></label>;
}
export function ObjectDirectory({ state, selected, select }) {
  const [query, setQuery] = useState(''), [filters, setFilters] = useState({}), [sort, setSort] = useState('updated');
  const objects = Object.values(state.objects);
  const tasks = useMemo(() => taskMemberships(state), [state]);
  const sources = useMemo(() => {
    const result = new Map(objects.map(o => [o.id, new Set((o.evidence ?? []).map(r => sessionSourceId(state, r.sourceId)))]));
    for (const p of Object.values(state.placements)) if (p.objectId) result.get(p.objectId)?.add(p.sourceId);
    return result;
  }, [state]);
  const set = (key, value) => setFilters(previous => ({ ...previous, [key]: value }));
  const rows = objects.filter(o => (!query || `${o.title} ${o.id} ${o.type} ${typeLabels[o.type] ?? ''} ${o.fields.summary ?? ''}`.toLowerCase().includes(query.toLowerCase())) && (!filters.task || tasks.get(o.id).has(filters.task)) && (!filters.type || o.type === filters.type) && (!filters.status || o.status === filters.status) && (!filters.certainty || o.certainty === filters.certainty) && (!filters.source || sources.get(o.id).has(filters.source)) && (!filters.protection || o.protected === (filters.protection === 'yes')) && (!filters.archive || o.archived === (filters.archive === 'yes')) && (!filters.unresolved || needsVerification(o))).sort((a,b) => sort === 'name' ? a.title.localeCompare(b.title, 'zh-CN') : sort === 'type' ? a.type.localeCompare(b.type) : b.updatedAt.localeCompare(a.updatedAt));
  const unique = key => [...new Set(objects.map(o => o[key]))].sort().map(v => [v, key === 'type' ? typeLabels[v] ?? v : statusLabel(v)]);
  const active = !!query || Object.values(filters).some(Boolean);
  return <div className="cs-page cs-directory"><div className="cs-page-heading"><div><h2>对象目录</h2><span className="cs-muted">{rows.length} / {objects.length}</span></div><label className="cs-search"><Search size={16}/><input aria-label="搜索对象" value={query} onChange={e => setQuery(e.target.value)} placeholder="搜索名称、类型或 ID"/></label></div>
    <div className="cs-filters"><SelectFilter title="归属任务" value={filters.task ?? ''} change={v => set('task', v)} options={objects.filter(o => o.type === 'task').map(o => [o.id, o.title])}/><SelectFilter title="类型" value={filters.type ?? ''} change={v => set('type', v)} options={unique('type')}/><SelectFilter title="状态" value={filters.status ?? ''} change={v => set('status', v)} options={unique('status')}/><SelectFilter title="认识性质" value={filters.certainty ?? ''} change={v => set('certainty', v)} options={Object.entries(certaintyLabels)}/><SelectFilter title="来源会话" value={filters.source ?? ''} change={v => set('source', v)} options={sessionSources(state).map(s => [s.id, s.title])}/><SelectFilter title="保护状态" value={filters.protection ?? ''} change={v => set('protection', v)} options={[["yes", '用户保护'], ['no', '未保护']]}/><SelectFilter title="归档状态" value={filters.archive ?? ''} change={v => set('archive', v)} options={[["no", '未归档'], ['yes', '已归档']]}/></div>
    <div className="cs-directory-toolbar"><label className="cs-check"><input type="checkbox" checked={!!filters.unresolved} onChange={e => set('unresolved', e.target.checked)}/>仅待核验</label><span className="cs-muted">{active ? '已应用筛选' : '全部建模对象'}</span><Button icon={FilterX} disabled={!active} onClick={() => { setFilters({}); setQuery(''); }}>清除筛选</Button><label className="cs-sort"><ArrowDownWideNarrow size={15}/><select aria-label="对象排序" value={sort} onChange={e => setSort(e.target.value)}><option value="updated">最近修改</option><option value="name">名称</option><option value="type">类型</option></select></label></div>
    <div className="cs-table-wrap"><table><thead><tr><th>对象</th><th>类型</th><th>归属任务</th><th>状态</th><th>认识性质</th><th>来源会话</th><th>最近修改</th></tr></thead><tbody>{rows.map(o => <tr key={o.id} className={selected === o.id ? 'selected' : ''} onClick={() => select(o.id)}><td><button className="cs-object-title" onClick={() => select(o.id)}>{o.protected && <ShieldCheck size={13}/>}<strong>{documentTitle(o)}</strong></button>{o.fields.summary && <small className="cs-directory-summary" title={displayText(o.fields.summary)}>{displayText(o.fields.summary)}</small>}{o.archived && <small>已归档</small>}</td><td><span className="cs-badge" title={o.type}>{typeLabels[o.type] ?? o.type}</span></td><td>{[...tasks.get(o.id)].map(id => state.objects[id]?.title).join('、') || '未声明'}</td><td title={o.status}>{statusLabel(o.status)}</td><td>{certaintyLabels[o.certainty] ?? o.certainty}</td><td>{[...sources.get(o.id)].map(id => state.sources[id]?.title).filter(Boolean).join('、') || '未关联'}</td><td className="cs-date">{date(o.updatedAt)}</td></tr>)}</tbody></table></div>
    {!rows.length && <div className="cs-empty"><Boxes size={30}/><h3>{active ? '没有符合条件的对象' : '尚无建模对象'}</h3>{active && <Button onClick={() => { setFilters({}); setQuery(''); }}>清除筛选</Button>}</div>}
  </div>;
}

export function HistoryView({ history, state, api }) {
  const [actor, setActor] = useState(''), [query, setQuery] = useState(''), [snapshot, setSnapshot] = useState(null), [error, setError] = useState('');
  const rows = history.filter(h => (!actor || h.actor === actor) && (!query || `${h.summary} ${h.revision}`.includes(query)));
  const load = async revision => { try { const result = await api(`snapshot?revision=${revision}`); setSnapshot(result.state); setError(''); } catch (e) { setError(e.message); } };
  const description = op => {
    const id = op.id ?? op.object?.id ?? op.placement?.objectId;
    const title = op.object?.title ?? state.objects[id]?.title ?? op.source?.title ?? op.patch?.name ?? '';
    const names = { 'profile.update': '秘书资料', 'settings.update': 'Agent 设置', 'source.add': '关联会话', 'source.update': '更新来源', 'source.remove': '移除来源', 'object.create': '创建对象', 'object.update': '修改对象', 'object.remove': '删除对象', 'placement.put': '调整导图', 'placement.remove': '移除入口', 'relation.put': '建立关系', 'relation.remove': '移除关系', 'proposal.put': '待审阅建议', 'proposal.resolve': '处理建议', 'batch.skip': '跳过无价值片段' };
    return `${names[op.type] ?? op.type}${title ? ` · ${title}` : ''}`;
  };
  return <div className="cs-page"><div className="cs-page-heading"><div><h2>版本记录</h2><span className="cs-badge">当前 v{state.revision}</span></div><span className="cs-muted">最近 {history.length} 个版本</span></div>
    <div className="cs-history-filters"><label className="cs-search"><Search size={16}/><input aria-label="搜索变更记录" value={query} onChange={e => setQuery(e.target.value)} placeholder="搜索变更或版本号"/></label><SelectFilter title="变更来源" value={actor} change={setActor} options={Object.entries(actors)}/></div>
    {error && <p className="cs-error">{error}</p>}
    <div className="cs-timeline">{rows.map(h => <details key={h.revision}><summary><span className="cs-revision">v{h.revision}</span><strong>{h.summary}</strong><small>{actors[h.actor]} · {date(h.at)}</small></summary><div className="cs-version-details"><div className="cs-section-heading"><span>{h.operations.length} 项变更</span><Button icon={History} onClick={() => load(h.revision)}>查看版本快照</Button></div><ul>{h.operations.slice(0, 12).map((op, index) => <li key={index}>{description(op)}</li>)}</ul>{h.operations.length > 12 && <p className="cs-muted">另有 {h.operations.length - 12} 项</p>}<details><summary>原始变更数据</summary><pre>{JSON.stringify(h.operations, null, 2)}</pre></details></div></details>)}</div>
    {!rows.length && <div className="cs-empty"><History size={30}/><h3>没有匹配的变更记录</h3></div>}
    {snapshot && <Modal title={`版本 v${snapshot.revision} · 只读快照`} close={() => setSnapshot(null)} wide><div className="cs-modal-body"><div className="cs-snapshot-counts"><span>{Object.keys(snapshot.objects).length} 对象</span><span>{Object.keys(snapshot.relations).length} 关系</span><span>{Object.keys(snapshot.placements).length} 导图入口</span></div><div className="cs-table-wrap"><table><thead><tr><th>对象</th><th>类型</th><th>状态</th></tr></thead><tbody>{Object.values(snapshot.objects).map(o => <tr key={o.id}><td>{o.title}</td><td>{typeLabels[o.type] ?? o.type}</td><td>{o.status}</td></tr>)}</tbody></table></div><details><summary>完整快照数据</summary><pre>{JSON.stringify(snapshot, null, 2)}</pre></details></div></Modal>}
  </div>;
}
