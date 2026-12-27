// Fill-stage evidence catalogue. The long-session directory is too large for a
// model to scan blindly; this gives addresses and receipt classes near each
// skeleton anchor, never bodies and never task ownership.
//   task refs (user turns) -> bounded window -> reply/record positions with hints
export const CATALOG_LIMITS = Object.freeze({ perTask: 12, perKind: 3, span: 48, total: 60 });

const kinds = { assistant: 'reply', 'tool-result': 'record' };

export function evidenceCatalog(tasks, directory, userSeqs, limits = CATALOG_LIMITS) {
  if (!Array.isArray(tasks) || !Array.isArray(directory)) return [];
  const users = new Set(userSeqs ?? []);
  const orderedUsers = [...users].sort((a, b) => a - b);
  const rows = [...directory].sort((a, b) => a.seq - b.seq);
  const seen = new Set();
  const out = [];
  let total = 0;
  for (const task of tasks) {
    if (!task?.id || !Array.isArray(task.refs)) continue;
    const anchors = [...new Set(task.refs.filter(n => users.has(n)))].sort((a, b) => a - b);
    const items = [];
    const perKind = new Map();
    for (const anchor of anchors) {
      const i = orderedUsers.findIndex(n => n === anchor);
      const nextUser = i >= 0 ? orderedUsers[i + 1] : undefined;
      const end = Math.min(nextUser ?? Infinity, anchor + limits.span);
      for (const row of rows) {
        if (row.seq <= anchor || row.seq >= end) continue;
        const kind = kinds[row.type];
        if (!kind || seen.has(row.seq)) continue;
        const key = kind + '/' + (row.hint ?? '');
        if ((perKind.get(key) ?? 0) >= limits.perKind) continue;
        perKind.set(key, (perKind.get(key) ?? 0) + 1);
        seen.add(row.seq);
        items.push({ seq: row.seq, kind, ...(row.hint ? { hint: row.hint } : {}), afterUser: anchor });
        if (items.length >= limits.perTask) break;
      }
      if (items.length >= limits.perTask) break;
    }
    if (!items.length) continue;
    total += items.length;
    if (total > limits.total) { out.push({ task: task.id, items: items.slice(0, Math.max(0, limits.total - (total - items.length))) }); break; }
    out.push({ task: task.id, items });
  }
  return out;
}
