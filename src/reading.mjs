import { sessionSourceId } from './model.mjs';

export const draftMetadata = new Set(['path', 'paths', 'external_locator', 'snapshotPath', 'documentVersion', 'documentBackup', 'managedNote', 'evolution']);

// Names are for display only. They are never accepted as document identifiers.
const formats = new Set(['md', 'markdown', 'txt', 'json', 'csv', 'tsv']);
export const supportedDraft = extension => formats.has(extension);
export const isRemoteArtifact = o => Boolean(o.fields.hostScope || o.fields.remote === true || o.fields.locationKind === 'remote');

export function displayText(value) {
  return String(value ?? '')
    .replace(/(?<![\w/:])(?:file:\/\/)?(?:[A-Za-z]:[\\/]|~?\/)(?:[^/\\\n\x60"'<>，。、；：()（）]+[\\/])+?([^/\\\n\x60"'<>，。、；：()（）]*?\.[a-zA-Z0-9]{1,12})(?=$|[\s\x60"'<>，。、；：()（）])/gu, '$1')
    .replace(/(^|[\s\x60"'（(：])(?:file:\/\/)?(?:[A-Za-z]:[\\/]|~?\/)(?:[^\s/\\\x60，。、；：)）]+[\\/])+([^\s/\\\x60，。、；：)）]+)/gu, '$1$2');
}
export function documentTitle(row) {
  const title = String(row?.title ?? '').trim();
  return (/^(?:file:\/\/|[A-Za-z]:[\\/]|~?\/)/i.test(title) ? title.split(/[\\/]/).pop() : displayText(title)) || '未命名文稿';
}

// Match the session library (including one explicit artifact relation). Do not
// infer ownership from titles, basenames, shared keywords or the active tab.
export function sessionArtifacts(state, sourceId) {
  if (!sourceId || !Object.hasOwn(state.sources, sourceId) || state.sources[sourceId].parentSourceId) return [];
  const ids = new Set(Object.values(state.placements).filter(p => p.sourceId === sourceId && p.objectId).map(p => p.objectId));
  for (const o of Object.values(state.objects)) {
    if ((o.evidence ?? []).some(e => sessionSourceId(state, e.sourceId) === sourceId)) ids.add(o.id);
  }
  const anchored = new Set(ids);
  for (const r of Object.values(state.relations)) {
    if (anchored.has(r.from)) ids.add(r.to);
    if (anchored.has(r.to)) ids.add(r.from);
  }
  return [...ids].map(id => state.objects[id]).filter(o => o?.type === 'artifact' && !o.archived);
}
export function latestWrite(object, sourceId) {
  const events = object.fields.evolution?.events;
  const last = Array.isArray(events) && events.at(-1);
  if (!last || !['write', 'edit', 'move'].includes(last.action) || typeof last.path !== 'string') return null;
  if (![last.seq, last.origin].every(seq => Number.isSafeInteger(seq) &&
    object.evidence.some(ref => ref.sourceId === sourceId && ref.seq === seq))) return null;
  return last;
}
export function draftGroups(state, sourceId, objectId) {
  const linked = new Set([objectId]);
  const parents = new Set(Object.values(state.placements).filter(p => p.sourceId === sourceId && p.objectId === objectId).map(p => p.id));
  for (const p of Object.values(state.placements)) if (p.sourceId === sourceId && parents.has(p.parentId)) linked.add(p.objectId);
  for (const r of Object.values(state.relations)) {
    if (r.from === objectId) linked.add(r.to);
    if (r.to === objectId) linked.add(r.from);
  }
  const related = [], others = [];
  for (const o of sessionArtifacts(state, sourceId)) {
    const path = latestWrite(o, sourceId)?.path || o.fields.path;
    const extension = typeof path === 'string' ? path.split('.').at(-1).toLowerCase() : '';
    const unavailable = isRemoteArtifact(o) ? '远端文稿' : !path ? '无本地正文' : !supportedDraft(extension) ? '请在笔记中查看' : '';
    if (unavailable && !linked.has(o.id)) continue;
    const row = { id: o.id, title: documentTitle(o), extension: supportedDraft(extension) ? extension : '', self: o.id === objectId, unavailable };
    (linked.has(o.id) ? related : others).push(row);
  }
  return { related: related.sort((a, b) => Number(b.self) - Number(a.self)), others };
}

export function paragraphs(value) {
  const lines = displayText(value).split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  return lines.flatMap(line => {
    if (line.length <= 135) return [line];
    const parts = [''];
    for (const sentence of line.split(/(?<=[。！？])/u)) {
      if (parts.at(-1).length >= 80 && sentence) parts.push('');
      parts[parts.length - 1] += sentence;
    }
    return parts;
  });
}

// Preserve original numeric tokens, duplicate keys and string escapes. Skip
// indentation for large/deep documents and display their original text.
export function jsonPreview(raw) {
  if (raw.length > 180000) return raw;
  try { JSON.parse(raw); } catch { return raw; }
  const tokens = raw.match(/"(?:\\.|[^"\\])*"|[{}[\],:]|[^\s{}[\],:"]+/gu) ?? [];
  let output = '', depth = 0, previous;
  for (const token of tokens) {
    if (depth > 24 || output.length > 700000) return raw;
    const closer = token === '}' || token === ']';
    if (closer) depth--;
    if (closer ? previous !== '[' && previous !== '{' : [',', '[', '{'].includes(previous)) output += '\n' + '  '.repeat(depth);
    output += token === ':' ? ': ' : token;
    if (token === '{' || token === '[') depth++;
    previous = token;
  }
  return output;
}
