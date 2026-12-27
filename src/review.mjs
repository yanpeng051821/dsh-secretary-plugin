import { isDeepStrictEqual } from 'node:util';
import { currentEvidence } from './understanding.mjs';

const without = (record, keys) => record && Object.fromEntries(Object.entries(record).filter(([key]) => !keys.includes(key)));
const content = record => without(record, ['updatedAt', 'updatedBy']);
const organization = record => without(record, ['updatedAt', 'updatedBy', 'position', 'collapsed']);

export function onlyPresentationChanged(base, current) {
  const comparable = s => ({ objects: s.objects, relations: s.relations, settings: s.settings, placements: Object.fromEntries(Object.entries(s.placements).map(([id, p]) => [id, organization(p)])), sources: Object.fromEntries(Object.entries(s.sources).map(([id, row]) => [id, without(row, ['updatedAt', 'updatedBy', 'status', 'error'])])) });
  return isDeepStrictEqual(comparable(base), comparable(current));
}

export function reviewOperations(base, current, operations) {
  const changes = [], conflicts = [], seen = new Set(), touched = new Map();
  const proposed = structuredClone(base);
  const guard = (collection, id) => {
    const key = `${collection}:${id}`;
    if (seen.has(key)) return;
    seen.add(key);
    const normalize = collection === 'placements' ? organization : content;
    if (!isDeepStrictEqual(normalize(base[collection][id]), normalize(current[collection][id]))) conflicts.push({ collection, id, title: current[collection][id]?.title ?? current[collection][id]?.label ?? id });
  };
  for (const op of operations) {
    const collection = op.type.startsWith('object.') ? 'objects' : op.type.startsWith('relation.') ? 'relations' : 'placements';
    const id = op.id ?? op.object?.id ?? op.relation?.id ?? op.placement?.id;
    if (!id) continue;
    guard(collection, id);
    const prior = proposed[collection][id];
    const patch = op.patch ?? op.object ?? op.relation ?? op.placement;
    const next = op.type === 'object.update' ? { ...prior, ...patch, fields: { ...prior?.fields, ...patch?.fields } } : { ...patch };
    if (patch?.evidence && prior && collection !== 'placements') next.evidence = currentEvidence(prior.evidence, patch.evidence, op.change);
    proposed[collection][id] = next;
    touched.set(`${collection}:${id}`, { collection, id });
    // An unchanged relation endpoint can still have acquired a new meaning.
    const references = collection === 'relations' ? [patch?.from, patch?.to] : collection === 'placements' ? [patch?.objectId] : [];
    for (const ref of references.filter(Boolean)) if (base.objects[ref]) guard('objects', ref);
    if (collection === 'placements' && patch?.parentId && base.placements[patch.parentId]) guard('placements', patch.parentId);
  }
  for (const { collection, id } of touched.values()) {
    const before = base[collection][id], now = current[collection][id], next = proposed[collection][id];
    const fields = new Set([...Object.keys(before ?? {}), ...Object.keys(next ?? {})]);
    for (const field of fields) {
      if (['id', 'createdAt', 'updatedAt', 'updatedBy', 'position', 'collapsed'].includes(field)) continue;
      if (field === 'fields') {
        for (const key of new Set([...Object.keys(before?.fields ?? {}), ...Object.keys(next?.fields ?? {})])) if (!isDeepStrictEqual(before?.fields?.[key], next?.fields?.[key])) changes.push({ collection, id, title: now?.title ?? next?.title ?? id, field: `fields.${key}`, base: before?.fields?.[key], current: now?.fields?.[key], proposed: next?.fields?.[key] });
      } else if (!isDeepStrictEqual(before?.[field], next?.[field])) changes.push({ collection, id, title: now?.title ?? next?.title ?? id, field, base: before?.[field], current: now?.[field], proposed: next?.[field] });
    }
  }
  const rebased = operations.map(op => {
    if (op.type !== 'placement.put' || !current.placements[op.placement.id]) return op;
    const old = base.placements[op.placement.id], now = current.placements[op.placement.id];
    const placement = { ...op.placement };
    for (const key of ['position', 'collapsed']) if (!Object.hasOwn(placement, key) || isDeepStrictEqual(placement[key], old?.[key])) placement[key] = now[key];
    return { ...op, placement };
  });
  return { changes, conflicts, operations: rebased };
}
