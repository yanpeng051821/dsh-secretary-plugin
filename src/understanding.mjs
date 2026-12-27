// Keep the read model compact; old evidence remains addressable in the journal.
export function joinedEvidence(previous = [], incoming = []) {
  const byRecord = new Map();
  for (const ref of [...previous, ...incoming]) {
    const key = `${ref.sourceId}:${ref.seq}`;
    byRecord.delete(key);
    byRecord.set(key, ref);
  }
  return [...byRecord.values()].slice(-100);
}

export const changeLabels = { created: '初次记录', progress: '补充进展', correction: '纠正认识', transition: '事情转变', edited: '人工修改', legacy: '早期版本记录' };

export function currentEvidence(old, incoming, change) {
  return joinedEvidence(change && ['correction', 'transition'].includes(change.kind) ? [] : old, incoming);
}

export function protectedNamesake(state, candidate) {
  const key = s => s.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
  const sources = new Set(candidate.evidence.map(e => e.sourceId));
  const placed = new Set(Object.values(state.placements).filter(p => sources.has(p.sourceId)).map(p => p.objectId));
  return Object.values(state.objects).find(o => o.protected && o.type === candidate.type && key(o.title) === key(candidate.title)
    && (placed.has(o.id) || o.evidence.some(e => sources.has(e.sourceId))));
}

export function needsExplanation(op, before) {
  if (!before) return false;
  if (op.type === 'relation.put') return ['from', 'to', 'kind', 'basis'].some(k => op.relation[k] !== before[k]);
  if (op.type !== 'object.update') return false;
  const patch = op.patch;
  if (patch?.certainty && patch.certainty !== before.certainty) return true;
  return ['insight', 'understanding'].includes(before.type) &&
    ((patch?.title !== undefined && patch.title !== before.title) || Object.entries(patch?.fields ?? {}).some(([k, v]) => JSON.stringify(before.fields[k]) !== JSON.stringify(v)));
}

export function journalTarget(state, op) {
  if (['object.create', 'object.update', 'object.remove'].includes(op.type)) return state.objects[op.id ?? op.object?.id];
  if (['relation.put', 'relation.remove'].includes(op.type)) return state.relations[op.id ?? op.relation?.id];
}

function brief(row) {
  if (!row) return null;
  if (row.from) return { from: row.from, to: row.to, kind: row.kind, basis: row.basis, evidence: row.evidence };
  return { title: row.title, status: row.status, certainty: row.certainty, summary: typeof row.fields.summary === 'string' ? row.fields.summary.slice(0, 2000) : null, evidence: row.evidence };
}

function differences(before, after) {
  if (!before || !after) return [];
  const preview = v => {
    if (v === undefined) return undefined;
    const text = typeof v === 'string' ? v : JSON.stringify(v);
    return text.length > 320 ? text.slice(0, 320) + '…' : v;
  };
  const rows = [];
  const append = (key, a, b) => { if (JSON.stringify(a) !== JSON.stringify(b)) rows.push({ key, before: preview(a), after: preview(b) }); };
  for (const key of ['title', 'status', 'certainty', 'occurredAt', 'learnedAt', 'from', 'to', 'kind', 'basis']) append(key, before[key], after[key]);
  for (const key of new Set([...Object.keys(before.fields ?? {}), ...Object.keys(after.fields ?? {})])) append(`fields.${key}`, before.fields?.[key], after.fields?.[key]);
  return rows;
}

export function noteChange(db, { revision, actor, approvedProposalId, summary, op, before, after, at }) {
  if (!before && !after) return;
  const row = after ?? before;
  const relation = op.type.startsWith('relation.');
  const refs = relation ? [before?.from, before?.to, after?.from, after?.to] : [row.id];
  const kind = op.change?.kind ?? (!before ? 'created' : actor === 'user' && !approvedProposalId ? 'edited' : 'progress');
  const supplied = op.object?.evidence ?? op.patch?.evidence ?? op.relation?.evidence ?? [];
  const payload = { kind, reason: op.change?.reason ?? summary, effectiveAt: op.change?.effectiveAt ?? null,
    actor, approvedProposalId, at, target: relation ? 'relation' : 'object', targetId: row.id, before: brief(before), after: brief(after), differences: differences(before, after), evidence: supplied };
  const id = db.prepare('INSERT INTO understanding_changes(revision,payload) VALUES (?,?)').run(revision, JSON.stringify(payload)).lastInsertRowid;
  const index = db.prepare('INSERT INTO understanding_targets(object_id,change_id) VALUES (?,?)');
  for (const ref of new Set(refs.filter(Boolean))) index.run(ref, id);
  const sources = db.prepare('INSERT INTO understanding_sources(source_id,change_id) VALUES (?,?)');
  for (const source of new Set([...(before?.evidence ?? []), ...(after?.evidence ?? []), ...supplied].map(e => e.sourceId))) sources.run(source, id);
}
