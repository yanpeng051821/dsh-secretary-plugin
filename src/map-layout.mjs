import { documentTitle } from './reading.mjs';
import { hierarchy, tree } from 'd3-hierarchy';

export function mapLayout(state, sourceId, toggle, focusId, manual = false, view = {}) {
  const entries = Object.values(state.placements).filter(p => p.sourceId === sourceId).sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
  const children = new Map(), counts = {};
  for (const p of entries) { const key = p.parentId ?? ''; if (!children.has(key)) children.set(key, []); children.get(key).push(p); }
  for (const p of Object.values(state.placements)) if (p.objectId) counts[p.objectId] = (counts[p.objectId] ?? 0) + 1;
  const roots = focusId ? entries.filter(p => p.id === focusId) : children.get('') ?? [];
  const collapsed = p => view.collapsed?.[p.id] ?? p.collapsed;
  const position = p => Object.hasOwn(view.positions ?? {}, p.id) ? view.positions[p.id] : view.resetPositions ? null : p.position;
  const root = hierarchy({ id: '__layout_root__' }, p => p.id === '__layout_root__' ? roots : collapsed(p) ? null : children.get(p.id));
  tree().nodeSize([64, 1]).separation((a, b) => a.parent === b.parent ? 1 : 1.18)(root);
  const widths = {}, items = root.descendants().slice(1).map(n => {
    const p = n.data, o = state.objects[p.objectId], title = o?.type === 'artifact' ? documentTitle({ title: p.label || o.title }) : p.label || o?.title || '未命名';
    const textWidth = [...title].reduce((sum, c) => sum + (c.charCodeAt(0) > 255 ? 13 : 7), 0);
    const width = Math.max(130, Math.min(244, textWidth + 48));
    widths[n.depth] = Math.max(widths[n.depth] ?? 0, width);
    return { n, p, o, title, width };
  });
  const columns = { 1: 0 };
  for (let depth = 2; depth <= root.height; depth++) columns[depth] = columns[depth - 1] + widths[depth - 1] + 54;
  const nodes = items.map(({ n, p, o, title, width }) => ({ id: p.id, type: 'cognition', width, height: 52, position: (manual && position(p)) || { x: columns[n.depth], y: n.x }, data: { title, kind: o?.type, status: o?.status ?? '', group: !o, protected: o?.protected, shared: counts[p.objectId], children: children.get(p.id)?.length ?? 0, collapsed: collapsed(p), toggle: () => toggle(p) } }));
  const edges = root.links().filter(l => l.source.depth > 0).map(l => ({ id: `org-${l.target.data.id}`, source: l.source.data.id, target: l.target.data.id, type: 'default', style: { stroke: 'var(--cs-subtle)', strokeWidth: 1.2, opacity: .65 } }));
  return { nodes, edges };
}
