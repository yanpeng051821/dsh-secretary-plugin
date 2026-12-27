export function taskMemberships(state) {
  const result = new Map(Object.keys(state.objects).map(id => [id, new Set()]));
  for (const task of Object.values(state.objects).filter(o => o.type === 'task')) result.get(task.id).add(task.id);
  // Only explicit business ownership; a visual parent is not task membership.
  for (const r of Object.values(state.relations)) if (r.kind === 'belongs_to' && state.objects[r.to]?.type === 'task') result.get(r.from)?.add(r.to);
  return result;
}
