// Vocabulary guidance, not a closed enum: domain types remain valid in the store.
export const objectTypes = {
  task: { label: '任务', meaning: '持续推进的事情，具有目标、边界与状态', fields: ['summary', 'goal', 'verification'] },
  event: { label: '事件', meaning: '影响任务的一次变化、决定或异常', fields: ['summary', 'outcome'] },
  resource: { label: '资源', meaning: '可被独立辨认和重复引用的人、机器、服务或材料', fields: ['summary', 'resourceKind', 'identityBoundary'] },
  configuration: { label: '配置', meaning: '在指定范围和时间有效的一组参数或访问约定', fields: ['summary', 'validity', 'requiresRevalidation'] },
  run: { label: '执行记录', meaning: '采用某组配置的一次执行或可区分的执行分段', fields: ['summary', 'startedAt', 'segmentEnd', 'outcome'] },
  observation: { label: '观察记录', meaning: '有时间与来源的结果，不等同于验收结论', fields: ['summary', 'sampledAt', 'boundary'] },
  artifact: { label: '产物', meaning: '有归属和位置的文件、文档或数据；同名不等于同物', fields: ['summary', 'path', 'availability'] },
  insight: { label: '认识', meaning: '从证据得到、可被修正的解释或经验', fields: ['summary', 'boundary'] },
  constraint: { label: '要求与约束', meaning: '应当满足的条件，不表示已经执行', fields: ['summary', 'validity'] },
  issue: { label: '待办与问题', meaning: '需要后续处理或核验的事项', fields: ['summary', 'outcome'] },
};
export const typeLabels = { ...Object.fromEntries(Object.entries(objectTypes).map(([key, d]) => [key, d.label])), goal: '目标', understanding: '认识', run_boundary: '执行轮次', unresolved: '待核验事项', progress: '关键进展' };
export const modelingRelations = {
  belongs_to: { label: '归属任务', direction: '成员对象 → 所属 task；仅用于明确的业务归属，任务筛选依赖它' },
  uses_config: { label: '采用配置', direction: 'run → 本轮实际采用的 configuration；仅有计划或要求时不建立' },
  observes: { label: '观测运行', direction: 'observation → 实际采样对应的 run；仅相关不等于同一轮' },
};
export const protectedFields = new Set(['legacyProvenance', 'sampleReview', 'historicalSnapshot', 'occurred_at', 'learned_at', 'cognitive_revision_at', 'approved_local_chain', 'theme_id', 'task_ids', 'documentVersion', 'documentBackup', 'documentEditedAt']);
export const formatTime = (value,locale='zh-CN') => {
  if (value === null || value === undefined || value === '') return locale==='en-US'?'Not recorded':'未记录';
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? `${date.toLocaleString(locale, { timeZone: 'Asia/Shanghai', hour12: false })} UTC+8` : String(value);
};
export const needsVerification = o => o.certainty === 'unresolved' || o.type === 'unresolved' || o.fields.requiresRevalidation === true || o.fields.verification?.status === 'pending';
export const fieldPatch = (original, edited) => Object.fromEntries(Object.entries(edited).filter(([key, value]) => !protectedFields.has(key) && JSON.stringify(value) !== JSON.stringify(original[key])));
export const sessionSources = state => Object.values(state.sources).filter(s => !s.parentSourceId);
export const sessionSourceId = (state, id) => state.sources[id]?.parentSourceId || id;
