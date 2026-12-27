import React, { useEffect, useState } from 'react';
import { Activity, AlertTriangle, ChevronDown, ChevronRight, CircleCheck, CirclePause, CirclePlay, FileClock, Layers3, LoaderCircle, RefreshCw, ShieldCheck } from 'lucide-react';
import { Button, IconButton } from './ui.jsx';
import { formatTime } from './model.mjs';
import { TraceDetails } from './source-panel.jsx';
import { ObservationPanel } from './observation-panel.jsx';

export const modeLabels = { full: '全量处理现有历史', incremental: '增量处理一批' };
const phases = { reading: '本地读取', 'retry-reading': '核对并缩小范围', 'retry-modeling': '准备重新生成',
  modeling: '模型分析', validating: '校验改动与来源', committing: '写入认知与检查点' };
const outcomes = { committed: '已提交', review: '待审阅', failed: '处理失败', paused: '已暂停',
  interrupted: '服务中断', 'caught-up': '无新增记录', planned: '已固定历史范围', running: '运行中', idle: '尚未启动', queued: '等待下一批', pending: '待处理' };
const stages = { admission: '运行准入', 'source-read': '读取来源', context: '准备认知与规则', agent: '秘书 Agent', 'agent-create':'创建秘书 Agent', dispatch:'派发任务',
  'model-step': '模型步骤', 'model-response': '模型响应', 'evidence-read': '证据补读', 'cognition-read': '认知查询',
  decode: '解析提交', stage: '暂存校验', retry: '核对后重试', 'draft-check': '草案终审', 'source-check': '来源复核',
  commit: '写入事务', review: '人工审阅' };
const codes = { 'model-output-limit': '达到模型输出上限', 'model-context-limit': '超过模型上下文窗口', 'model-step-limit': '达到模型处理步数上限',
  'model-timeout': '模型超时', 'model-request': '模型请求失败', 'model-tool-json': '工具参数 JSON 无效', 'model-submit-json': '文本变更单不完整',
  'model-no-submit': '未提交', 'draft-rejected': '改动校验未通过', 'source-changed': '来源已变化', 'decode-envelope': '提交边界不完整',
  'decode-json': 'JSON 语法错误', 'decode-shape': '变更单字段不符合约定', 'evidence-scope': '证据超出已观察来源',
  'evidence-unissued': '证据引用尚未发放', 'object-scope': '对象不在会话范围内', 'object-fields': '对象字段结构不合法',
  'object-evidence': '对象操作缺少本批证据', 'verification-evidence': '关闭待核验事项缺少本批依据',
  'measurement-owner': '数值缺少对象归属依据', 'ownership-basis': '分开整理不构成归属依据', 'relation-semantics': '关系类型或配置状态不符',
  'closure-subject': '结束依据未指明是哪项任务', 'ungrounded-placeholder': '占位对象缺少来源依据',
  'operation-shape': '操作形状不合法', 'kit-graph': '整体图关系不合法', 'placement-parent-missing': '导图父节点不存在',
  'change-required': '重要修改缺少变更性质', 'relation-evidence': '关系缺少本批证据', 'relation-value': '关系值不符合约定' };
const label = (map, value) => map[value] ?? value ?? '未知';
const range = value => value?.from == null ? '尚未开始' : value.from === value.to ? `#${value.from}` : `#${value.from}–#${value.to}`;

function StatusPill({ outcome, phase }) {
  const tone = outcome === 'failed' ? 'error' : outcome === 'review' ? 'warning' : outcome === 'running' || outcome === 'committed' ? 'active' : 'idle';
  const Icon = outcome === 'failed' ? AlertTriangle : outcome === 'committed' ? CircleCheck : outcome === 'running' ? LoaderCircle : outcome === 'review' ? ShieldCheck : CirclePause;
  return <span className={`cs-run-pill ${tone}`}><Icon size={14} className={outcome === 'running' ? 'cs-spin' : ''}/>{outcome === 'running' ? label(phases, phase) : label(outcomes, outcome)}</span>;
}

function Metric({ label: name, value, hint }) {
  return <div className="cs-run-metric"><small>{name}</small><strong>{value}</strong>{hint && <span>{hint}</span>}</div>;
}

function LogGroup({ title, count, tone, children, defaultOpen = false }) {
  const [open, setOpen] = useState(defaultOpen);
  return <section className={`cs-log-group ${tone}`}><button className="cs-log-summary" onClick={() => setOpen(v => !v)} aria-expanded={open}>{open ? <ChevronDown size={14}/> : <ChevronRight size={14}/>}<strong>{title}</strong><span>{count}</span></button>{open && <div className="cs-log-body">{children}</div>}</section>;
}

function TraceLog({ run }) {
  const trace = run?.trace ?? [];
  const failures = trace.filter(row => row.outcome === 'failed');
  const steps = trace.filter(row => row.stage === 'model-step' && row.outcome === 'started').length;
  const reads = trace.filter(row => ['evidence-read', 'cognition-read'].includes(row.stage) && row.outcome === 'passed').length;
  return <>
    <div className="cs-log-stats"><Metric label="模型步骤" value={steps}/><Metric label="证据/认知读取" value={reads}/><Metric label="诊断事件" value={failures.length}/></div>
    <LogGroup title="失败与重试" count={failures.length} tone={failures.length ? 'warning' : 'quiet'} defaultOpen={!!failures.length}>
      {failures.length ? <ol className="cs-log-list">{failures.map((row, index) => <li key={index}><time>{formatTime(row.at)}</time><span>{label(stages, row.stage)}</span><code>{label(codes, row.code)}</code>{row.attempt != null && <small>尝试 {row.attempt}{row.step != null ? ` · 步骤 ${row.step}` : ''}</small>}{row.operation != null && <small>操作 {row.operation}</small>}</li>)}</ol> : <p className="cs-muted">本批暂无失败诊断。</p>}
    </LogGroup>
    <TraceDetails run={run}/>
  </>;
}

export function ProcessingWorkbench({ state, activity, latestRun, api, act, refresh, startError, modelIssue, go }) {
  const [runs, setRuns] = useState([]), [selected, setSelected] = useState(null), [busy, setBusy] = useState(''), [error, setError] = useState(startError ?? '');
  const [plan, setPlan] = useState({ mode: 'dynamic', batches: [] });
  const [mode, setMode] = useState(state.settings.startMode ?? 'incremental');
  const sourceId = activity?.sourceId;
  const fixed = activity?.job && !['completed', 'abandoned'].includes(activity.job.status);
  const queued = fixed && activity.job.status === 'queued';
  const [reload, setReload] = useState(0);
  useEffect(() => {
    if (!sourceId) return;
    let live = true;
    const read = async () => {
      try {
        const rows = await api(`recent-batches?sourceId=${encodeURIComponent(sourceId)}`);
        if (live) setRuns(rows);
      } catch (e) { if (live) setError(e.message); }
    };
    void read(); return () => { live = false; };
  }, [api, sourceId, activity?.running, activity?.batch?.batchId, activity?.batch?.outcome, reload]);
  useEffect(() => {
    let live = true;
    setPlan({ mode: 'dynamic', batches: [] });
    if (fixed && sourceId) api(`plan?sourceId=${encodeURIComponent(sourceId)}`).then(value => { if (live) setPlan(value); })
      .catch(e => { if (live) setError(e.message); });
    return () => { live = false; };
  }, [api, sourceId, fixed, activity?.job?.id, activity?.checkpoint, state.settings.batchSize, reload]);
  const current = activity?.batch ?? null;
  const shownId=selected??current?.batchId;
  const shown=latestRun?.batchId===shownId&&latestRun?latestRun:runs.find(run=>run.batchId===shownId);
  const recorded = runs.filter(run => !['planned', 'caught-up'].includes(run.outcome));
  const doneBatches = runs.filter(run => run.outcome === 'committed').length;
  const failedBatches = runs.filter(run => run.outcome === 'failed').length;
  const pendingReview = Object.values(state.proposals).some(p => p.sourceId === sourceId && p.status === 'pending');
  const action = async path => {
    if (!sourceId || busy) return;
    setBusy(path); setError('');
    try { await act(path, { sourceId, mode: fixed ? 'full' : mode }); setSelected(null); }
    catch (e) { setError(e.message); }
    finally { try { await refresh(); } catch (e) { setError(e.message); } setReload(n => n + 1); setBusy(''); }
  };
  const nodes = [...recorded].reverse().map(run => ({ ...run.attempts?.at(-1), status: run.outcome, run }));
  if (!activity?.running && plan.checkpoint === activity?.checkpoint) {
    for (const batch of plan.batches) nodes.push({ ...batch, status: 'pending' });
  }
  const canPause = activity?.running || queued;
  const status = activity?.running ? 'running' : pendingReview ? 'review' : queued ? 'queued'
    : activity?.status === 'paused' ? 'paused' : current?.outcome ?? 'idle';
  const openNode = run => { if (run?.batchId) setSelected(run.batchId); };
  return <div className="cs-workbench">
    <header className="cs-run-header"><div><span className="cs-eyebrow"><Activity size={14}/> 会话处理</span><h2>{state.sources[sourceId]?.title ?? '尚未关联会话'}</h2></div><div className="cs-run-header-actions"><StatusPill outcome={status} phase={current?.phase}/><IconButton icon={RefreshCw} title="刷新处理状态" onClick={() => { void refresh().catch(e => setError(e.message)); setReload(n => n + 1); }}/></div></header>
    <section className="cs-run-controls">
      <div className="cs-mode-choice" role="radiogroup" aria-label="启动方式">{Object.entries(modeLabels).map(([key, text]) => <label key={key} className={(fixed ? 'full' : mode) === key ? 'selected' : ''}><input type="radio" name="startup-mode" value={key} checked={(fixed ? 'full' : mode) === key} disabled={!!fixed || !!busy || activity?.running} onChange={() => setMode(key)}/><Layers3 size={15}/><span><strong>{text}</strong><small>{key === 'full' ? '固定当前历史末尾并逐批处理到目标' : '从已提交检查点处理下一批'}</small></span></label>)}</div>
      <div className="cs-run-actions"><span className="cs-muted">{!fixed && mode === 'incremental' && state.settings.automatic ? '本次只处理一批，并关闭自动追踪。' : ''}由你点击启动；启动即表示允许向所选模型发送精选会话内容。</span>
        {pendingReview ? <Button icon={ShieldCheck} onClick={() => go('review')}>前往审阅</Button> : <Button icon={canPause ? CirclePause : CirclePlay} className="primary" disabled={!sourceId || !!busy || (!canPause && !!modelIssue)} onClick={() => void action(canPause ? 'pause' : 'process')}>{canPause ? '暂停处理' : busy === 'process' ? '正在启动…' : fixed ? '继续全量作业' : mode === 'full' ? '启动全量处理' : '处理下一批'}</Button>}
        {fixed && !activity?.running && !pendingReview && <Button disabled={!!busy} onClick={() => void action('history-abandon')}>结束作业，保留进度</Button>}</div>
      {modelIssue && <p className="cs-muted">{modelIssue} <button className="cs-link" onClick={() => go('settings')}>设置模型</button></p>}
      {error && <p className="cs-error" role="alert">{error}</p>}
    </section>
    <ObservationPanel run={selected?shown:latestRun??shown} liveDraft={activity?.liveDraft} api={api} sourceId={sourceId} go={go} decodeCode={code=>label(codes,code)}/>
    <section className="cs-run-overview"><div className="cs-run-progress"><div><strong>事件进度</strong><span>{activity?.progress?.done ?? 0} / {activity?.progress?.total ?? '未知'}{activity?.progress?.percent != null && ` · ${activity.progress.percent}%`}</span></div><progress max={100} value={activity?.progress?.percent ?? undefined}/></div><div className="cs-run-metrics"><Metric label="每批用户消息上限" value={state.settings.batchSize}/><Metric label="近期已提交" value={doneBatches}/><Metric label="近期失败" value={failedBatches}/><Metric label="检查点" value={activity?.checkpoint >= 0 ? `#${activity.checkpoint}` : '尚无提交'} hint={fixed ? `历史目标 #${activity.job.to}` : undefined}/></div></section>
    {current && <section className="cs-current-batch"><header><div><span className="cs-eyebrow">当前批次</span><h3>{range(current)}</h3></div><StatusPill outcome={current.outcome} phase={current.phase}/></header><div className="cs-run-metrics"><Metric label="尝试" value={current.attempts}/><Metric label="模型步骤" value={current.steps}/><Metric label="暂存拒收" value={current.rejections}/><Metric label="停止阶段" value={current.failure ? label(stages, current.failure.stage) : '—'}/></div>{current.failure && <div className="cs-run-failure"><AlertTriangle size={16}/><div><strong>{label(codes, current.failure.code)}</strong><p>{current.failure.message}</p></div></div>}</section>}
    <section className="cs-batch-pipeline"><div className="cs-panel-title"><h3>批次流转</h3><span>最近 20 条运行记录 · 按时间排列</span></div><div className="cs-pipeline-scroll"><ol>{nodes.map((node, index) => <li key={node.run?.batchId ?? 'next'} className={node.status}><button disabled={!node.run} className={shown && shown.batchId === node.run?.batchId ? 'selected' : ''} onClick={() => openNode(node.run)} title={`${range(node)} · ${label(outcomes, node.status)} · ${node.userMessages ?? 0} 条用户消息 · ${node.evidenceEntries ?? 0} 条证据索引`}><span className="cs-pipeline-icon">{node.status === 'committed' ? <CircleCheck size={16}/> : node.status === 'failed' ? <AlertTriangle size={16}/> : node.status === 'running' ? <LoaderCircle size={16} className="cs-spin"/> : <span>{index + 1}</span>}</span><strong>{node.run ? '处理批次' : '下一批'}</strong><small>{range(node)}</small><em>{node.status === 'running' ? label(phases, activity?.phase) : label(outcomes, node.status)}</em></button></li>)}</ol></div></section>
    <div className="cs-workbench-grid"><section className="cs-batch-list"><div className="cs-panel-title"><h3>批次记录</h3><span>{runs.length} 条</span></div>{runs.length ? <ol>{runs.map(run => <li key={run.batchId}><button className={shown?.batchId === run.batchId ? 'selected' : ''} onClick={() => setSelected(run.batchId)}><span className={`cs-run-dot ${run.outcome}`}/><span><strong>{range(run.attempts?.at(-1) ?? run)}</strong><small>{formatTime(run.startedAt)} · {run.attempts?.length ?? 0} 次尝试</small></span><em>{label(outcomes, run.outcome === 'running' ? 'running' : run.outcome)}</em></button></li>)}</ol> : <p className="cs-muted">尚无批次记录。</p>}</section><section className="cs-log-panel"><div className="cs-panel-title"><h3>{shown ? `批次日志 ${range(shown.attempts?.at(-1) ?? shown)}` : '批次日志'}</h3><FileClock size={16}/></div>{shown ? <TraceLog run={shown}/> : <p className="cs-muted">选择批次后查看聚合日志。</p>}</section></div>
  </div>;
}
