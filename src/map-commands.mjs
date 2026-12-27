const ordered = entries => entries.sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));

export function renameTopic(state, id, text) {
  const p = state.placements[id], title = text.trim();
  if (!p || !title || title.length > 400) throw new Error('节点名称需要为 1 到 400 字');
  const local = !p.objectId || !!p.label, previous = local ? p.label : state.objects[p.objectId]?.title;
  if (title === previous) return [];
  return local ? [{ type: 'placement.put', placement: { ...p, label: title } }] : [{ type: 'object.update', id: p.objectId, patch: { title } }];
}

export function insertionPoint(state, sourceId, id, mode) {
  const p = state.placements[id];
  const parentId = mode === 'child' ? p?.id ?? null : p?.parentId ?? null;
  const siblings = ordered(Object.values(state.placements).filter(v => v.sourceId === sourceId && (v.parentId ?? null) === parentId));
  const index = mode === 'sibling' ? siblings.findIndex(v => v.id === id) : -1;
  const next = siblings[index + 1];
  const order = index >= 0 ? next ? (p.order + next.order) / 2 : p.order + 1 : (siblings.at(-1)?.order ?? -1) + 1;
  return { parentId, order };
}

export function navigateTopic(state, visible, id, key) {
  const p = state.placements[id];
  if (!p) return visible[0] ?? null;
  const siblings = ordered(visible.map(key => state.placements[key]).filter(v => v && v.sourceId === p.sourceId && (v.parentId ?? null) === (p.parentId ?? null)));
  const index = siblings.findIndex(v => v.id === id);
  if (key === 'ArrowUp') return siblings[index - 1]?.id ?? id;
  if (key === 'ArrowDown') return siblings[index + 1]?.id ?? id;
  if (key === 'ArrowLeft') return visible.includes(p.parentId) ? p.parentId : id;
  if (key === 'ArrowRight') return ordered(visible.map(key => state.placements[key]).filter(v => v?.parentId === id))[0]?.id ?? id;
  return id;
}

export function branchIds(state, id) {
  const children = new Map(), found = new Set(), pending = [id];
  for (const p of Object.values(state.placements)) {
    if (!children.has(p.parentId)) children.set(p.parentId, []);
    children.get(p.parentId).push(p.id);
  }
  while (pending.length) {
    const next = pending.pop();
    if (found.has(next) || !state.placements[next]) continue;
    found.add(next); pending.push(...children.get(next) ?? []);
  }
  return found;
}

export function canReparent(state, id, parentId) {
  const p = state.placements[id], parent = state.placements[parentId];
  if (!p || !parent || p.sourceId !== parent.sourceId || p.parentId === parentId) return false;
  const visited = new Set(); let current = parent;
  while (current) {
    if (current.id === id || visited.has(current.id)) return false;
    visited.add(current.id); current = state.placements[current.parentId];
  }
  return true;
}

export function reparentTopic(state, id, parentId) {
  const p = state.placements[id], parent = state.placements[parentId];
  if (p && parent && p.parentId === parentId) return [];
  if (!canReparent(state, id, parentId)) throw new Error('无法移动到此节点：父级必须在同一会话，且不能属于当前分支');
  return [{ type: 'placement.put', placement: { ...p, parentId, order: insertionPoint(state, p.sourceId, parentId, 'child').order } }];
}
