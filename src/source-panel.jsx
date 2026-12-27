import React, { useState } from 'react';
import { MessagesSquare, RefreshCw, Play, Pause, Plus, FileText, Settings2, GitPullRequest } from 'lucide-react';
import { Button, IconButton, Modal } from './ui.jsx';
import { formatTime, sessionSources } from './model.mjs';

const states = { idle: '等待处理', reading: '读取中', modeling: '建模中', 'caught-up': '已追平当前记录', review: '待审阅', paused: '已暂停', error: '处理失败' };
export const sourceStatus = s => s.kind === 'archive' ? '历史样本' : states[s.status] ?? s.status;
const phases = { unindexed: '尚未索引', indexing: '正在建立索引', verifying: '正在校验文件', indexed: '已建立索引', error: '读取失败' };
const batchPhases = { reading: '本地读取', 'retry-reading': '核对来源并缩小范围', 'retry-modeling': '准备重新生成', modeling: '模型分析', validating: '校验改动与来源', committing: '写入认知与检查点' };
const batchOutcomes = { committed: '已提交', review: '已送审，未推进检查点', failed: '处理失败', paused: '已暂停', interrupted: '服务中断', 'caught-up': '无新增记录', planned: '已固定历史范围' };
const historyStates = { queued: '等待下一批', running: '处理中', review: '待审阅', paused: '已暂停', interrupted: '已中断', failed: '处理失败', completed: '已完成', abandoned: '已结束' };
const attemptFailures = { 'model-output-limit': '达到模型输出上限', 'model-context-limit': '超过模型上下文窗口', 'model-step-limit': '达到模型处理步数上限', 'model-timeout': '模型超时', 'model-request': '模型请求失败', 'model-tool-json': '工具参数 JSON 无效', 'model-submit-json': '文本变更单不完整', 'model-no-submit': '未提交', 'draft-rejected': '改动校验未通过', 'source-changed': '来源已变化' };
const batchRange = ({ from, to }) => from === to ? `#${from}` : `#${from}–#${to}`;
const bytes = n => n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KiB` : `${(n / 1048576).toFixed(1)} MiB`;
const positions = list => list?.length ? list.map(r => r.start === r.end ? r.start : `${r.start}–${r.end}`).join('、') : list ? '无' : '不可用';
const traceStages = { admission: '运行准入', 'source-read': '读取来源', context: '准备认知与规则', agent: '秘书 Agent', 'agent-create':'创建秘书 Agent', dispatch:'派发任务',
  'model-step': '模型步骤', 'model-response': '模型响应', 'evidence-read': '证据补读', 'cognition-read': '认知查询',
  decode: '解析提交', stage: '暂存校验', retry: '核对后重试', 'draft-check': '草案终审', 'source-check': '来源复核',
  commit: '写入事务', review: '人工审阅' };
const traceOutcomes = { started: '开始', passed: '通过', failed: '失败', skipped: '跳过', interrupted: '中断' };
const diagnosticLabels = { ...attemptFailures, 'decode-envelope': '提交边界不完整', 'decode-json': 'JSON 语法错误',
  'decode-shape': '变更单字段不符合约定', 'decode-size': '提交超过大小限制', 'evidence-scope': '证据超出已观察来源',
  'evidence-unissued': '证据引用尚未发放', 'object-scope': '对象不在会话范围内', 'relation-endpoints': '关系端点超出范围',
  'verification-evidence': '关闭待核验事项缺少本批依据', 'kit-operation': '对象或关系操作不合法',
  'measurement-owner': '数值缺少对象归属依据', 'ownership-basis': '分开整理不构成归属依据', 'relation-semantics': '关系类型或配置状态不符',
  'object-exists': '对象标识已存在', 'object-target-missing': '更新目标不存在', 'object-evidence': '对象操作缺少本批证据',
  'object-fields': '对象字段结构不合法', 'object-value': '对象值不符合约定', 'change-required': '重要修改缺少变更性质',
  'relation-evidence': '关系缺少本批证据', 'relation-value': '关系值不符合约定', 'placement-value': '导图入口不符合约定',
  'kit-graph': '整体图关系不合法', 'placement-parent-missing': '导图父节点不存在', 'placement-parent-source': '导图父节点属于其他会话',
  'placement-cycle': '导图层级形成循环', accepted: '人工接受', rejected: '人工拒绝', 'recovered-commit': '从事务记录恢复' };

export function TraceDetails({ run }) {
  if (!run.trace?.length) return null;
  return <details>
    <summary>执行证据（{run.trace.length} 条{run.traceDropped ? `，省略 ${run.traceDropped} 条` : ''}）</summary>
    <small className="cs-muted">批次 <code>{run.batchId}</code></small>
    <ol className="cs-batch-attempts">{run.trace.map((item, index) => <li key={index}>
      <time dateTime={item.at}>{new Date(item.at).toLocaleTimeString()}</time> · {traceStages[item.stage]} / {traceOutcomes[item.outcome]}
      {item.attempt != null && ` · 尝试 ${item.attempt}`}{item.step > 0 && ` · 模型步骤 ${item.step}`}{item.operation != null && ` · 操作 ${item.operation}`}
      {item.code && <> · {diagnosticLabels[item.code] && `${diagnosticLabels[item.code]} `}<code>{item.code}</code></>}
      {item.from != null && item.to != null && item.from <= item.to ? ` · ${batchRange(item)}` : item.to >= 0 ? ` · 目标 #${item.to}` : ''}
      {item.seq != null && ` · 证据 #${item.seq}`}
      {item.references?.length > 0 && ` · 引用 ${item.references.map(seq => `#${seq}`).join('、')}`}{item.referenceCount != null && ` · ${item.referenceCount} 条证据`}
      {item.referenceScopes?.length > 0 && ` · 引用状态 ${item.referenceScopes.join('、')}`}
      {item.operationTypes?.length > 0 && ` · ${item.operationTypes.join('、')}`}
      {item.objectTypes?.length > 0 && ` · 对象 ${item.objectTypes.join('、')}`}
      {item.relationKinds?.length > 0 && ` · 关系 ${item.relationKinds.join('、')}`}
      {item.kind && ` · ${item.kind}`}{item.truncated && ' · 已截短'}
      {item.characters != null && ` · ${item.characters} 字符`}{item.operations != null && ` · ${item.operations} 项操作`}
      {item.revision != null && ` · 版本 ${item.revision}`}{item.cursor != null && ` · 检查点 ${item.cursor < 0 ? '未提交' : `#${item.cursor}`}`}
      {item.inputTokens != null && ` · 输入 ${item.inputTokens} token`}{item.outputTokens != null && ` · 输出 ${item.outputTokens} token`}
      {item.agentId && <> · <code>{item.agentId}</code></>}
      {item.proposalId && <> · 提案 <code>{item.proposalId}</code></>}
      {(item.digest || item.rulesDigest) && <> · <code title={item.digest || item.rulesDigest}>{(item.digest || item.rulesDigest).slice(0, 12)}</code></>}
    </li>)}</ol>
  </details>;
}

export function SourceSelector({ state, value, onChange, label }) {
  const roots = sessionSources(state);
  if (roots.length <= 1) return <span className="cs-fixed-source" aria-label={label} title={roots[0]?.title}><MessagesSquare size={15}/>{roots[0]?.title || '暂无主会话'}</span>;
  return <select aria-label={label} value={value} onChange={e => onChange(e.target.value)}>{roots.map(s => <option key={s.id} value={s.id}>{s.title}</option>)}</select>;
}

function HistoryCoverage({ info, provenance: p }) {
  return <dl className="cs-source-facts">
    <dt>DSH 记录时间</dt><dd>{info?.firstEventAt != null ? `${formatTime(info.firstEventAt)} 至 ${formatTime(info.lastEventAt)}` : '不可用'}</dd>
    <dt>导入覆盖</dt><dd>{!p ? '不可用（未取得导入清单）' : `${p.mode ?? '模式未知'} · ${p.importedSpan === 'partial' ? '部分已观测轮次' : p.importedSpan === 'all-observed' ? '全部已观测轮次' : '范围未知'}`}</dd>
    {p && <><dt>导入时间</dt><dd>{formatTime(p.importedAt)}</dd><dt>导入时已观测</dt><dd>{p.observedTurns ?? '未知'} 轮</dd><dt>保留轮次</dt><dd>{p.retainedTurns ?? '未知'} 轮 · 原轮次位置：{positions(p.retainedRanges)}</dd><dt>省略轮次</dt><dd>{p.droppedTurns ?? '未知'} 轮 · 原轮次位置：{positions(p.omittedRanges)}</dd>{p.rangesTruncated && <><dt>区间显示</dt><dd>仅列出各类前 32 个区间</dd></>}</>}
    <dt>原始历史完整性</dt><dd>未知</dd>
    {info && <><dt>上次本地核对</dt><dd>{formatTime(info.checkedAt)}</dd></>}
  </dl>;
}

export function BatchPreview({ preview, close }) {
  const { range } = preview;
  return <Modal title="外发内容预览" wide close={close}><div className="cs-modal-body">
    <p className="cs-muted">{preview.notice}</p>
    {range ? <><p><strong>DSH 事件 {batchRange(range)}</strong> · {range.userMessages} 条用户消息 · {range.evidenceEntries ?? 0} 条证据索引 · {range.more ? '之后仍有记录' : '到当前记录末尾'}</p><details><summary>查看所选文本及认知上下文</summary><pre>{preview.content}</pre></details></> : <p>没有未处理的事件。</p>}
  </div></Modal>;
}

function BatchActivity({ run }) {
  if (!run) return null;
  const running = run.outcome === 'running', last = run.attempts.at(-1);
  return <section className="cs-batch-activity" aria-label="批次记录">
    <div className="cs-section-heading"><h4>{running ? '当前批次' : '最近一批'}</h4><span>{running ? batchPhases[run.phase] : batchOutcomes[run.outcome]}</span></div>
    <dl className="cs-source-facts">
      <dt>模型配置</dt><dd>{run.provider ? `${run.provider} / ${run.model}` : '未启动模型'}</dd>
      {!running && ['failed', 'paused', 'interrupted'].includes(run.outcome) && <><dt>停止阶段</dt><dd>{traceStages[run.failure?.stage] ?? batchPhases[run.phase]}</dd></>}
      {run.outcome === 'committed' && <><dt>提交结果</dt><dd>{run.operations ? `${run.operations} 项操作` : '无认知改动，仅推进检查点'} · 版本 {run.revision}</dd></>}
      {run.outcome === 'review' && <><dt>待审阅</dt><dd>{run.operations} 项操作</dd></>}
      {last && <><dt>DSH 事件</dt><dd>{batchRange(last)} · {last.userMessages} 条用户消息 · {last.evidenceEntries} 条证据索引</dd>
        <dt>模型活动</dt><dd>{last.steps ? `${last.steps} 次模型调用 · ${last.evidenceReads} 次证据补读 · ${last.cognitionReads} 次认知查询` : '尚无模型调用记录'}{last.submitAttempts > 0 && <> · {last.submitAttempts} 次提交{last.rejectedSubmissions > 0 && `（${last.rejectedSubmissions} 次未通过）`}</>}</dd></>}
    </dl>
    {run.attempts.length > 1 || run.phase === 'retry-reading' || run.phase === 'retry-modeling' ? <ol className="cs-batch-attempts">
      {run.attempts.map((attempt, index) => <li key={index}>{index ? (attempt.from === run.attempts[0].from && attempt.to === run.attempts[0].to ? '重新生成' : '缩批重试') : '首次尝试'} {batchRange(attempt)}{attempt.submission === 'text' && ' · 文本提交'}{attempt.code && ` · ${attemptFailures[attempt.code] ?? '处理失败'}`}</li>)}
    </ol> : null}
    <TraceDetails run={run}/>
  </section>;
}

function SessionDetail({ s, attachments, progress = {}, active, modelIssue, state, api, refresh, choose, commit, act, go }) {
  const [check, setCheck] = useState(null), [failure, setFailure] = useState(null), [busy, setBusy] = useState(''), [preview, setPreview] = useState(null);
  const [historyBatches, setHistoryBatches] = useState(null);
  const archive = s.kind === 'archive', dsh = s.kind === 'dsh';
  const checkpoint = s.cursor < 0 ? '尚无已提交事件' : `#${s.cursor}`;
  const pending = Object.values(state.proposals).some(p => p.sourceId === s.id && p.status === 'pending');
  const remaining = progress.remainingEvents;
  const history = progress.historyJob;
  const historyPending = history && !['completed', 'abandoned'].includes(history.status);
  const canStartHistory = !historyPending && dsh && remaining !== 0;
  const blocked = pending ? '本批有待审阅改动，审阅后才能继续。'
    : active ? '正在处理本批。' : busy ? '正在本地读取。'
    : modelIssue || null;
  const workbenchSource = state.primarySourceId ?? sessionSources(state).find(row => row.kind !== 'archive')?.id;
  const localRead = async action => {
    setBusy(action); setFailure(null);
    try {
      if (action === 'check') setCheck(await api('source-check', { sourceId: s.id }));
      else if (action === 'batches') setHistoryBatches(await api(`recent-batches?sourceId=${encodeURIComponent(s.id)}`));
      else setPreview(await api(`preview?sourceId=${encodeURIComponent(s.id)}`));
      await refresh();
    } catch (e) { setFailure({ action, message: e.message }); } finally { setBusy(''); }
  };
  const process = async (mode) => {
    setBusy('process');
    try { await act('process', { sourceId: s.id, mode }); }
    finally { setBusy(''); }
  };
  return <section className="cs-source-section cs-source-detail">
    <div className="cs-section-heading"><h3><button className="cs-link" onClick={() => choose(s.id)}>{s.title}</button></h3><span className={`cs-badge ${s.status}`}>{active ? batchPhases[progress.batchRun?.phase] ?? '处理中' : sourceStatus(s)}</span></div>
    <small className="cs-muted">{s.kind === 'codebuddy' ? 'CodeBuddy 原始转录（旧版关联）' : s.kind.toUpperCase()} · {s.locator}</small>
    {!archive && s.id === workbenchSource && <div className="cs-actions">
      <Button icon={Play} onClick={() => go('activity')}>打开处理工作台</Button>
      <Button icon={FileText} disabled={active || !!busy} onClick={() => localRead('preview')}>本地预览下一批</Button>
    </div>}
    {!archive && s.id !== workbenchSource && <div className="cs-processing">
      <h3>会话处理</h3>
      <div className="cs-actions">
        <Button icon={Play} className="primary" disabled={!!blocked} onClick={() => process(canStartHistory ? 'history' : undefined)}>{historyPending ? '继续历史作业' : canStartHistory ? '处理现有历史' : s.status === 'error' ? '重试建模' : remaining === 0 ? '检查新增并处理' : s.cursor < 0 ? '开始处理会话' : '处理下一批'}</Button>
        {canStartHistory && <Button icon={MessagesSquare} disabled={!!blocked} onClick={() => process()}>仅处理下一批</Button>}
        <Button icon={FileText} disabled={active || !!busy} onClick={() => localRead('preview')}>{busy === 'preview' ? '正在准备预览…' : '本地预览下一批'}</Button>
        <IconButton icon={Pause} title={historyPending ? '暂停历史作业' : '暂停本批'} disabled={!active && history?.status !== 'queued'} onClick={() => act('pause', { sourceId: s.id })}/>
        {pending ? <Button icon={GitPullRequest} onClick={() => go('review')}>前往审阅</Button> : modelIssue ? <Button icon={Settings2} onClick={() => go('settings')}>设置模型</Button> : null}
      </div>
      <p className="cs-muted" role="status">{blocked || (remaining === 0 ? '当前记录已处理完，可以检查新增内容。' : `从 DSH 事件 #${s.cursor + 1} 开始 · 每批最多 ${state.settings.batchSize} 条用户消息`)}</p>
      <BatchActivity run={progress.batchRun}/>
      {progress.batchRun && <Button icon={FileText} disabled={!!busy} onClick={() => localRead('batches')}>查看最近 20 批</Button>}
      {history && <><p><strong>历史作业</strong> · {historyStates[history.status]} · {history.from <= history.to ? batchRange(history) : '无新增记录'}</p>
        {historyPending && !active && !pending && history.status !== 'queued' &&
          <Button icon={Pause} disabled={!!busy} onClick={() => act('history-abandon', { sourceId: s.id })}>结束作业，保留进度</Button>}</>}
      {historyBatches && (historyBatches.length ? <ol className="cs-batch-attempts" aria-label="最近批次">{historyBatches.map(batch =>
        <li key={batch.batchId}>{formatTime(batch.startedAt)} · {batch.attempts.length ? batchRange(batch.attempts.at(-1)) : '未进入建模'} · {batchOutcomes[batch.outcome] ?? batchPhases[batch.phase]}<TraceDetails run={batch}/></li>)}</ol> : <p>暂无批次记录。</p>)}
      {s.error && <p className="cs-error" role="alert">{progress.batchRun?.failure?.message ?? s.error} 已保留检查点：{checkpoint}</p>}
    </div>}
    {!archive && <dl className="cs-source-facts">
      <dt>已提交进度</dt><dd>{s.cursor + 1} / {progress.totalEvents ?? '未知'} 个事件 · 检查点 {checkpoint}</dd>
      <dt>最近状态更新</dt><dd>{formatTime(s.updatedAt)}</dd>
      {dsh && <><dt>本地读取</dt><dd>{phases[progress.phase] || '尚未读取'}{progress.totalBytes != null && <> · {bytes(progress.indexedBytes || 0)} / {bytes(progress.totalBytes)}</>}
        {progress.totalBytes > 0 && <progress aria-label="本地索引字节进度" max={progress.totalBytes} value={progress.indexedBytes || 0}/>}</dd></>}
    </dl>}
    <HistoryCoverage info={check} provenance={progress.importCoverage}/>
    {attachments.length > 0 && <div className="cs-source-attachments"><strong>证据附件</strong>{attachments.map(a => <div key={a.id}><FileText size={14}/> {a.title}</div>)}</div>}
    {failure && <p className="cs-error" role="alert">{failure.action === 'preview' ? '本地预览' : failure.action === 'batches' ? '查询批次' : '本地核对'}失败：{failure.message} · 已保留检查点：{checkpoint}</p>}
    <div className="cs-actions">{dsh && <Button icon={RefreshCw} disabled={!!busy || active} onClick={() => localRead('check')}>{busy === 'check' ? '正在核对历史…' : failure?.action === 'check' ? '重试本地核对' : '核对历史（不调用模型）'}</Button>}
      {!archive && <label className="cs-check"><input type="checkbox" aria-label={`追踪 ${s.title}`} checked={s.tracking} onChange={e => commit([{ type: 'source.update', id: s.id, patch: { tracking: e.target.checked } }], '调整追踪设置')}/>持续追踪{!state.settings.automatic && <small className="cs-muted">（自动处理未开启）</small>}</label>}
    </div>
    {preview && <BatchPreview preview={preview} close={() => setPreview(null)}/>}
  </section>;
}

function LegacyAssociation({ api, state, refresh }) {
  const [choices, setChoices] = useState(null), [error, setError] = useState(''), [busy, setBusy] = useState(false);
  const work = async fn => { setBusy(true); setError(''); try { await fn(); } catch (e) { setError(e.message); } finally { setBusy(false); } };
  return <section><Button icon={RefreshCw} disabled={busy} onClick={() => work(async () => setChoices(await api('sources')))}>列出可关联的 DSH 会话</Button>
    {choices?.map(s => <div key={s.id} className="cs-source-row"><MessagesSquare size={16}/><div>{s.title}<small>{s.workspace?.title} · {s.cwd}</small></div><Button icon={Plus} disabled={busy} onClick={() => work(async () => { await api('associate', { source: s, expectedRevision: state.revision, requestId: crypto.randomUUID() }); await refresh(); })}>关联主会话</Button></div>)}
    {choices?.length === 0 && <p>暂无可关联的 DSH 会话</p>}{error && <p className="cs-error" role="alert">{error}</p>}</section>;
}

export function SourcesView({ state, coverage, running, ...props }) {
  const roots = sessionSources(state);
  return <div className="cs-page cs-sources"><div className="cs-page-heading"><div><h2>关联会话</h2><span className="cs-muted">{roots.length > 1 ? `历史多会话 · ${roots.length} 个（保留原关联）` : roots.length ? '主会话' : '尚未关联'}</span></div></div>
    {!roots.length && <LegacyAssociation state={state} {...props}/>}
    {roots.map(s => <SessionDetail key={s.id} s={s} state={state} progress={coverage[s.id]} active={running.includes(s.id)} attachments={Object.values(state.sources).filter(a => a.parentSourceId === s.id)} {...props}/>)}
  </div>;
}
