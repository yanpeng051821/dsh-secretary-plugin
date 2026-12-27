import { displayText, draftMetadata, paragraphs } from './reading.mjs';
import React from 'react';
import { formatTime, modelingRelations, protectedFields } from './model.mjs';

export const relationLabels = { ...Object.fromEntries(Object.entries(modelingRelations).map(([kind, value]) => [kind, value.label])),
  configures: '配置对象', runs_on: '执行机器', tests: '被测对象', inherits_config: '沿用部分配置', produces: '关联产物', continues: '接续执行', derived_from: '数据来自', supports: '支持', constrains: '约束', refines: '细化', follows: '接续', references: '引用', parallel_with: '并行且各自继续', recorded_within: '历史内容归属', artifact_context: '产物使用场景', named_relation: '历史关联' };
export const fieldLabels = {
  documentVersion: '文档内容版本', documentBackup: '修改前备份位置', documentEditedAt: '文档保存时间', managedNote: '秘书空间内创建的笔记',
  purpose: '用途', scope: '适用范围', constraint: '约束', observation: '观察', followup: '后续事项', existence_checked_at: '存在性检查时间', path_kind: '位置类型', learned_at: '历史获知时间', version: '版本', reviewedAt: '复核时间', timeBoundary: '时间边界', sourceRefs: '原始来源行', objectId: '历史对象ID', snapshotPath: '历史快照位置', start_line: '起始行', end_line: '结束行', kind: '记录类型',
  verification: '核验记录', items: '待核验事项', resolutions: '本次关闭事项', item: '事项', seq: '证据序号', status: '状态', pending: '待核验', learnedAt: '获知时间', occurredAt: '发生时间',
  summary: '概要', goal: '目标', note: '说明', as_of: '历史观察截至', capacityNote: '规格边界', coverage: '本次覆盖范围',
  resourceKind: '资源用途', accessEndpoint: '历史接入端点', cloudInstanceId: '云资源ID', identityBoundary: '身份与时效边界', instanceId: '实例ID', region: '地域', bootstrap: 'Kafka接入地址', protocol: '协议', capacity: '实例规格',
  transport: '访问链路', host: '接入地址', port: '端口', username: '登录用户', workDir: '工作目录', credentialRef: '凭据引用', credentialNote: '凭据状态', requiresRevalidation: '需要重新验证', validity: '适用时间与范围',
  messageSize: '消息大小', consumerGroup: '消费组', consumerThreadsPerScenario: '每场景消费线程', consumerRateLimit: '消费限速', tool: '执行工具', scenarios: '场景参数', scenario: '场景', targetQps: '目标QPS', producerThreads: '生产线程', batchSize: '事务批次大小', changedScope: '调整范围',
  startedAt: '启动命令时间', segmentEnd: '分段结束', endMeaning: '分段含义', firstReadback: '首次工具读回', outcome: '结果与边界', observedThrough: '观察截至', restartScope: '重启范围', sampledAt: '采样时间', metrics: '采样指标', boundary: '证据边界',
  samples: '采样条数', groupState: '消费组状态', qpsRange: 'QPS区间', maximumLagTotal: '最大总Lag', reportedDuration: '历史报告时长', measurementWindow: '采样窗口', hostScope: '文件所在机器', paths: '远端产物路径', path: '本地产物路径', availability: '可用性', body_verified: '完整正文已复核', external_locator: '历史位置描述', exists: '当前存在性',
  normalQps: '普通QPS', idemQps: '幂等QPS', transQps: '事务QPS', transErrors: '事务错误数', lagTotal: '总Lag', brokers: 'Broker数', urp: 'URP', leaderless: '无Leader分区', topics: 'Topic', partitions: '每Topic分区数', replicationFactor: '副本数', normal: '普通', idem: '幂等', trans: '事务',
};
const technical = new Set(['summary', 'kind', ...protectedFields]);
const renderScalar = value => value === null ? '未核实 / 未配置' : typeof value === 'boolean' ? value ? '是' : '否' : String(value);
export function Value({ value }) {
  if (Array.isArray(value)) return <ul className="cs-detail-list">{value.map((v, i) => <li key={i}><Value value={v}/></li>)}</ul>;
  if (value && typeof value === 'object') return <dl className="cs-detail-fields">{Object.entries(value).map(([k, v]) => <React.Fragment key={k}><dt>{fieldLabels[k] ?? k}</dt><dd><Value value={v}/></dd></React.Fragment>)}</dl>;
  return <span>{typeof value === 'string' && /^\d{4}-\d\d-\d\dT/.test(value) && Number.isFinite(Date.parse(value)) ? formatTime(value) : displayText(renderScalar(value))}</span>;
}
export function ObjectDetails({ object }) {
  const fields = Object.entries(object.fields).filter(([key]) =>
    !technical.has(key) && !(object.type === 'artifact' && draftMetadata.has(key)));
  const text = paragraphs(object.fields.summary);
  const attributes = <dl className="cs-detail-fields">{fields.map(([key, value]) =>
    <React.Fragment key={key}><dt>{fieldLabels[key] ?? key}</dt><dd><Value value={value}/></dd></React.Fragment>)}</dl>;
  return <div className="cs-readable-details">
    {text.length > 0 && <div className="cs-object-summary">{text.map((sentence, i) => <p key={i}>{sentence}</p>)}</div>}
    {fields.length > 0 && (text.length > 0 && (fields.length > 3 || fields.some(([, value]) => value && typeof value === 'object'))
      ? <details className="cs-attributes"><summary>核对要点 · {fields.length}</summary>{attributes}</details>
      : attributes)}
  </div>;
}
export function relationBasis(value) {
  try { const parsed = JSON.parse(value); return parsed.meaning ?? value; } catch { return value; }
}

export function FieldEditor({ value, change, label, path = '', readOnly = false }) {
  if (readOnly) return <Value value={value}/>;
  if (Array.isArray(value)) return <fieldset className="cs-property-array"><legend>{label}</legend>{value.map((v, index) => <div className="cs-property-item" key={index}><FieldEditor value={v} label={`${label} ${index + 1}`} path={`${path}.${index}`} change={next => change(value.map((item, i) => i === index ? next : item))}/></div>)}</fieldset>;
  if (value && typeof value === 'object') return <fieldset className="cs-property-group"><legend>{label}</legend>{Object.entries(value).map(([key, v]) => <FieldEditor key={key} label={fieldLabels[key] ?? key} path={`${path}.${key}`} value={v} change={next => change({ ...value, [key]: next })} readOnly={protectedFields.has(key)}/>)}</fieldset>;
  return <label className={typeof value === 'boolean' ? 'cs-check' : ''}>{typeof value === 'boolean' ? <><input aria-label={label} type="checkbox" checked={value} onChange={e => change(e.target.checked)}/>{label}</> : <>{label}{typeof value === 'number' ? <input aria-label={label} type="number" step="any" value={value} onChange={e => change(e.target.value === '' ? null : Number(e.target.value))}/> : <textarea aria-label={label} rows={typeof value === 'string' && value.length > 70 ? 3 : 1} value={value ?? ''} placeholder={value === null ? '未记录' : undefined} onChange={e => change(e.target.value || null)}/>}</>}</label>;
}

export function Provenance({ object }) {
  const fields = Object.entries(object.fields).filter(([key]) => protectedFields.has(key));
  return <><dl className="cs-detail-fields"><dt>发生时间</dt><dd>{formatTime(object.occurredAt)}</dd><dt>获知时间</dt><dd>{formatTime(object.learnedAt)}</dd><dt>记录建立</dt><dd>{formatTime(object.createdAt)}</dd><dt>最近修改</dt><dd>{formatTime(object.updatedAt)}</dd></dl>{fields.map(([key, value]) => <details key={key} className="cs-advanced"><summary>{({ legacyProvenance: '原始行号与历史来源', sampleReview: '样本复核记录', occurred_at: '历史发生时间记录', cognitive_revision_at: '历史认识修订记录' })[key] ?? key}</summary><Value value={value}/></details>)}</>;
}
