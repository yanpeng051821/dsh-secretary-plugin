// Incremental sync (P1-3): continue from a published graph with the same DSH
// agent. Only user messages newer than the published cursor are read into the
// prompt; older evidence stays addressable through the issued set. Human-edited
// (protected) objects are never overwritten by this path.
import { randomUUID } from 'node:crypto';
import { digest } from './sources.mjs';
import { SecretaryRunner } from './runner.mjs';
import { framework } from './full-build-prompts.mjs';
import { checkDraftBindings, repairProposal } from './full-build-repair.mjs';
import { evidenceKinds, evidenceStrength } from './full-build-derived.mjs';

export const incrementalInstruction = `这是对已发布导图的增量更新。input.newUsers 是上次发布后新增的用户原话，input.existing 是现有任务与对象摘要，input.allowedRefs 是可引用的证据序号（旧证据与新增原话）。只处理新增原话带来的新内容、回访或更正；不要重复已有对象。修订现有对象时整行给出并在 revisions 写明 target、reason、refs；新增对象用新 id。引用只能来自 allowedRefs。无法证明的留疑，不把要求写成结果。用 full_save 交 {note, facts, links, tasks, revisions}。`;

const text = v => typeof v === 'string' && v.trim().length > 0;

function parentObjectId(base, objectId) {
  const placement = Object.values(base.placements).find(p => p.objectId === objectId && (p.id === 'node-' + objectId || p.parentId));
  let p = placement;
  const byId = new Map(Object.values(base.placements).map(x => [x.id, x]));
  const seen = new Set();
  while (p && !p.objectId && p.parentId && !seen.has(p.id)) { seen.add(p.id); p = byId.get(p.parentId); }
  if (!p || !p.objectId || p.objectId === objectId) return null;
  // Walk up until we reach a task-like object if possible.
  let parent = byId.get(p.parentId);
  while (parent && !parent.objectId && parent.parentId) parent = byId.get(parent.parentId);
  return parent?.objectId ?? null;
}

function buildDelta(base, sourceId, issued, value, cursor) {
  const demand = (v, m) => { if (!v) throw Error(m); };
  demand(value && typeof value === 'object' && !Array.isArray(value), '草稿必须是对象');
  for (const k of ['tasks', 'facts', 'links', 'revisions', 'remove']) {
    demand(value[k] === undefined || Array.isArray(value[k]), k + ' 必须是数组');
  }
  demand(text(value.note) && value.note.length <= 3000, 'note 须为 1 至 3000 字');
  demand(!(value.remove ?? []).length, '增量不接受删除对象或关系，请用修订或新对象说明更正');
  const facts = value.facts ?? [], links = value.links ?? [], taskRows = value.tasks ?? [], revisions = value.revisions ?? [];
  const anchors = new Map(Object.values(base.objects).filter(o => o.type === 'task').map(o => [o.id, { ...o, type: 'task', refs: (o.evidence ?? []).map(e => e.seq) }]));
  for (const t of taskRows) anchors.set(t?.id, { ...t, type: t?.type ?? 'task' });
  checkDraftBindings({ tasks: [...anchors.values()].map(t => ({ ...t, refs: t.refs ?? [], title: t.title ?? t.id, summary: t.summary ?? '' })), facts, links }, issued);
  const ops = [], newIds = new Set();
  let order = Object.values(base.placements).reduce((m, p) => Math.max(m, (p.order ?? 0) + 1), 0);
  const evidence = nums => [...new Set(nums)].map(seq => ({ sourceId, seq }));
  const revisionFor = target => {
    const rows = revisions.filter(d => d?.target === target);
    demand(rows.length === 1, `修订 ${target} 需要 revisions 中恰好一条说明`);
    const r = rows[0];
    demand(text(r.reason) && r.reason.length <= 2000, `修订 ${target} 需要理由`);
    demand(Array.isArray(r.refs) && r.refs.length && r.refs.every(n => issued.has(n)), `修订 ${target} 的 revisions.refs 必须引用可用序号`);
    return r;
  };
  const wanted = new Set();
  for (const t of taskRows) {
    demand(text(t?.id) && text(t.title) && text(t.summary) && Array.isArray(t.refs) && t.refs.length && t.refs.every(n => issued.has(n)),
      `任务行 ${String(t?.id).slice(0, 40)} 需要 id、title、summary 和可用 refs`);
    const old = base.objects[t.id];
    if (old) {
      demand(old.type === 'task', `${t.id} 不是任务入口`);
      demand(!old.protected, `${t.id} 已被人工修改，增量不覆盖人工改动`);
      const r = revisionFor(t.id);
      wanted.add(t.id);
      ops.push({ type: 'object.update', id: t.id, patch: { title: t.title, fields: { summary: t.summary }, evidence: evidence(t.refs) }, change: { kind: 'progress', reason: r.reason.slice(0, 2000) } });
    } else {
      ops.push({ type: 'object.create', object: { id: t.id, type: t.type ?? 'task', title: t.title, status: t.status ?? 'open', certainty: t.certainty ?? 'inference', fields: { summary: t.summary }, evidence: evidence(t.refs) } });
      newIds.add(t.id);
      ops.push({ type: 'placement.put', placement: { id: 'node-' + t.id, parentId: null, sourceId, objectId: t.id, order: order++ } });
    }
  }
  for (const f of facts) {
    const old = base.objects[f.id];
    if (old) {
      demand(!old.protected, `${f.id} 已被人工修改，增量不覆盖人工改动`);
      const r = revisionFor(f.id);
      wanted.add(f.id);
      const patch = { title: f.title, fields: { summary: f.summary }, evidence: evidence(f.refs) };
      if (f.certainty !== undefined) patch.certainty = f.certainty;
      ops.push({ type: 'object.update', id: f.id, patch, change: { kind: 'progress', reason: r.reason.slice(0, 2000) } });
    } else {
      const pending = Array.isArray(f.pending) && f.pending.length ? { verification: { status: 'pending', items: f.pending } } : {};
      ops.push({ type: 'object.create', object: { id: f.id, type: f.type, title: f.title, status: f.status ?? 'open', certainty: f.certainty ?? 'inference', fields: { summary: f.summary, ...pending }, evidence: evidence(f.refs) } });
      newIds.add(f.id);
      ops.push({ type: 'placement.put', placement: { id: 'node-' + f.id, parentId: `node-${f.taskId ?? f.parentId}`, sourceId, objectId: f.id, order: order++ } });
      for (const anchor of f.alsoUnder ?? [])
        ops.push({ type: 'placement.put', placement: { id: 'ref-' + digest([f.id, anchor]).slice(0, 24), parentId: `node-${anchor}`, sourceId, objectId: f.id, order: order++ } });
    }
  }
  const known = new Set([...Object.keys(base.objects), ...newIds]);
  for (const l of links) {
    demand(text(l?.from) && text(l?.to) && text(l?.kind) && text(l?.basis), '关系需要 from、to、kind、basis');
    demand(known.has(l.from) && known.has(l.to), `关系端点 ${l.from}/${l.to} 不在现有或新增对象中`);
    const key = [l.from, l.kind, l.to].join('/');
    const id = 'edge-' + digest(key).slice(0, 24);
    demand(!base.relations[id], `关系 ${key} 已存在，无需重复提交`);
    ops.push({ type: 'relation.put', relation: { id, from: l.from, to: l.to, kind: l.kind, basis: l.basis, evidence: evidence(l.refs) } });
  }
  return { ops, note: value.note.trim() };
}

export async function runIncrementalBuild({ store, sources, sourceId, ask, onEvent = () => {}, signal, instruction = incrementalInstruction, framework: fw = framework }) {
  const demand = (v, m) => { if (!v) throw Error(m); };
  const base = store.read(), source = base.sources[sourceId];
  demand(source?.kind === 'dsh', '需要 DSH 来源');
  demand(source.cursor >= 0 && Object.keys(base.objects).length > 0, '增量同步需要已发布的版本');
  const target = await sources.tail(source, { signal });
  if (target.cursor <= source.cursor) return { status: 'unchanged', cursor: source.cursor, revision: base.revision };
  // Only user messages after the published cursor are read into the prompt.
  let position = { seq: source.cursor + 1, part: 0 }, pulled = 0;
  const parts = new Map(), directory = [];
  let done = false;
  while (!done && pulled < 64) {
    const page = await sources.fullUserPage(source, position, 32, { target, signal });
    pulled++;
    for (const item of page.items ?? []) {
      if (!parts.has(item.seq)) parts.set(item.seq, []);
      parts.get(item.seq).push(item);
    }
    directory.push(...(page.directory ?? []));
    position = page.next; done = page.done;
    if (!page.items?.length && !page.done) break;
  }
  const newUsers = [...parts.entries()].sort((a, b) => a[0] - b[0])
    .filter(([, ps]) => ps.every(p => p.complete))
    .map(([seq, ps]) => ({ seq, text: ps.map(p => p.text).join('') }));
  const newUserSeqs = newUsers.map(u => u.seq);
  if (!newUserSeqs.length) return { status: 'unchanged', cursor: source.cursor, revision: base.revision };
  const issued = new Set(newUserSeqs);
  for (const o of Object.values(base.objects)) for (const e of o.evidence ?? []) if (e.sourceId === sourceId) issued.add(e.seq);
  for (const r of Object.values(base.relations)) for (const e of r.evidence ?? []) if (e.sourceId === sourceId) issued.add(e.seq);
  const tasks = Object.values(base.objects).filter(o => o.type === 'task').map(o => ({
    id: o.id, title: o.title, summary: String(o.fields?.summary ?? '').slice(0, 240), refs: o.evidence.map(e => e.seq).slice(-12),
  }));
  const existing = Object.values(base.objects).filter(o => o.type !== 'task').map(o => ({
    id: o.id, type: o.type, title: o.title.slice(0, 80), taskId: parentObjectId(base, o.id), summary: String(o.fields?.summary ?? '').slice(0, 200),
  }));
  let deferredWork = [];
  try {
    const history = JSON.parse(store.db.prepare('select json from full_build_work').get()?.json ?? 'null');
    deferredWork = (history?.deferredWork ?? []).slice(-8);
  } catch {}
  const input = {
    ...(deferredWork.length ? { deferredWork } : {}),
    newUsers: newUsers.map(u => ({ seq: u.seq, text: u.text.slice(0, 4000) })),
    existing: { tasks, objects: existing.slice(0, 200) },
    allowedRefs: [...issued].slice(0, 400),
  };
  demand(JSON.stringify(input).length <= 60000, '增量材料超出交接预算，未发送');
  const read = async (kind, seqs) => {
    const items = [];
    for (const seq of seqs) {
      const r = kind === 'reply' ? await sources.replyExcerpt(source, seq, { target, signal }) : await sources.evidence(source, seq, { target, signal });
      items.push({ seq, text: String(r?.text ?? '').slice(0, 2400), truncated: !!r?.truncated });
    }
    return items;
  };
  const listEvidence = async ({ kind, from = source.cursor, to = target.cursor, limit = 32 }) => {
    const rows = directory.filter(r => r.seq >= from && r.seq <= to && (r.type === 'assistant') === (kind === 'reply'));
    return { items: rows.slice(0, limit), next: rows[limit]?.seq ?? null };
  };
  const lookup = async ({ section, offset = 0, limit = 8 }) => {
    const rows = section === 'issued' ? [...issued] : section === 'users' ? newUserSeqs : null;
    demand(Array.isArray(rows), '增量只可查询 issued 或 users');
    const items = rows.slice(offset, offset + limit);
    return { items, next: offset + items.length < rows.length ? offset + items.length : null, total: rows.length };
  };
  const checker = new SecretaryRunner(store);
  // Incremental objects get the same deterministic evidence-source labels as a
  // full build. A store without full_build_work (no first build) simply skips it.
  let history;
  try { history = JSON.parse(store.db.prepare('select json from full_build_work').get()?.json ?? 'null'); } catch {}
  const label = ops => {
    if (!history) return;
    const labels = evidenceKinds({ objects: Object.fromEntries(ops.filter(op => op.object)
      .map(op => [op.object.id, op.object])) },
      { userSeqs: history.userSeqs ?? [], directory: history.directory ?? [] });
    const strengths = evidenceStrength({ objects: Object.fromEntries(ops.filter(op => op.object)
      .map(op => [op.object.id, op.object])) },
      { userSeqs: history.userSeqs ?? [], directory: history.directory ?? [] });
    for (const op of ops) if (op.object) {
      if (labels[op.object.id]) op.object.fields.evidenceKinds = labels[op.object.id];
      if (strengths[op.object.id]) op.object.fields.evidenceStrength = strengths[op.object.id];
    }
  };
  let accepted = null, rejected = null;
  const validate = value => {
    try {
      const draft = buildDelta(base, sourceId, issued, value, target.cursor);
      label(draft.ops);
      checker.checkDraft({ sourceId, cursor: target.cursor, summary: draft.note, operations: draft.ops }, base);
      accepted = draft;
      return true;
    } catch (error) { rejected = structuredClone(value); throw error; }
  };
  const result = await ask({ stage: 'fill', framework: fw, instruction, input, read, listEvidence, lookup,
    repair: d => repairProposal(rejected, d), validate, signal });
  if (!accepted) validate(result);
  const applied = store.applyBatch({ sourceId, cursor: target.cursor, fingerprint: target.fingerprint,
    expectedRevision: base.revision, requestId: randomUUID(), summary: accepted.note.slice(0, 3000), operations: accepted.ops });
  onEvent({ event: 'incremental-commit', sourceId, cursor: target.cursor, revision: applied.revision, operations: accepted.ops.length });
  return { status: 'committed', cursor: target.cursor, revision: applied.revision, operations: accepted.ops.length, newUsers: newUserSeqs, summary: accepted.note };
}
