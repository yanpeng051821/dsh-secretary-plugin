import { fail } from './store.mjs';
import { objectTypes, needsVerification } from './model.mjs';
import { taskMemberships } from './task-scope.mjs';

export function scopeFor(state, sourceId) {
  const placements = Object.values(state.placements).filter(p => p.sourceId === sourceId);
  const ids = new Set(placements.map(p => p.objectId).filter(Boolean));
  for (const o of Object.values(state.objects)) if (o.evidence.some(e => e.sourceId === sourceId)) ids.add(o.id);
  const relations = Object.values(state.relations).filter(r => ids.has(r.from) || ids.has(r.to));
  for (const r of relations) { ids.add(r.from); ids.add(r.to); }
  return { placements, relations, objects: [...ids].map(id => state.objects[id]).filter(Boolean) };
}
const summary = o => ({ id: o.id, type: o.type, title: o.title, status: o.status, certainty: o.certainty, protected: o.protected, archived: o.archived,
  ...(needsVerification(o) ? { unresolved: true } : {}) });
const relationSummary = r => ({ id: r.id, from: r.from, to: r.to, kind: r.kind, basis: r.basis.slice(0, 500), truncated: r.basis.length > 500 });
const placementSummary = p => ({ id: p.id, sourceId: p.sourceId, parentId: p.parentId, objectId: p.objectId, label: p.label, order: p.order });
const orderedObjects = objects => [...objects].sort((a, b) => Number(['task', 'constraint'].includes(b.type)) - Number(['task', 'constraint'].includes(a.type)));
const page = (items, offset, limit) => ({ items: items.slice(offset, offset + limit), total: items.length, nextOffset: offset + limit < items.length ? offset + limit : null });
export function readContext(state, sourceId, { kind = 'objects', objectId, field, taskId, query, type, unresolved = false, offset = 0, limit = 30 } = {}, history, { fieldChars = 12000 } = {}) {
  if (!Number.isInteger(offset) || offset < 0 || !Number.isInteger(limit) || limit < 1 || limit > 50) fail('invalid', 'page requires offset>=0 and limit 1..50');
  const scope = scopeFor(state, sourceId);
  if (['object', 'field', 'evidence_refs', 'history'].includes(kind)) {
    const object = scope.objects.find(o => o.id === objectId);
    if (!object) fail('forbidden', 'object is outside selected source context');
    if (kind === 'history') {
      if (!history) fail('missing', 'history unavailable');
      const result = history(objectId, offset);
      const items = result.items.slice(0, limit).map(r => ({ revision: r.revision, target: r.target, kind: r.kind, reason: r.reason.slice(0, 500), effectiveAt: r.effectiveAt,
        evidence: r.evidence.filter(e => e.sourceId === sourceId).slice(0, 4).map(e => ({ sourceId: e.sourceId, seq: e.seq })) }));
      return { items, total: result.total, nextOffset: offset + items.length < result.total ? offset + items.length : null };
    }
    if (kind === 'evidence_refs') return page(object.evidence, offset, limit);
    if (kind === 'field') {
      if (!Object.hasOwn(object.fields, field)) fail('missing', 'field not found');
      const value = JSON.stringify(object.fields[field]);
      return { objectId, field, encoding: 'JSON', offset, text: value.slice(offset, offset + fieldChars), totalChars: value.length, nextOffset: offset + fieldChars < value.length ? offset + fieldChars : null };
    }
    return { revision: state.revision, object: { ...summary(object), evidence: page(object.evidence, 0, 10), occurredAt: object.occurredAt, learnedAt: object.learnedAt }, fields: page(Object.entries(object.fields).map(([key, value]) => { const json = JSON.stringify(value); return json.length > 2000 ? { key, preview: json.slice(0, 2000), truncated: true, readWith: 'kind:field' } : { key, value }; }), offset, limit), relationIds: page(scope.relations.filter(r => r.from === objectId || r.to === objectId).map(r => r.id), 0, 30) };
  }
  if (kind === 'types') return objectTypes;
  if (kind === 'objects') {
    const memberships = taskMemberships(state);
    const matches = scope.objects.filter(o => (!taskId || memberships.get(o.id)?.has(taskId)) && (!type || o.type === type) && (!unresolved || (!o.archived && needsVerification(o))) && (!query || `${o.title} ${o.id} ${JSON.stringify(o.fields)}`.toLowerCase().includes(String(query).toLowerCase())));
    return page(orderedObjects(matches).map(summary), offset, limit);
  }
  if (kind === 'organization') return page(scope.placements, offset, limit);
  if (kind === 'relations') return page(scope.relations.filter(r => !objectId || r.from === objectId || r.to === objectId), offset, limit);
  fail('invalid', 'unknown cognitive read kind');
}
export function contextFor(state, sourceId, batch) {
  const scope = scopeFor(state, sourceId);
  const important = scope.objects.filter(o => ['task', 'constraint'].includes(o.type));
  const importantIds = new Set(important.map(o => o.id));
  const links = scope.relations.filter(r => importantIds.has(r.from) && importantIds.has(r.to));
  const receipts = (batch?.evidenceIndex ?? []).filter(e => e.match === 'matched' && e.callSeq < batch.from);
  const targets = new Map(receipts.map(e => [e.callSeq, []]));
  for (const object of scope.objects) {
    if (object.archived) continue;
    for (const seq of new Set(object.evidence.filter(e => e.sourceId === sourceId && targets.has(e.seq)).map(e => e.seq)))
      targets.get(seq).push({ id: object.id, type: object.type });
  }
  const receiptTargets = receipts.filter(e => targets.get(e.callSeq).length).map(e => ({
    receiptSeq: e.seq, callSeq: e.callSeq, ...page(targets.get(e.callSeq), 0, 6),
  }));
  return { revision: state.revision, source: state.sources[sourceId], objects: page(orderedObjects(scope.objects).map(summary), 0, 40), organization: page(scope.placements.map(placementSummary), 0, 30), relations: page(scope.relations.map(relationSummary), 0, 30), priorityLinks: page(links.map(relationSummary), 0, 20),
    unresolved: page(orderedObjects(scope.objects.filter(o => !o.archived && needsVerification(o))).map(summary), 0, 6),
    ...(receiptTargets.length ? { receiptTargets: page(receiptTargets, 0, 12) } : {}),
    reading: 'This is an index, not complete cognition. Page with cognitive_read; inspect relevant task fields, constraints, runs and artifacts before changes. priorityLinks highlights task/constraint links independently of relation pagination. receiptTargets lists candidate objects already referencing a matched prior call, not confirmed business ownership.' };
}
