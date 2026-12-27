export const demoEvents = [
  { seq: 0, time: '2026-11-01T09:00:00+08:00', type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '这是合成演示。准备100MB/s实例的三场景长稳测试，消息大小1k，持续观察五天。' }] } },
  { seq: 1, time: '2026-11-02T10:00:00+08:00', type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '新建200MB/s实例做同样的三场景长稳，不要停掉旧实例的长稳。这里只是新要求，还没有启动新实例。' }] } },
  { seq: 2, time: '2026-11-03T11:00:00+08:00', type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '采样看到旧实例延迟缓慢上升，先继续观察，不能据此确认根因。报告需要标注这个未决问题。' }] } },
];
export function seedDemo(store) {
  const state = store.read(); if (state.sources['demo-stability']) return;
  const sourceId = 'demo-stability', refs = seq => [{ sourceId, seq }];
  const objects = [
    { id: 'demo-100', type: 'task', title: '100MB/s 三场景长稳', status: '观察中', fields: { goal: '持续观察稳定性与缓慢变化', note: '合成演示，不代表真实机器状态' }, evidence: refs(0), certainty: 'requirement' },
    { id: 'demo-200', type: 'task', title: '200MB/s 新实例长稳', status: '待执行', fields: { goal: '新实例重复三场景测试', constraint: '不得停止旧实例长稳' }, evidence: refs(1), certainty: 'requirement' },
    { id: 'demo-config', type: 'configuration', title: '消息大小 1k', status: '要求已确认', fields: { messageSize: '1k', scope: '目标配置，未证明实际运行配置' }, evidence: refs(0), certainty: 'requirement' },
    { id: 'demo-change', type: 'observation', title: '延迟缓慢上升', status: '未决', fields: { observation: '需要继续观察；未确定原因', followup: '下次采样核对趋势与环境变化' }, evidence: refs(2), certainty: 'unresolved' },
    { id: 'demo-report', type: 'artifact', title: '长稳观察报告', status: '待复核', fields: { path: 'demo://stability-report', purpose: '保留要求、采样与未决问题', note: '演示引用，无真实文件' }, evidence: refs(2), certainty: 'requirement' },
  ];
  const placements = [
    { id: 'd-root', label: '长稳测试', parentId: null },
    { id: 'd-100', objectId: 'demo-100', parentId: 'd-root', order: 0 },
    { id: 'd-200', objectId: 'demo-200', parentId: 'd-root', order: 1 },
    { id: 'd-cfg', objectId: 'demo-config', parentId: 'd-100', order: 0 },
    { id: 'd-change', objectId: 'demo-change', parentId: 'd-100', order: 1 },
    { id: 'd-report', objectId: 'demo-report', parentId: 'd-100', order: 2 },
    { id: 'd-shared', objectId: 'demo-config', parentId: 'd-200', order: 0 },
  ];
  store.commit({ expectedRevision: state.revision, actor: 'user', summary: '加载合成长稳演示', operations: [
    { type: 'source.add', source: { id: sourceId, title: '长稳测试 · 合成演示', kind: 'demo', locator: 'demo' } },
    ...objects.map(object => ({ type: 'object.create', object })),
    ...placements.map(p => ({ type: 'placement.put', placement: { ...p, sourceId } })),
    { type: 'relation.put', relation: { id: 'demo-rel', from: 'demo-200', to: 'demo-100', kind: 'preserves-running', basis: '新实例测试不得停止旧长稳', evidence: refs(1) } },
  ] });
}
