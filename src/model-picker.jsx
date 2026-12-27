import React, { useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { request } from './api.mjs';
import { IconButton } from './ui.jsx';

const name = value => typeof value === 'string' ? value : value?.zh ?? value?.en ?? '';
const key = (provider, model) => JSON.stringify([provider, model]);

export function ModelPicker({ settings, onChange }) {
  const [catalog, setCatalog] = useState(null), [error, setError] = useState(''), [refresh, setRefresh] = useState(0);
  useEffect(() => {
    let active = true, generation = 0;
    const load = async () => {
      const version = ++generation;
      try { const data = await request('models'); if (active && version === generation) { setCatalog(data); setError(''); } }
      catch { if (active && version === generation) setError('无法读取平台模型目录'); }
    };
    void load(); window.addEventListener('focus', load);
    const timer = setInterval(load, 15000);
    return () => { active = false; clearInterval(timer); window.removeEventListener('focus', load); };
  }, [refresh]);
  const inherited = !settings.provider && !settings.model;
  const selection = inherited ? catalog?.default : settings;
  const provider = catalog?.groups.find(p => p.id === selection?.provider);
  const model = provider?.models.find(m => m.id === selection?.model);
  const selected = inherited ? '' : key(settings.provider, settings.model);
  const effort = inherited ? selection?.reasoningEffort : settings.reasoningEffort;
  return <div className="cs-model-picker">
    <div className="cs-model-heading"><label htmlFor="cs-agent-model">模型</label><IconButton icon={RefreshCw} title="刷新平台模型" onClick={() => setRefresh(n => n + 1)}/></div>
    <select id="cs-agent-model" aria-label="Agent 模型" value={selected} onChange={event => {
      if (!event.target.value) return onChange({ provider: '', model: '', reasoningEffort: '' });
      const [provider, model] = JSON.parse(event.target.value);
      const info = catalog.groups.find(p => p.id === provider)?.models.find(m => m.id === model);
      onChange({ provider, model, reasoningEffort: info?.reasoning?.defaultEffort ?? '' });
    }}>
      <option value="">跟随平台默认{catalog && inherited && model ? ` · ${name(model.name) || model.id}` : ''}</option>
      {!inherited && !model && <option value={selected}>已选模型暂不可用</option>}
      {(catalog?.groups ?? []).map(p => <optgroup key={p.id} label={name(p.name) || p.id}>{p.models.map(m => <option key={m.id} value={key(p.id, m.id)}>{name(m.name) || m.id}</option>)}</optgroup>)}
    </select>
    <div className="cs-model-caption" role="status">{error || !catalog ? error || '正在读取平台模型…' : model ? `${name(provider.name) || provider.id} · ${name(model.name) || model.id}${inherited && effort ? ` · ${name(model.reasoning?.efforts.find(e => e.id === effort)?.name) || effort}` : ''}` : inherited ? '平台默认模型暂不可用，请在 DSH 主会话中配置或选择模型' : '已保存选择保留，请检查平台提供方配置'}</div>
    {!inherited && !!model?.reasoning?.efforts.length && <label>思考强度<select aria-label="思考强度" value={effort ?? ''} onChange={e => onChange({ reasoningEffort: e.target.value })}><option value="">模型默认</option>{effort && !model.reasoning.efforts.some(e => e.id === effort) && <option value={effort}>已选强度暂不可用</option>}{model.reasoning.efforts.map(e => <option key={e.id} value={e.id}>{name(e.name) || e.id}</option>)}</select></label>}
    {!!catalog?.failures.length && <span className="cs-muted">部分提供方暂不可用</span>}
  </div>;
}
