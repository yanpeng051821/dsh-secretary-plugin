import { isDeepStrictEqual } from 'node:util';
import { fail } from './store.mjs';

// Only presentation fields are writable. An edition is still the original input
// to incremental generation, including its evidence, segment hashes and receipts.
const fields = {
  document: ['title', 'lead'],
  conclusion: ['answer'],
  item: ['title', 'body', 'day'],
  main: ['title'],
  part: ['title'],
  group: ['title'],
  topic: ['title'],
  question: ['title', 'answer'],
};
const topicField = ({ kind }) => kind === 'group' || kind === 'topic' || kind === 'question';
const hasConclusion = doc => !doc.synthesis?.groups?.length && doc.main.length === 1 &&
  doc.main[0].parts.length === 1 && typeof doc.finalReview?.answer === 'string' && !!doc.finalReview.answer.trim();
const integer = value => Number.isSafeInteger(value) && value >= 0;
const check = (ok, message = '笔记修改格式无效') => { if (!ok) fail('invalid', message); };
function allowed(obj, keys) {
  check(obj && Object.getPrototypeOf(obj) === Object.prototype && Object.keys(obj).every(k => keys.includes(k)));
}

function address(doc, change) {
  const { kind, index, part, id } = change;
  if (kind === 'document') return { kind };
  if (kind === 'conclusion') {
    check(hasConclusion(doc), '当前笔记没有可编辑的单章结论');
    return { kind };
  }
  if (kind === 'item') {
    check(integer(id) && doc.items[id]?.id === id, '找不到要修改的小节');
    return { kind, id };
  }
  if (topicField(change)) {
    const { topic, question } = change;
    const group = integer(index) && doc.synthesis?.groups?.[index];
    check(group, '找不到要修改的方向');
    if (kind === 'group') return { kind, index };
    check(integer(topic) && group.topics[topic], '找不到要修改的专题');
    if (kind === 'topic') return { kind, index, topic };
    check(integer(question) && group.topics[topic].questions[question], '找不到要修改的问题');
    return { kind, index, topic, question };
  }
  check(kind === 'main' || kind === 'part');
  check(integer(index) && doc.main[index], '找不到要修改的主线');
  if (kind === 'main') return { kind, index };
  check(integer(part) && doc.main[index].parts[part], '找不到要修改的章节');
  return { kind, index, part };
}

function target(doc, change) {
  switch (change.kind) {
    case 'document': return doc;
    case 'conclusion': return doc.finalReview;
    case 'item': return doc.items[change.id];
    case 'main': return doc.main[change.index];
    case 'part': return doc.main[change.index]?.parts[change.part];
    case 'group': return doc.synthesis.groups[change.index];
    case 'topic': return doc.synthesis.groups[change.index].topics[change.topic];
    case 'question': return doc.synthesis.groups[change.index].topics[change.topic].questions[change.question];
  }
}

function normalize(name, value) {
  check(typeof value === 'string' && !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/u.test(value));
  const text = value.replace(/\r\n?/gu, '\n').trim();
  if (name === 'day') {
    check(/^[1-9]\d{3}-\d{2}-\d{2}$/u.test(text), '请选择有效日期');
    const time = Date.parse(text);
    check(Number.isFinite(time) &&
      new Date(time).toISOString().slice(0, 10) === text, '请选择有效日期');
  } else if (name === 'title') {
    check(text && text.length <= 200 && !/[\r\n\u2028\u2029]/u.test(text), '标题应为 1 至 200 字的单行文本');
  } else if (name === 'body' || name === 'answer') {
    check(text && text.length <= 100000, name === 'body' ? '小节正文应为 1 至 100000 字' : '回答应为 1 至 100000 字');
  } else {
    check(text.length <= 50000, '导读不能超过 50000 字');
  }
  return text;
}

// The patch contains only differences from the immutable edition. Reverting
// one field must not erase an unrelated local change in the same section.
function merge(doc, patch, changes) {
  check(Array.isArray(changes) && changes.length > 0);
  for (const change of changes) {
    check(change && typeof change === 'object');
    const addr = address(doc, change);
    const keys = fields[addr.kind];
    allowed(change, [...Object.keys(addr), ...keys]);
    check(keys.some(key => Object.hasOwn(change, key)), '没有可保存的内容');
    const key = Object.values(addr).join('.');
    const value = patch[key] ?? addr;
    const raw = target(doc, addr);
    for (const field of keys) {
      if (!Object.hasOwn(change, field)) continue;
      const text = normalize(field, change[field]);
      if (text === (raw[field] ?? '')) delete value[field];
      else value[field] = text;
    }
    if (keys.some(field => Object.hasOwn(value, field))) patch[key] = value;
    else delete patch[key];
  }
  return patch;
}

// Call only with the freshly decoded SQLite document, never a model input.
export function applyEdits(doc, row) {
  const changes = row ? Object.values(JSON.parse(row.patch)) : [];
  for (const change of changes) {
    const item = target(doc, change);
    item.edited = true;
    item.editedFields = fields[change.kind].filter(field => Object.hasOwn(change, field));
    for (const field of fields[change.kind]) {
      if (Object.hasOwn(change, field)) item[field] = change[field];
    }
  }
  doc.edited = doc.synthesis?.groups?.length
    ? changes.some(c => topicField(c) || (c.kind === 'document' && Object.hasOwn(c, 'title')))
    : changes.length > 0;
  doc.editVersion = row?.version ?? 0;
  return doc;
}

function readEdition(notebooks, { sourceId, series, batch }) {
  notebooks.source(sourceId);
  check(typeof series === 'string' && series.trim() && (batch === -1 || integer(batch)), '无效的笔记版本');
  const { db } = notebooks;
  const meta = db.prepare('SELECT summary FROM notebook_editions WHERE source=? AND series=? ORDER BY rev LIMIT 1')
    .get(sourceId, series);
  const sample = !!meta && JSON.parse(meta.summary).sample;
  if (!meta || batch < 0 && !sample) fail('missing', '没有这个笔记版本');
  // A sample stores the standalone full document and every batch in one row.
  const row = db.prepare('SELECT document,s.content FROM notebook_editions e LEFT JOIN notebook_syntheses s USING(rev) WHERE source=? AND series=? ORDER BY e.rev LIMIT 1 OFFSET ?')
    .get(sourceId, series, sample ? 0 : batch);
  if (!row) fail('missing', '没有这个笔记版本');
  const data = JSON.parse(row.document);
  if (row.content) data.synthesis = JSON.parse(row.content);
  const doc = sample ? (batch === -1 ? data.full : data.batches[batch]) : data;
  if (!doc) fail('missing', '没有这个笔记版本');
  return doc;
}

function editRow(db, { sourceId, series, batch }) {
  return db.prepare('SELECT version,patch FROM notebook_edits WHERE source=? AND series=? AND batch=?')
    .get(sourceId, series, batch);
}

export function editedEdition(notebooks, args) {
  const doc = readEdition(notebooks, args);
  return applyEdits(doc, editRow(notebooks.db, args));
}

export function saveNotebookEdits(notebooks, args) {
  allowed(args, ['sourceId', 'series', 'batch', 'version', 'changes', 'reset']);
  const { sourceId, series, batch, version, changes, reset = false } = args;
  check(integer(version) && typeof reset === 'boolean');
  if (reset) check(changes === undefined || Array.isArray(changes) && changes.length === 0);
  const doc = readEdition(notebooks, args);
  const { db } = notebooks;
  const row = editRow(db, args);
  const conflict = () => fail('conflict', '笔记已在其他窗口修改，请保留本次改动并重新打开。');
  if (version !== (row?.version ?? 0)) conflict();
  const current = row ? JSON.parse(row.patch) : {};
  if (!reset) merge(doc, current, changes);
  else {
    // A reset in the topic reader must not discard historical edits to its sources.
    for (const [key, c] of Object.entries(current)) {
      if (!doc.synthesis?.groups?.length || topicField(c)) delete current[key];
      else if (c.kind === 'document') {
        if (Object.hasOwn(c, 'lead')) delete c.title;
        else delete current[key];
      }
    }
  }
  const patch = JSON.stringify(current);
  if (Buffer.byteLength(patch) > 4 * 1024 * 1024) fail('too-large', '此版本的手工修改超过 4 MB');
  // Reset keeps a tombstone so a stale first save cannot recreate the draft.
  const updated = Date.now();
  const result = version === 0
    ? db.prepare('INSERT OR IGNORE INTO notebook_edits(source,series,batch,version,updated,patch) VALUES(?,?,?,1,?,?)')
      .run(sourceId, series, batch, updated, patch)
    : db.prepare('UPDATE notebook_edits SET version=version+1,updated=?,patch=? WHERE source=? AND series=? AND batch=? AND version=?')
      .run(updated, patch, sourceId, series, batch, version);
  if (result.changes !== 1) conflict();
  return { doc: applyEdits(doc, { version: version + 1, patch }) };
}

// An older client can request another review of the same edition. Reject a
// destructive replacement before billing, then check again inside publication.
export function guardTopicReplacement(db, sourceId, rev, publishing = false) {
  const existing = db.prepare(`SELECT series, json_extract(summary,'$.batch')-1 AS batch
    FROM notebook_editions JOIN notebook_syntheses USING(rev) WHERE source=? AND rev=?`).get(sourceId, rev);
  if (!existing) return;
  const { series, batch } = existing;
  const row = editRow(db, { sourceId, series, batch });
  if (row && Object.values(JSON.parse(row.patch)).some(topicField)) {
    fail('conflict', '本版专题已有手工修改，无法覆盖。可以增量更新或从头整理。');
  }
  // Invalidate outstanding editor versions, including an unedited version 0.
  if (publishing) db.prepare(`INSERT INTO notebook_edits(source,series,batch,version,updated,patch)
    VALUES(?,?,?,1,?,'{}') ON CONFLICT(source,series,batch) DO UPDATE SET version=version+1,updated=excluded.updated`)
    .run(sourceId, series, batch, Date.now());
}

// Topic positions can move. Find the original path by its generated headings
// and carry an edit only when the underlying text and all its evidence match.
function matchTopic(change, before, after, sameItem) {
  const group = before?.groups[change.index];
  if (!group || !after?.groups) return;
  const index = after.groups.findIndex(g => g.title === group.title);
  if (index < 0) return;
  const addr = { kind: change.kind, index };
  let old = group, next = after.groups[index];
  if (change.kind !== 'group') {
    old = group.topics[change.topic];
    addr.topic = next.topics.findIndex(t => t.title === old.title);
    if (addr.topic < 0) return;
    next = next.topics[addr.topic];
  }
  if (change.kind === 'question') {
    old = old.questions[change.question];
    addr.question = next.questions.findIndex(q => q.title === old.title);
    if (addr.question < 0) return;
    next = next.questions[addr.question];
  }
  if (!isDeepStrictEqual(old, next)) return;
  const questions = old.topics?.flatMap(t => t.questions) ?? old.questions ?? [old];
  if (questions.every(q => q.ids?.length && q.ids.every(sameItem))) return addr;
}

// Copy once at publication, not at read time. Correcting an older batch later
// cannot alter an already published successor or an independent full run.
export function inheritEdits(db, sourceId, series, previous, next, previousRev) {
  const row = editRow(db, { sourceId, series, batch: previous.batch - 1 });
  if (!row || previous.batch + 1 !== next.batch) return;
  const sameItem = id => previous.items[id]?.refs?.length && isDeepStrictEqual(previous.items[id], next.items[id]);
  const patch = {};
  const changes = JSON.parse(row.patch);
  let before = previous.synthesis;
  if (!before && previousRev && next.synthesis?.groups && Object.values(changes).some(topicField)) {
    const review = db.prepare('SELECT content FROM notebook_syntheses WHERE rev=?').get(previousRev);
    if (review) before = JSON.parse(review.content);
  }
  for (const [key, change] of Object.entries(changes)) {
    if (change.kind === 'document') {
      const copy = { kind: 'document' };
      if (change.title && previous.title === next.title) copy.title = change.title;
      if (change.lead !== undefined && previous.lead === next.lead && previous.leadRefs?.length &&
          isDeepStrictEqual(previous.leadRefs, next.leadRefs)) copy.lead = change.lead;
      if (copy.title || copy.lead !== undefined) patch[key] = copy;
    } else if (change.kind === 'conclusion') {
      const refs = previous.finalReview?.refs;
      if (hasConclusion(previous) && hasConclusion(next) && refs?.length &&
          isDeepStrictEqual(previous.finalReview, next.finalReview) && refs.every(sameItem)) patch[key] = change;
    } else if (change.kind === 'item') {
      if (sameItem(change.id)) patch[key] = change;
    } else if (topicField(change)) {
      const addr = matchTopic(change, before, next.synthesis, sameItem);
      if (addr) patch[Object.values(addr).join('.')] = { ...change, ...addr };
    } else {
      if (previous.main[change.index].title !== next.main[change.index]?.title) continue;
      const old = target(previous, change);
      const ids = change.kind === 'main' ? old.parts.flatMap(part => part.ids) : old.ids;
      if (ids.length && isDeepStrictEqual(old, target(next, change)) && ids.every(sameItem)) patch[key] = change;
    }
  }
  if (Object.keys(patch).length) db.prepare('INSERT INTO notebook_edits(source,series,batch,version,updated,patch) VALUES(?,?,?,1,?,?)')
    .run(sourceId, series, next.batch - 1, Date.now(), JSON.stringify(patch));
}
