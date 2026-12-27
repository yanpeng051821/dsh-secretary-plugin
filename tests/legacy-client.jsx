// Synthetic regression entry only. This is never imported by the DSH plugin.
import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { ReactFlow, ReactFlowProvider, Controls, Background, MiniMap, Handle, Position, useReactFlow, useNodesState, useNodesInitialized } from '@xyflow/react';
import { Network, Boxes, MessagesSquare, History, Settings2, GitPullRequest, Plus, Play, Pause, ChevronRight, ChevronDown, X, Save, RefreshCw, Download, Link2, FileText, ExternalLink, ShieldCheck, Check, Trash2, LayoutGrid, ArrowLeft, Bot, Info, Move, Pencil, CornerDownRight, PlusSquare, Activity } from 'lucide-react';
import { request } from '../src/api.mjs';
import { Button, IconButton, Modal } from '../src/ui.jsx';
import { SecretaryHub } from '../src/hub.jsx';
import { ObjectDirectory, HistoryView, typeLabels, statusLabel } from '../src/directory.jsx';
import { ProcessingWorkbench } from '../src/activity.jsx';
import { relationLabels } from '../src/object-details.jsx';
import { Inspector } from '../src/inspector.jsx';
import { Proposal } from '../src/proposal.jsx';
import { objectTypes, formatTime, sessionSources } from '../src/model.mjs';
import { mapLayout as layout } from '../src/map-layout.mjs';
import { ModelPicker } from '../src/model-picker.jsx';
import { NotesView } from '../src/notes.jsx';
import { SourcesView, SourceSelector, sourceStatus, BatchPreview } from '../src/source-panel.jsx';
import { renameTopic, insertionPoint, navigateTopic, branchIds, canReparent, reparentTopic } from '../src/map-commands.mjs';

const uuid = () => crypto.randomUUID();
const labels = typeLabels;
const time = formatTime;
const emptyView = {};

function TopicEditor({ editing }) {
  const input = useRef(null), first = useRef(true);
  useEffect(() => { if (!editing.busy) { input.current?.focus(); if (first.current) { input.current?.select(); first.current = false; } } }, [editing.busy]);
  return <input ref={input} className="nodrag nowheel cs-topic-input" aria-label="节点名称" maxLength={400} value={editing.title} disabled={editing.busy} onChange={e => editing.change(e.target.value)} onKeyDown={e => { e.stopPropagation(); if (e.nativeEvent.isComposing) return; if (e.key === 'Enter') { e.preventDefault(); editing.save(); } if (e.key === 'Escape') { e.preventDefault(); editing.cancel(); } }}/>;
}

function CognitiveNode({ data, selected }) {
  return <div className={`cs-node ${data.group ? 'group' : data.kind} ${selected ? 'selected' : ''} ${data.dropTarget ? 'drop-target' : ''} ${data.draggingBranch ? 'dragging-branch' : ''}`}>
    <Handle type="target" position={Position.Left}/>
    <span className="cs-node-kind" title={data.group ? '组织分组' : labels[data.kind] ?? data.kind}>{data.group ? <Boxes size={13}/> : data.kind === 'task' ? <Network size={13}/> : data.kind === 'artifact' ? <FileText size={13}/> : data.kind === 'configuration' ? <Settings2 size={13}/> : <span className="cs-node-dot"/>}</span>
    {data.editing ? <TopicEditor editing={data.editing}/>
      : <strong title={`${data.title}${data.status ? ` · ${statusLabel(data.status)}` : ''}`}>{data.title}</strong>}
    {data.shared > 1 && <Link2 className="cs-node-shared" size={11} aria-label="多个引用入口"/>}
    {data.children > 0 && <button className="nodrag cs-collapse" title={data.collapsed ? '展开分支' : '折叠分支'} aria-label={data.collapsed ? '展开分支' : '折叠分支'} aria-expanded={!data.collapsed} onClick={e => { e.stopPropagation(); data.toggle(); }}>{data.collapsed ? <ChevronRight size={13}/> : <ChevronDown size={13}/>}<span>{data.children}</span></button>}
    <Handle type="source" position={Position.Right}/>
  </div>;
}
const nodeTypes = { cognition: CognitiveNode };
function MapView({ state, sourceId, select, selected, commit, link, showRelations, focusId, inspect, manual, create, remove, view, updateView }) {
  const { fitView, screenToFlowPosition } = useReactFlow();
  const surface = useRef(null), menuRef = useRef(null), saving = useRef(false), dragSession = useRef(null), latestGraph = useRef(null);
  const [editing, setEditing] = useState(null), [error, setError] = useState(''), [menu, setMenu] = useState(null);
  const [drag, setDrag] = useState(null), [moving, setMoving] = useState(false);
  const refocus = () => surface.current?.focus({ preventScroll: true });
  const beginEdit = id => {
    const p = state.placements[id]; if (!p || saving.current || dragSession.current) return;
    select(id); setMenu(null); setError('');
    setEditing({ id, title: p.label || state.objects[p.objectId]?.title || '', base: state, busy: false });
  };
  const cancelEdit = () => { if (!saving.current) { setEditing(null); setError(''); refocus(); } };
  const saveEdit = async () => {
    if (!editing || saving.current) return;
    saving.current = true; setEditing(v => ({ ...v, busy: true }));
    try { const operations = renameTopic(editing.base, editing.id, editing.title); if (operations.length) await commit(operations, '修改导图节点名称', editing.base.revision); setEditing(null); setError(''); refocus(); }
    catch (e) { setError(e.message); setEditing(v => v ? { ...v, busy: false } : null); }
    finally { saving.current = false; }
  };
  useEffect(() => { setEditing(null); setError(''); setMenu(null); }, [sourceId, focusId]);
  useEffect(() => {
    if (!menu) return;
    menuRef.current?.querySelector('button')?.focus();
    const close = e => { if (!menuRef.current?.contains(e.target)) setMenu(null); };
    window.addEventListener('pointerdown', close);
    return () => window.removeEventListener('pointerdown', close);
  }, [menu]);
  const initialized = useNodesInitialized();
  useEffect(() => { const pane = document.querySelector('.cs-map'); if (!pane) return; let timer; const observer = new ResizeObserver(() => { clearTimeout(timer); timer = setTimeout(() => fitView({ padding: 32, maxZoom: 1, duration: 150 }), 150); }); observer.observe(pane); return () => { observer.disconnect(); clearTimeout(timer); }; }, [fitView]);
  const toggle = useCallback(p => { if (p) updateView(sourceId, v => ({ ...v, collapsed: { ...v.collapsed, [p.id]: !(v.collapsed?.[p.id] ?? p.collapsed) } })); }, [sourceId, updateView]);
  const graph = useMemo(() => layout(state, sourceId, toggle, focusId, manual, view), [state, sourceId, toggle, focusId, manual, view]);
  latestGraph.current = graph;
  const [localNodes, setLocalNodes, onNodesChange] = useNodesState(graph.nodes);
  useEffect(() => { if (!dragSession.current || dragSession.current.cancelled) setLocalNodes(previous => graph.nodes.map(n => ({ ...previous.find(p => p.id === n.id), ...n }))); }, [graph, moving]);
  useEffect(() => { if (!initialized) return; const timer = setTimeout(() => fitView({ padding: 32, duration: 150, maxZoom: 1 }), 150); return () => clearTimeout(timer); }, [sourceId, focusId, initialized, manual]);
  const resetDragView = () => { setDrag(null); setLocalNodes(latestGraph.current.nodes); };
  const cancelDrag = () => {
    const session = dragSession.current;
    if (!session || session.pending) return;
    session.cancelled = true; resetDragView();
  };
  useEffect(() => { cancelDrag(); }, [sourceId, focusId, manual]);
  useEffect(() => {
    const cancel = e => { if (e.type === 'blur' || e.key === 'Escape') { if (dragSession.current && !dragSession.current.pending) { e.preventDefault(); e.stopPropagation(); cancelDrag(); } } };
    window.addEventListener('keydown', cancel, true); window.addEventListener('blur', cancel);
    return () => { window.removeEventListener('keydown', cancel, true); window.removeEventListener('blur', cancel); };
  }, []);
  const startDrag = (_, node) => {
    if (saving.current) return;
    const session = { id: node.id, base: state, graph, manual, branch: branchIds(state, node.id), origin: { ...node.position }, target: null, cancelled: false };
    dragSession.current = session; setDrag(session); select(node.id); setMenu(null); setError(''); refocus();
  };
  const dragTarget = (event, session) => {
    const pointer = event.touches?.[0] ?? event.changedTouches?.[0] ?? event;
    if (!Number.isFinite(pointer.clientX) || !Number.isFinite(pointer.clientY)) return null;
    const point = screenToFlowPosition({ x: pointer.clientX, y: pointer.clientY });
    return session.graph.nodes.find(n => !session.branch.has(n.id) && canReparent(session.base, session.id, n.id) && point.x >= n.position.x && point.x <= n.position.x + n.width && point.y >= n.position.y && point.y <= n.position.y + n.height)?.id ?? null;
  };
  const updateDrag = event => {
    const session = dragSession.current;
    if (!session || session.cancelled || session.manual) return;
    const target = dragTarget(event, session);
    if (target !== session.target) { session.target = target; setDrag({ ...session }); }
  };
  const stopDrag = async (event, node) => {
    const session = dragSession.current;
    if (!session) return;
    if (session.cancelled) { dragSession.current = null; resetDragView(); return; }
    session.pending = true; saving.current = true; setMoving(true);
    try {
      if (session.manual) {
        if (node.position.x !== session.origin.x || node.position.y !== session.origin.y) updateView(sourceId, v => ({ ...v, positions: { ...v.positions, [node.id]: node.position } }));
      } else {
        const target = dragTarget(event, session), operations = target ? reparentTopic(session.base, node.id, target) : [];
        if (operations.length) {
          await commit(operations, '拖动分支调整父级', session.base.revision);
          updateView(sourceId, v => ({ ...v, collapsed: { ...v.collapsed, [target]: false }, positions: { ...v.positions, [node.id]: null } }));
        }
      }
    } catch (e) { setError(e.message); }
    finally { dragSession.current = null; saving.current = false; setMoving(false); resetDragView(); refocus(); }
  };
  // Move the visible subtree as a preview; only its root placement is reparented on commit.
  const dragged = drag && localNodes.find(n => n.id === drag.id);
  const targetNode = drag?.target && drag.graph.nodes.find(n => n.id === drag.target);
  const branchPreview = targetNode && { x: targetNode.position.x + targetNode.width + 54, y: targetNode.position.y };
  if (branchPreview) {
    const branchTop = Math.min(...drag.graph.nodes.filter(n => drag.branch.has(n.id)).map(n => n.position.y)) - drag.origin.y;
    const occupied = drag.graph.nodes.filter(n => !drag.branch.has(n.id) && n.position.x + n.width > branchPreview.x);
    branchPreview.y = Math.max(branchPreview.y, ...occupied.map(n => n.position.y + n.height + 12 - branchTop));
  }
  const nodes = localNodes.map(n => {
    const inBranch = drag && !drag.manual && drag.branch.has(n.id);
    const original = inBranch && drag.graph.nodes.find(p => p.id === n.id);
    const anchor = branchPreview || dragged?.position;
    const position = inBranch && anchor ? { x: original.position.x + anchor.x - drag.origin.x, y: original.position.y + anchor.y - drag.origin.y } : n.position;
    return { ...n, position, zIndex: inBranch ? 1000 : 0, selected: selected === n.id, data: { ...n.data, draggingBranch: inBranch, dropTarget: drag?.target === n.id, editing: editing?.id === n.id ? { ...editing, change: title => setEditing(v => ({ ...v, title })), save: saveEdit, cancel: cancelEdit } : null } };
  });
  const add = mode => { setMenu(null); create({ ...insertionPoint(state, sourceId, selected, mode), defaultType: 'group' }); };
  const keyDown = e => {
    if (e.target.closest('input,textarea,select,button,[contenteditable=true]') || e.nativeEvent.isComposing || editing || menu || dragSession.current || moving) return;
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const p = state.placements[selected];
    if (e.key.startsWith('Arrow')) {
      e.preventDefault(); e.stopPropagation();
      if (p && (view.collapsed?.[p.id] ?? p.collapsed) && e.key === 'ArrowRight') toggle(p);
      else select(navigateTopic(state, graph.nodes.map(n => n.id), selected, e.key));
    } else if (p && ['F2', 'Enter', 'Tab', 'Delete', 'Backspace', ' '].includes(e.key) && !e.shiftKey) {
      e.preventDefault(); e.stopPropagation();
      if (e.key === 'F2') beginEdit(selected);
      if (e.key === 'Enter') add('sibling');
      if (e.key === 'Tab') add('child');
      if (e.key === 'Delete' || e.key === 'Backspace') remove(p);
      if (e.key === ' ') toggle(p);
    } else if (e.key === 'Escape') { select(null); setMenu(null); }
  };
  const edges = [...(drag?.graph ?? graph).edges].filter(e => !drag?.target || e.id !== `org-${drag.id}`);
  if (drag?.target) edges.push({ id: 'reparent-preview', source: drag.target, target: drag.id, className: 'cs-reparent-preview', type: 'default', style: { stroke: 'var(--cs-accent)', strokeWidth: 2, strokeDasharray: '6 4' }, zIndex: 1001 });
  if (showRelations) {
    const visible = new Set(nodes.map(n => n.id));
    const index = {}; for (const p of Object.values(state.placements)) if (p.sourceId === sourceId && visible.has(p.id) && p.objectId) index[p.objectId] ??= p.id;
    for (const r of Object.values(state.relations)) if (index[r.from] && index[r.to]) edges.push({ id: `rel-${r.id}`, source: index[r.from], target: index[r.to], label: relationLabels[r.kind] ?? r.kind, type: 'smoothstep', animated: false, style: { stroke: 'var(--cs-warning)', strokeDasharray: '5 4' }, labelStyle: { fill: 'var(--cs-muted)', fontSize: 11 }, labelBgStyle: { fill: 'var(--cs-bg)' } });
  }
  return <div ref={surface} className="cs-map-surface" tabIndex={0} aria-label="认知导图画布" onKeyDownCapture={keyDown}>
    <ReactFlow nodes={nodes} edges={edges} nodeTypes={nodeTypes} minZoom={.15} maxZoom={1.7} fitView fitViewOptions={{ maxZoom: 1, padding: 32 }} deleteKeyCode={null} disableKeyboardA11y zoomOnDoubleClick={false} nodesDraggable={!editing && !moving} selectNodesOnDrag={false} onNodeClick={(e, n) => { if (e.target.closest('input,button') || editing || moving) return; select(n.id); setMenu(null); refocus(); }} onNodeDoubleClick={(e, n) => { if (!e.target.closest('input,button')) beginEdit(n.id); }} onNodeContextMenu={(e, n) => { e.preventDefault(); if (editing || moving || dragSession.current) return; select(n.id); setMenu({ x: Math.min(e.clientX, innerWidth - 218), y: Math.min(e.clientY, innerHeight - 294) }); }} onPaneClick={() => { setMenu(null); if (!editing) select(null); refocus(); }} onNodesChange={changes => { if (!dragSession.current?.cancelled) onNodesChange(changes); }} onNodeDragStart={startDrag} onNodeDrag={updateDrag} onNodeDragStop={stopDrag} onConnect={({ source, target }) => { const from = state.placements[source]?.objectId, to = state.placements[target]?.objectId; if (from && to) link(from, to); }}>
    <Controls showInteractive={false}/><MiniMap style={{ width: 120, height: 75 }} nodeColor="var(--cs-subtle)" maskColor="var(--cs-fill)"/><div className="cs-canvas-key">组织层级 <span/> {showRelations && <>业务关系 <i/></>}</div>
    </ReactFlow>
    {selected && !editing && !drag && !moving && <div className="cs-topic-tools"><IconButton icon={Pencil} title="编辑节点名称" onClick={() => beginEdit(selected)}/><IconButton icon={CornerDownRight} title="添加子节点" onClick={() => add('child')}/><IconButton icon={PlusSquare} title="添加同级节点" onClick={() => add('sibling')}/><IconButton icon={Info} title="查看节点详情" onClick={inspect}/></div>}
    {editing && <div className="cs-topic-tools"><IconButton icon={Check} title="保存节点名称" disabled={editing.busy} onClick={saveEdit}/><IconButton icon={X} title="取消编辑节点" disabled={editing.busy} onClick={cancelEdit}/></div>}
    {error && <div className="cs-map-edit-error" role="alert">{error}</div>}
    {menu && <div ref={menuRef} role="menu" aria-label="节点操作" className="cs-topic-menu" style={{ left: menu.x, top: menu.y }} onKeyDown={e => {
      if (e.key === 'Escape') { e.preventDefault(); setMenu(null); refocus(); }
      if (['ArrowDown', 'ArrowUp'].includes(e.key)) { e.preventDefault(); const buttons = [...menuRef.current.querySelectorAll('button')], index = buttons.indexOf(document.activeElement); buttons[(index + (e.key === 'ArrowDown' ? 1 : buttons.length - 1)) % buttons.length]?.focus(); }
      if (e.key === 'Tab') { setMenu(null); }
    }}>
      {[[Pencil, '编辑名称', () => beginEdit(selected)], [CornerDownRight, '添加子节点', () => add('child')], [PlusSquare, '添加同级节点', () => add('sibling')], [ChevronRight, (view.collapsed?.[selected] ?? state.placements[selected]?.collapsed) ? '展开分支' : '折叠分支', () => toggle(state.placements[selected])], [Info, '查看详情', inspect], [Trash2, '移除入口', () => remove(state.placements[selected])]].map(([Icon, title, action]) => <button key={title} role="menuitem" onClick={() => { setMenu(null); action(); }}><Icon size={15}/>{title}</button>)}
    </div>}
  </div>;
}

function RulesView({ state, commit, api, secretary }) {
  const [settings, setSettings] = useState(state.settings), [revision, setRevision] = useState(state.revision), [error, setError] = useState('');
  const [profile, setProfile] = useState({ name: state.profile?.name ?? secretary.name, description: state.profile?.description ?? secretary.description }), [saved, setSaved] = useState(false), [busy, setBusy] = useState(false), [preview, setPreview] = useState(null), [previewSource, setPreviewSource] = useState('');
  const set = patch => { setSaved(false); setSettings(s => ({ ...s, ...patch })); };
  return <div className="cs-page cs-settings"><h2>秘书设置</h2><section><h3>基本资料</h3><label>秘书名称<input maxLength={100} value={profile.name} onChange={e => { setSaved(false); setProfile(p => ({ ...p, name: e.target.value })); }}/></label><label>工作范围<textarea rows={2} maxLength={1000} value={profile.description} onChange={e => { setSaved(false); setProfile(p => ({ ...p, description: e.target.value })); }}/></label></section><section><h3>Agent 配置</h3><ModelPicker settings={settings} onChange={set}/></section>
    <section><h3>处理范围</h3><label>每批用户消息上限<input type="number" min="1" max="100" value={settings.batchSize} onChange={e => set({ batchSize: Number(e.target.value) })}/></label><label className="cs-check"><input type="checkbox" checked={settings.automatic} onChange={e => set({ automatic: e.target.checked })}/>自动处理已开启追踪的会话</label><p className="cs-muted">处理工作台中的人工启动即表示允许向所选模型发送精选会话内容。</p></section>
    <section><h3>外发内容预览</h3><div className="cs-fields-row"><label>关联来源<select aria-label="关联来源" value={previewSource} onChange={e => setPreviewSource(e.target.value)}><option value="">选择来源</option>{Object.values(state.sources).filter(s => s.kind !== 'archive').map(s => <option key={s.id} value={s.id}>{s.title}</option>)}</select></label></div><Button icon={FileText} disabled={!previewSource} onClick={() => api(`preview?sourceId=${encodeURIComponent(previewSource)}`).then(setPreview).catch(e => setError(e.message))}>本地预览下一批</Button>{preview && <BatchPreview preview={preview} close={() => setPreview(null)}/>}</section><section><h3>补充建模约定</h3><textarea rows={9} value={settings.rules} onChange={e => set({ rules: e.target.value })}/></section>
    {error && <div className="cs-error">{error}<Button onClick={() => { setRevision(state.revision); setError('请复核当前草稿后再次保存'); }}>按当前版本复核</Button></div>}<div className="cs-actions"><Button icon={Save} className="primary" disabled={busy || !profile.name.trim()} onClick={async () => { setBusy(true); try { const result = await commit([{ type: 'settings.update', patch: settings }, { type: 'profile.update', patch: profile }], '更新秘书资料与 Agent 设置', revision); setRevision(result.revision); setError(''); setSaved(true); } catch (e) { setError(e.message); } finally { setBusy(false); } }}>保存设置</Button>{saved && <span role="status" className="cs-muted">已保存</span>}</div>
  </div>;
}

function ChangeModal({ modal, state, sourceId, commit, close, expand }) {
  const [kind, setKind] = useState(modal.defaultType ?? 'task'), [title, setTitle] = useState(''), [target, setTarget] = useState(modal.to ?? ''), [parent, setParent] = useState(modal.parentId ?? ''), [meaning, setMeaning] = useState('supports'), [basis, setBasis] = useState(''), [error, setError] = useState('');
  const [base] = useState(state), [busy, setBusy] = useState(false);
  const [customType, setCustomType] = useState(''), [organization, setOrganization] = useState(sourceId), [summary, setSummary] = useState('');
  async function submit() {
    if (busy) return;
    setBusy(true);
    try {
      let operations;
      if (modal.kind === 'create') {
        const objectId = uuid(), placementId = uuid();
        operations = [...(kind === 'group' ? [] : [{ type: 'object.create', object: { id: objectId, type: kind === 'custom' ? customType : kind, title, fields: summary ? { summary } : {}, certainty: 'inference' } }]), { type: 'placement.put', placement: { id: placementId, sourceId: organization, parentId: parent || null, objectId: kind === 'group' ? null : objectId, label: kind === 'group' ? title : '', order: (parent || null) === (modal.parentId || null) ? modal.order ?? Date.now() : Date.now() } }];
      } else if (modal.kind === 'reference') {
        if (!basis.trim()) throw new Error('请说明添加引用的依据');
        operations = [{ type: 'placement.put', placement: { id: uuid(), sourceId: organization, parentId: parent || null, objectId: modal.objectId, basis, order: Date.now() } }];
      } else if (modal.kind === 'relation') operations = [{ type: 'relation.put', relation: { id: uuid(), from: modal.from, to: target, kind: meaning, basis, evidence: [] } }];
      else if (modal.kind === 'remove') operations = [{ type: 'placement.remove', id: modal.placement.id }];
      else if (modal.kind === 'removeRelation') operations = [{ type: 'relation.remove', id: modal.relation.id }];
      await commit(operations, modal.kind === 'reference' ? `添加对象引用：${basis}` : '用户修改认知组织', base.revision);
      if (parent && ['create', 'reference'].includes(modal.kind)) expand(organization, parent);
      close();
    } catch (e) { setError(e.message); } finally { setBusy(false); }
  }
  const names = { create: '添加认知节点', reference: '添加已有对象引用', relation: '建立业务关系', remove: '移除组织入口', removeRelation: '移除业务关系' };
  return <Modal title={names[modal.kind]} close={close}><div className="cs-modal-body">
    {modal.kind === 'create' && <><label>类型<select aria-label="类型" value={kind} onChange={e => setKind(e.target.value)}><option value="group">组织分组</option>{Object.entries(objectTypes).map(([k,v]) => <option key={k} value={k} title={v.meaning}>{v.label}</option>)}<option value="custom">自定义类型</option></select></label>{kind === 'custom' && <label>类型标识<input value={customType} onChange={e => setCustomType(e.target.value)}/></label>}<label>名称<input autoFocus value={title} onChange={e => setTitle(e.target.value)}/></label>{kind !== 'group' && <label>概要<textarea rows={3} value={summary} onChange={e => setSummary(e.target.value)}/></label>}</>}
    {modal.kind === 'reference' && <label>目标认知空间<select value={organization} onChange={e => { setOrganization(e.target.value); setParent(''); }}>{sessionSources(state).map(s => <option key={s.id} value={s.id}>{s.title}</option>)}</select></label>}
    {['create','reference'].includes(modal.kind) && <label>上级位置<select aria-label="上级位置" value={parent} onChange={e => setParent(e.target.value)}><option value="">根层级</option>{Object.values(state.placements).filter(p => p.sourceId === organization).map(p => <option key={p.id} value={p.id}>{p.label || state.objects[p.objectId]?.title}</option>)}</select></label>}
    {modal.kind === 'relation' && <><label>目标对象<select value={target} onChange={e => setTarget(e.target.value)}><option value="">选择对象</option>{Object.values(state.objects).filter(o => o.id !== modal.from).map(o => <option key={o.id} value={o.id}>{o.title}</option>)}</select></label><label>关系含义<input value={meaning} onChange={e => setMeaning(e.target.value)}/></label></>}
    {['reference','relation'].includes(modal.kind) && <label>关联依据<textarea rows={3} value={basis} onChange={e => setBasis(e.target.value)}/></label>}
    {modal.kind === 'remove' && <p>仅移除这一组织入口。底层对象、其他引用与产物文件保持不变。</p>}
    {modal.kind === 'removeRelation' && <p>移除“{modal.relation.kind}”关系。对象和历史记录保持不变。</p>}
    {error && <p className="cs-error">{error}</p>}<div className="cs-actions"><Button disabled={busy} onClick={close}>取消</Button><Button icon={Check} disabled={busy} className="primary" onClick={submit}>确认</Button></div></div></Modal>;
}

function SecretarySpace({ secretary, back }) {
  const api = useCallback((path, body) => request(path, body, secretary.id), [secretary.id]);
  const [detailsOpen, setDetailsOpen] = useState(false), [manual, setManual] = useState(false);
  const [state, setState] = useState(null), [tab, setTab] = useState(secretary.objects ? 'map' : 'activity'), [sourceId, setSourceId] = useState(''), [selected, setSelected] = useState(null), [directObject, setDirectObject] = useState(null), [error, setError] = useState(''), [modal, setModal] = useState(null), [history, setHistory] = useState([]), [showRelations, setShowRelations] = useState(false), [evidence, setEvidence] = useState(null), [focusId, setFocusId] = useState('');
  const [activity, setActivity] = useState({ coverage: {}, running: [], activity: null });
  const viewKey = `cognitive-secretary:map-view:${secretary.id}`;
  const [views, setViews] = useState(() => { try { return JSON.parse(localStorage.getItem(viewKey)) ?? {}; } catch { return {}; } });
  const updateView = useCallback((id, update) => setViews(current => ({ ...current, [id]: update(current[id] ?? emptyView) })), []);
  useEffect(() => { try { localStorage.setItem(viewKey, JSON.stringify(views)); } catch {} }, [viewKey, views]);
  const issued = useRef(0), received = useRef(0), knownRevision = useRef(null);
  const refresh = useCallback(async () => {
    const ticket = ++issued.current, next = await api(knownRevision.current==null?'state':`state?knownRevision=${knownRevision.current}`);
    if (ticket < received.current) return;
    received.current = ticket;
    if(next.state){
      knownRevision.current=next.state.revision;
      setState(s => !s || s.revision < next.state.revision ? next.state : s);
      setSourceId(current => { const sources = sessionSources(next.state); return sources.some(s => s.id === current) ? current : next.state.primarySourceId || sources.find(s => s.kind === 'dsh')?.id || sources[0]?.id || ''; });
    }
    setActivity({ coverage: next.coverage ?? {}, running: next.running ?? [], activity: next.activity ?? null, modelIssue: next.modelIssue ?? null });
  }, [api]);
  useEffect(() => {
    // NotebookWorkspace tracks its own job and versions. Fetch the linked
    // source on entry and reserve the object runner polling loop for its tabs.
    let active=true,timer;
    const poll=async()=>{try{await refresh();}catch(e){if(active)setError(e.message);}
      finally{if(active)timer=setTimeout(poll,document.hidden?12000:2200);}};
    void poll();return ()=>{active=false;clearTimeout(timer);};
  }, [refresh]);
  useEffect(() => { if (tab === 'history') api('history').then(setHistory).catch(e => setError(e.message)); }, [tab, state?.revision]);
  async function act(path, body) { try { const r = await api(path, body); await refresh(); setError(''); return r; } catch (e) { setError(e.message); throw e; } }
  async function commit(operations, summary, revision = state.revision) { return act('commit', { requestId: uuid(), expectedRevision: revision, operations, summary }); }
  const quietCommit = (...args) => commit(...args).catch(() => {});
  const quietAct = (...args) => act(...args).catch(() => {});
  const openEvidence = async ref => { try { setEvidence(await api(`evidence?sourceId=${encodeURIComponent(ref.sourceId)}&seq=${ref.seq}`)); } catch (e) { setError(e.message); } };
  const choose = id => { setDetailsOpen(false); setSourceId(id); setSelected(null); setDirectObject(null); setFocusId(''); setTab('map'); };
  // A brand-new secretary has nothing to draw yet: land on 关联会话 so the first
  // actionable step is visible instead of an empty canvas.
  const landed = useRef(false);
  useEffect(() => {
    if (!state || landed.current) return;
    landed.current = true;
    if (!sessionSources(state).length && !secretary.initialTab) setTab('sources');
  }, [state, secretary.initialTab]);
  if (!state) return <main className="cs-app"><div className="cs-loading">{error || '正在读取认知工作区…'}{error && <div className="cs-actions"><Button onClick={back}>返回秘书列表</Button><Button onClick={() => { setError(''); refresh().catch(e=>setError(e.message)); }}>重试</Button></div>}</div></main>;
  const pending = Object.values(state.proposals).filter(p => p.status === 'pending');
  const source = state.sources[sourceId];
  const placement = state.placements[selected];
  const currentObject = state.objects[directObject];
  const nav = [['map', Network, '认知导图'], ['objects', Boxes, '对象目录'], ['activity', Activity, '处理工作台'], ['sources', MessagesSquare, '关联会话'], ['review', GitPullRequest, '待审阅'], ['history', History, '版本记录'], ['settings', Settings2, '秘书设置'], ['notes', FileText, '文稿库']];
  return <main className="cs-app cs-workspace"><header className="cs-top"><div className="cs-breadcrumb"><IconButton icon={ArrowLeft} title="返回秘书列表" onClick={back}/><button className="cs-crumb" onClick={back}>秘书</button><ChevronRight size={14}/><Bot size={18}/><h1 title={state.profile?.name ?? secretary.name}>{state.profile?.name ?? secretary.name}</h1></div><div className="cs-top-meta"><span className="cs-badge">v{state.revision}</span><IconButton icon={RefreshCw} title="刷新" onClick={() => refresh().catch(e => setError(e.message))}/><IconButton icon={Download} title="导出认知工作区" onClick={async () => { try { const data = await api('export'); const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' })); const a = document.createElement('a'); a.href = url; a.download = `secretary-${secretary.id}-v${state.revision}.json`; a.click(); URL.revokeObjectURL(url); } catch(e) { setError(e.message); } }}/></div></header>
    <nav className="cs-tabs" aria-label="秘书空间">{nav.map(([key, Icon, label]) => <button key={key} aria-current={tab === key ? 'page' : undefined} className={tab === key ? 'selected' : ''} onClick={() => { setTab(key); setDetailsOpen(false); setSelected(null); setDirectObject(null); }}><Icon size={16}/><span>{label}</span>{key === 'review' && pending.length > 0 && <b>{pending.length}</b>}</button>)}</nav>
    <div className="cs-shell">
      <div className="cs-main">{error && <div className="cs-global-error"><span>{error}</span><IconButton icon={X} title="关闭提示" onClick={() => setError('')}/></div>}
        {tab === 'map' && <><div className="cs-toolbar"><div className="cs-map-source"><SourceSelector state={state} label="导图会话" value={sourceId} onChange={choose}/>{source && <span className={`cs-badge ${source.status}`}>{sourceStatus(source)}</span>}</div><div className="cs-actions"><span className="cs-muted">{Object.keys(state.objects).length} 对象</span><IconButton icon={Info} title="打开详情" disabled={!selected && !directObject} active={detailsOpen} onClick={() => setDetailsOpen(v => !v)}/><IconButton icon={Link2} title="显示业务关系" active={showRelations} onClick={() => setShowRelations(v => !v)}/><IconButton icon={Move} title="自由布局" active={manual} onClick={() => setManual(v => !v)}/><IconButton icon={LayoutGrid} title="重新自动布局" disabled={!source} onClick={() => { setManual(false); updateView(sourceId, v => ({ ...v, resetPositions: true, positions: {} })); }}/><Button icon={Plus} disabled={!source} onClick={() => setModal({ kind: 'create', parentId: selected })}>添加节点</Button>{source && source.kind !== 'archive' && <Button icon={Play} onClick={() => setTab('activity')}>会话处理</Button>}</div></div>
          {source && <div className="cs-focus-bar"><label>阅读范围<select aria-label="导图阅读范围" value={focusId} onChange={e => { setFocusId(e.target.value); setSelected(null); setDirectObject(null); }}><option value="">整个会话</option>{Object.values(state.placements).filter(p => p.sourceId === sourceId && state.objects[p.objectId]?.type === 'task').map(p => <option key={p.id} value={p.id}>{state.objects[p.objectId].title}</option>)}</select></label></div>}
          {!source ? <div className="cs-empty"><Network size={42}/><h2>尚未关联会话</h2><Button icon={Plus} onClick={() => setTab('sources')}>关联主会话</Button></div> : !Object.values(state.placements).some(p => p.sourceId === sourceId) ? <div className="cs-empty"><Network size={42}/><h2>这份认知空间尚无节点</h2><div className="cs-actions"><Button onClick={() => setModal({ kind: 'create' })}>添加节点</Button><Button onClick={() => setTab('sources')}>查看来源进度</Button></div></div> : <div className="cs-map"><ReactFlowProvider><MapView state={state} sourceId={sourceId} focusId={focusId} selected={selected} select={id => { setDirectObject(null); setSelected(id); }} commit={commit} showRelations={showRelations} manual={manual} view={views[sourceId] ?? emptyView} updateView={updateView} inspect={() => setDetailsOpen(true)} create={position => setModal({ kind: 'create', ...position })} remove={placement => setModal({ kind: 'remove', placement })} link={(from,to) => setModal({ kind: 'relation', from, to })}/></ReactFlowProvider></div>}
        </>}
        {tab === 'objects' && <ObjectDirectory state={state} selected={directObject} select={id => { setDirectObject(id); setDetailsOpen(true); }}/>}
        {tab === 'sources' && <SourcesView state={state} {...activity} refresh={refresh} act={quietAct} commit={quietCommit} choose={choose} api={api} go={setTab}/>}
        {tab === 'activity' && <ProcessingWorkbench state={state} activity={activity.activity} latestRun={activity.coverage[activity.activity?.sourceId]?.batchRun} api={api} act={api} refresh={refresh} startError={secretary.startError} modelIssue={activity.modelIssue} go={setTab}/>}
        {tab === 'settings' && <RulesView state={state} commit={commit} api={api} secretary={secretary}/>}
        <NotesView state={state} sourceId={sourceId} setSourceId={setSourceId} api={api} refresh={refresh} secretaryId={secretary.id} visible={tab === 'notes'} openMap={id => { const p = Object.values(state.placements).find(p => p.sourceId === sourceId && p.objectId === id); setFocusId(''); setSelected(p?.id || null); setDirectObject(p ? null : id); setDetailsOpen(true); setTab('map'); }}/>
        {tab === 'history' && <HistoryView history={history} state={state} api={api}/>}
        {tab === 'review' && <div className="cs-page"><h2>待审阅 <span className="cs-count">{pending.length}</span></h2>{!pending.length && <div className="cs-empty"><ShieldCheck size={36}/><h3>没有待处理改动</h3></div>}{pending.map(p => <Proposal key={p.id} proposal={p} state={state} api={api} act={quietAct}/>)}</div>}
      </div>
      {detailsOpen && (placement || currentObject) && ['map', 'objects'].includes(tab) && <Inspector api={api}
        key={currentObject?.id ?? placement.id} secretaryId={secretary.id} state={state} placement={currentObject ? null : placement} object={currentObject} sourceId={sourceId} commit={commit} close={() => setDetailsOpen(false)} evidence={openEvidence} setModal={setModal} openObject={id => { setSelected(null); setDirectObject(id); setDetailsOpen(true); }}/>
      }
    </div>
    {modal && <ChangeModal key={modal.kind} modal={modal} state={state} sourceId={sourceId} commit={commit} expand={(id, parent) => updateView(id, v => ({ ...v, collapsed: { ...v.collapsed, [parent]: false } }))} close={() => setModal(null)}/>}
    {evidence && <Modal title={`来源证据 · #${evidence.seq}`} close={() => setEvidence(null)}><div className="cs-modal-body"><p className="cs-muted">{evidence.role} · {time(evidence.time)}</p><pre className="cs-evidence-text">{evidence.text}</pre>{evidence.truncated && <p className="cs-error">内容已截断，需返回原始来源查看完整记录。</p>}</div></Modal>}
  </main>;
}


export const inject = ['slots', 'locale', 'layout'];
export function apply(ctx) {
  const style = document.createElement('style');
  style.textContent = __CS_CSS__;
  document.head.append(style);
  ctx.effect(() => () => style.remove());
  function Entry() {
    return <SecretaryHub renderSpace={(secretary, back) => <SecretarySpace key={secretary.id} secretary={secretary} back={back}/>}/>;
  }
  ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: 'cognitive-secretary' }, Entry));
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({ name: 'sidebar.panellist', id: 'cognitive-secretary', order: 10, label: () => '秘书' }, ({ size }) => <Bot size={size ?? 20}/>));
}
