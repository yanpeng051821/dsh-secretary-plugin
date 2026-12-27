import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, chmodSync, existsSync } from 'node:fs';
import { dirname } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { currentEvidence, needsExplanation, journalTarget, noteChange, protectedNamesake } from './understanding.mjs';
import { appendTrace, diagnostic } from './batch-trace.mjs';
// A draft may exceed one delivery segment (298 operations / 180000 characters).
// Segments are validated in order against the same evolving copy and committed
// together in one Kit transaction, so the published graph is still atomic.
export const BATCH_LIMITS = Object.freeze({ operations: 298, characters: 180000 });
export function segmentOperations(operations, limits = BATCH_LIMITS) {
  if (!Array.isArray(operations)) fail('invalid-output', 'invalid batch size', diagnostic('kit-size'));
  const segments = [];
  let current = [], size = 2;
  for (const op of operations) {
    const one = JSON.stringify(op).length;
    if (one + 2 > limits.characters) fail('invalid-output', 'invalid batch size', diagnostic('kit-size'));
    if (current.length >= limits.operations || (current.length && size + 1 + one > limits.characters)) {
      segments.push(current); current = []; size = 2;
    }
    size += (current.length ? 1 : 0) + one;
    current.push(op);
  }
  if (current.length) segments.push(current);
  return segments;
}

export class DomainError extends Error {
  constructor(code, message, details) { super(message); this.code = code; this.details = details; }
}
export const fail = (code, message, details) => { throw new DomainError(code, message, details); };
const text = (v, label, max = 20000) => {
  if (typeof v !== 'string' || !v.trim() || v.length > max) fail('invalid', `${label}: nonempty text, max ${max}`);
  return v;
};
const id = v => text(v, 'id', 200);
const now = () => new Date().toISOString();
const blank = () => ({ schemaVersion: 1, revision: 0, objects: {}, relations: {}, placements: {}, sources: {}, proposals: {}, settings: { provider: '', model: '', rules: '', automatic: false, consent: false, batchSize: 24, startMode: null, autoStart: false }, });
const hash = data => createHash('sha256').update(JSON.stringify(data)).digest('hex');
const has = (obj, key) => Object.hasOwn(obj, key);
const own = (obj, key, what) => has(obj, key) ? obj[key] : fail('missing', `${what} not found: ${key}`);
const safeId = value => { id(value); if (['__proto__', 'constructor', 'prototype'].includes(value)) fail('invalid', 'reserved id'); return value; };
const plain = v => v && typeof v === 'object' && !Array.isArray(v);
function safeJson(value, depth = 0) {
  if (depth > 24) fail('invalid', 'JSON nesting exceeds 24 levels');
  if (value && typeof value === 'object') for (const [key, child] of Object.entries(value)) {
    if (['__proto__', 'constructor', 'prototype'].includes(key)) fail('invalid', 'reserved JSON key');
    safeJson(child, depth + 1);
  }
}
function objectValues(o) {
  if (o.status !== undefined) text(o.status, 'status', 200);
  if (o.certainty !== undefined && !['requirement', 'observation', 'inference', 'unresolved'].includes(o.certainty)) fail('invalid', 'invalid certainty');
  for (const key of ['protected', 'archived']) if (o[key] !== undefined && typeof o[key] !== 'boolean') fail('invalid', `${key} requires boolean`);
  for (const key of ['occurredAt', 'learnedAt']) if (o[key] !== undefined && o[key] !== null && (typeof o[key] !== 'string' || o[key].length > 100 || !Number.isFinite(Date.parse(o[key])))) fail('invalid', `${key} requires a date or null`);
}

function evidence(refs, state) {
  if (!Array.isArray(refs) || refs.length > 100) fail('invalid', 'evidence must be an array');
  for (const ref of refs) {
    if (!plain(ref)) fail('invalid', 'invalid evidence');
    own(state.sources, ref.sourceId, 'source');
    if (!Number.isInteger(ref.seq) || ref.seq < 0) fail('invalid', 'evidence seq must be a nonnegative integer');
    if (ref.note !== undefined) text(ref.note, 'evidence note', 2000);
  }
}

function validatePrimarySources(state, previous) {
  const roots = Object.values(state.sources).filter(s => !s.parentSourceId);
  const oldRoots = Object.values(previous.sources).filter(s => !s.parentSourceId);
  if (oldRoots.length ? roots.some(s => !oldRoots.some(old => old.id === s.id && old.kind === s.kind && old.locator === s.locator))
    : roots.length > 1 || roots.some(s => s.kind !== 'dsh')) fail('single-primary', '每位秘书只能关联一个 DSH 主会话；历史会话与证据附件保持原样');
  if (state.primarySourceId && (roots.length !== 1 || roots[0].id !== state.primarySourceId || roots[0].kind !== 'dsh')) fail('single-primary', '不能移除或替换秘书的主会话');
}

function validate(state, operationFor = () => undefined) {
  for (const source of Object.values(state.sources)) if (source.parentSourceId) {
    const parent = own(state.sources, source.parentSourceId, 'parent source');
    if (source.kind !== 'archive' || parent.parentSourceId || parent.id === source.id || source.tracking) fail('invalid', 'evidence archive must belong to an independent session');
  }
  for (const object of Object.values(state.objects)) evidence(object.evidence, state);
  for (const p of Object.values(state.placements)) {
    const rule = (name, parent) => diagnostic(name, operationFor('placement', p.id) ?? operationFor('placement', parent));
    if (own(state.sources, p.sourceId, 'source').parentSourceId) fail('invalid', 'evidence archive cannot own a session organization', rule('placement-archive'));
    if (p.objectId && !has(state.objects, p.objectId)) fail('missing', `object not found: ${p.objectId}`, rule('placement-target-missing'));
    if (!p.objectId && !p.label?.trim()) fail('invalid', 'group needs a label', rule('placement-label'));
    const seen = new Set([p.id]);
    let parent = p.parentId;
    while (parent) {
      if (seen.has(parent)) fail('cycle', 'organization cannot contain a cycle', rule('placement-cycle', parent));
      seen.add(parent);
      if (!has(state.placements, parent)) fail('missing', `parent not found: ${parent}`, rule('placement-parent-missing'));
      const row = state.placements[parent];
      if (row.sourceId !== p.sourceId) fail('invalid', 'parent belongs to another session organization', rule('placement-parent-source', parent));
      parent = row.parentId;
    }
  }
  for (const r of Object.values(state.relations)) {
    if (!has(state.objects, r.from) || !has(state.objects, r.to))
      fail('missing', 'relation endpoint not found', diagnostic('relation-target-missing', operationFor('relation', r.id)));
    text(r.kind, 'relation meaning', 100); text(r.basis, 'relation basis', 3000); evidence(r.evidence, state);
  }
}

function kitOperationRule(error, op) {
  const message = String(error?.message ?? '');
  if (op.type === 'object.create' && error.code === 'exists') return 'object-exists';
  if (op.type === 'object.update' && error.code === 'missing') return 'object-target-missing';
  if (/secretary (?:objects|updates) require evidence/u.test(message)) return 'object-evidence';
  if (/secretary relations require evidence/u.test(message)) return 'relation-evidence';
  if (/变更性质|请说明变更性质/u.test(message)) return 'change-required';
  if (/fields must be an object|unknown object field/u.test(message)) return 'object-fields';
  if (op.type?.startsWith('object.')) return 'object-value';
  if (op.type === 'relation.put') return 'relation-value';
  if (op.type === 'placement.put') return 'placement-value';
  return 'kit-operation';
}

export class CognitiveStore {
  constructor(path) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(path);
    this.db.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON');
    this.db.exec(`CREATE TABLE IF NOT EXISTS state (id INTEGER PRIMARY KEY CHECK(id=1), json TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS commits (revision INTEGER PRIMARY KEY, request_id TEXT UNIQUE NOT NULL, fingerprint TEXT NOT NULL, at TEXT NOT NULL, actor TEXT NOT NULL, summary TEXT NOT NULL, operations TEXT NOT NULL, snapshot TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS understanding_changes (id INTEGER PRIMARY KEY, revision INTEGER NOT NULL, payload TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS understanding_meta (id INTEGER PRIMARY KEY, legacy_revision INTEGER NOT NULL);
      INSERT OR IGNORE INTO understanding_meta SELECT 1,COALESCE(MAX(revision),0) FROM commits;
      CREATE TABLE IF NOT EXISTS understanding_targets (object_id TEXT NOT NULL,change_id INTEGER NOT NULL,PRIMARY KEY(object_id,change_id));
      CREATE TABLE IF NOT EXISTS understanding_sources (source_id TEXT NOT NULL,change_id INTEGER NOT NULL,PRIMARY KEY(source_id,change_id));
      CREATE TABLE IF NOT EXISTS batch_runs (source_id TEXT PRIMARY KEY, payload TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS recent_batches (source_id TEXT NOT NULL, batch_id TEXT NOT NULL, payload TEXT NOT NULL,
        PRIMARY KEY(source_id,batch_id));
      CREATE TABLE IF NOT EXISTS history_jobs (source_id TEXT PRIMARY KEY, payload TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS history_batches (job_id TEXT NOT NULL, batch_id TEXT NOT NULL, payload TEXT NOT NULL,
        PRIMARY KEY(job_id,batch_id));`);
    this.db.prepare('INSERT OR IGNORE INTO state VALUES (1,?)').run(JSON.stringify(blank()));
    if (path !== ':memory:') for (const suffix of ['', '-wal', '-shm']) if (existsSync(path + suffix)) chmodSync(path + suffix, 0o600);
    if (this.read().schemaVersion !== 1) { this.db.close(); fail('schema', 'unsupported schema; no migration was performed'); }
  }
  read() { return JSON.parse(this.db.prepare('SELECT json FROM state WHERE id=1').get().json); }
  committedOperations(requestId,revision){
    const row=this.db.prepare('SELECT operations FROM commits WHERE request_id=? AND revision=?').get(requestId,revision);
    return row?JSON.parse(row.operations):null;
  }
  readBatchRun(sourceId) {
    const row = this.db.prepare('SELECT payload FROM batch_runs WHERE source_id=?').get(sourceId);
    return row ? this.restoreBatchRun(JSON.parse(row.payload)) : null;
  }
  writeBatchRun(sourceId, run, { historical = false } = {}) {
    const payload = JSON.stringify(run);
    this.db.exec('BEGIN IMMEDIATE');
    try {
      if (historical) this.db.prepare(`UPDATE batch_runs SET payload=? WHERE source_id=? AND json_extract(payload,'$.batchId')=?`)
        .run(payload, sourceId, run.batchId);
      else this.db.prepare('INSERT INTO batch_runs VALUES (?,?) ON CONFLICT(source_id) DO UPDATE SET payload=excluded.payload').run(sourceId, payload);
      if (run.jobId) {
        this.db.prepare('INSERT INTO history_batches VALUES (?,?,?) ON CONFLICT(job_id,batch_id) DO UPDATE SET payload=excluded.payload')
          .run(run.jobId, run.batchId, payload);
      }
      if (run.batchId) {
        this.db.prepare('INSERT INTO recent_batches VALUES (?,?,?) ON CONFLICT(source_id,batch_id) DO UPDATE SET payload=excluded.payload')
          .run(sourceId, run.batchId, payload);
        if (run.trace?.length === 1 || run.outcome !== 'running') this.db.prepare(`DELETE FROM recent_batches WHERE source_id=? AND rowid IN
          (SELECT rowid FROM recent_batches WHERE source_id=? ORDER BY rowid DESC LIMIT -1 OFFSET 20)`).run(sourceId, sourceId);
      }
      this.db.exec('COMMIT');
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
  recentBatches(sourceId) {
    return this.db.prepare('SELECT payload FROM recent_batches WHERE source_id=? ORDER BY rowid DESC LIMIT 20')
      .all(sourceId).map(row => this.restoreBatchRun(JSON.parse(row.payload)));
  }
  readHistoryJob(sourceId) {
    const row = this.db.prepare('SELECT payload FROM history_jobs WHERE source_id=?').get(sourceId);
    return row ? JSON.parse(row.payload) : null;
  }
  writeHistoryJob(sourceId, job) {
    this.db.prepare('INSERT INTO history_jobs VALUES (?,?) ON CONFLICT(source_id) DO UPDATE SET payload=excluded.payload').run(sourceId, JSON.stringify(job));
  }
  historyBatches(jobId) {
    return this.db.prepare(`SELECT payload FROM history_batches WHERE job_id=?
      AND json_extract(payload,'$.outcome') NOT IN ('planned','caught-up') ORDER BY rowid DESC LIMIT 20`)
      .all(jobId).map(row => this.restoreBatchRun(JSON.parse(row.payload)));
  }
  restoreBatchRun(run) {
    if (run.outcome !== 'running' || !run.batchId) return run;
    const commit = this.db.prepare('SELECT request_id,revision,at,operations FROM commits WHERE request_id IN (?,?) LIMIT 1')
      .get(run.batchId, `review-${run.batchId}`);
    if (!commit) return run;
    const commands = JSON.parse(commit.operations);
    if (commit.request_id !== run.batchId) {
      const proposal = commands.find(op => op.type === 'proposal.put')?.proposal;
      if (!proposal) return run;
      appendTrace(run, 'review', 'passed', { code: 'recovered-commit', revision: commit.revision, proposalId: proposal.id });
      run.trace.at(-1).at = commit.at;
      return { ...run, outcome: 'review', phase: 'committing', operations: proposal.operations.length, finishedAt: commit.at };
    }
    const operations = commands.filter(op => !['batch.skip', 'source.update'].includes(op.type)).length;
    const restored = { ...run, outcome: 'committed', phase: 'committing', revision: commit.revision, finishedAt: commit.at, operations };
    if (run.trace) {
      appendTrace(restored, 'commit', 'passed', { code: 'recovered-commit', revision: commit.revision, operations,
        cursor: commands.find(op => op.type === 'source.update')?.patch.cursor });
      restored.trace.at(-1).at = commit.at;
    }
    return restored;
  }
  history(limit = 100) { return this.db.prepare('SELECT revision,at,actor,summary,operations FROM commits ORDER BY revision DESC LIMIT ?').all(Math.min(200, Math.max(1, limit))).map(r => ({ ...r, operations: JSON.parse(r.operations) })); }
  understandingHistory(objectId, offset = 0, maxRevision = Number.MAX_SAFE_INTEGER) {
    safeId(objectId);
    if (![offset, maxRevision].every(n => Number.isSafeInteger(n) && n >= 0)) fail('invalid', 'invalid history offset or revision');
    const query = `FROM understanding_targets t JOIN understanding_changes c ON c.id=t.change_id WHERE t.object_id=? AND c.revision<=?`;
    const count = this.db.prepare(`SELECT count(*) AS n ${query}`).get(objectId, maxRevision).n;
    const items = this.db.prepare(`SELECT c.id,c.revision,c.payload ${query} ORDER BY t.change_id DESC LIMIT 12 OFFSET ?`)
      .all(objectId, maxRevision, offset).map(({ id, revision, payload }) => ({ id, revision, ...JSON.parse(payload) }));
    // Read legacy audit entries, without upgrading old snapshots or guessing change intent.
    const legacyEnd = Math.min(maxRevision, this.db.prepare('SELECT legacy_revision AS n FROM understanding_meta WHERE id=1').get().n);
    if (!legacyEnd) return { total: count, items };
    const legacy = `FROM commits c, json_each(c.operations) op WHERE c.revision<=? AND
      ((json_extract(op.value,'$.type') IN ('object.create','object.update','object.remove') AND COALESCE(json_extract(op.value,'$.object.id'),json_extract(op.value,'$.id'))=?)
       OR (json_extract(op.value,'$.type')='relation.put' AND ? IN (json_extract(op.value,'$.relation.from'),json_extract(op.value,'$.relation.to'))))`;
    const args = [legacyEnd, objectId, objectId];
    const total = count + this.db.prepare(`SELECT count(*) AS n ${legacy}`).get(...args).n;
    if (items.length < 12 && total > count) {
      for (const row of this.db.prepare(`SELECT c.revision,c.at,c.actor,c.summary,op.key,op.value ${legacy} ORDER BY c.revision DESC,op.key DESC LIMIT ? OFFSET ?`).all(...args, 12 - items.length, Math.max(0, offset - count))) {
        const op = JSON.parse(row.value);
        items.push({ id: `legacy-${row.revision}-${row.key}`, kind: 'legacy', target: op.relation ? 'relation' : 'object', revision: row.revision, at: row.at, actor: row.actor, effectiveAt: null, reason: row.summary, evidence: op.object?.evidence ?? op.patch?.evidence ?? op.relation?.evidence ?? [] });
      }
    }
    return { total, items };
  }
  snapshot(revision) {
    if (!Number.isInteger(revision) || revision < 1) fail('invalid', 'invalid version');
    const row = this.db.prepare('SELECT snapshot FROM commits WHERE revision=?').get(revision);
    if (!row) fail('missing', 'version not found');
    return JSON.parse(row.snapshot);
  }
  close() { this.db.close(); }
  commit({ requestId = randomUUID(), expectedRevision, actor = 'user', summary = 'Update', operations }, checkpoint) {
    id(requestId); text(summary, 'summary', 3000);
    if (!['user', 'secretary', 'system'].includes(actor)) fail('invalid', 'invalid actor');
    if (!Array.isArray(operations) || !operations.length || operations.length > 4800) fail('invalid', '1..4800 operations required');
    if (JSON.stringify(operations).length > 3000000) fail('invalid', 'commit too large');
    safeJson(operations);
    const fingerprint = hash({ actor, summary, operations, checkpoint });
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const previous = this.db.prepare('SELECT revision,fingerprint FROM commits WHERE request_id=?').get(requestId);
      if (previous) {
        if (previous.fingerprint !== fingerprint) fail('idempotency', 'request id reused for different changes');
        this.db.exec('COMMIT'); return { revision: previous.revision, replayed: true, state: this.read() };
      }
      const state = this.read();
      if (state.revision !== expectedRevision) fail('conflict', 'state changed; reload before applying', { expectedRevision, actualRevision: state.revision });
      const at = now();
      const approvedProposalId = checkpoint && actor === 'user' ? operations.find(o => o.type === 'proposal.resolve' && o.status === 'accepted')?.id : undefined;
      for (const op of operations) {
        const before = journalTarget(state, op);
        this.apply(state, op, actor);
        noteChange(this.db, { revision: state.revision + 1, actor, approvedProposalId, summary, op, before, after: journalTarget(state, op), at });
      }
      if (checkpoint) this.apply(state, checkpoint, 'system');
      const changesRoots = op => op?.type === 'source.add' || op?.type === 'source.remove' || (op?.type === 'source.update' && has(op.patch, 'parentSourceId'));
      if ((this.singlePrimary || state.primarySourceId) && (operations.some(changesRoots) || changesRoots(checkpoint))) validatePrimarySources(state, this.read());
      validate(state); state.revision++;
      const json = JSON.stringify(state);
      this.db.prepare('UPDATE state SET json=? WHERE id=1').run(json);
      this.db.prepare('INSERT INTO commits VALUES (?,?,?,?,?,?,?,?)').run(state.revision, requestId, fingerprint, at, actor, summary, JSON.stringify(checkpoint ? [...operations, checkpoint] : operations), json);
      this.db.exec('COMMIT'); return { revision: state.revision, replayed: false, state };
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
  apply(s, op, actor, review = false) {
    if (!plain(op)) fail('invalid', 'operation must be an object');
    if (op.change !== undefined) {
      const c = op.change;
      if (!['object.update', 'relation.put'].includes(op.type) || !plain(c) || !['progress', 'correction', 'transition'].includes(c.kind)) fail('invalid', '无效的变更性质');
      text(c.reason, '变更理由', 2000);
      if (c.effectiveAt != null && (typeof c.effectiveAt !== 'string' || c.effectiveAt.length > 100 || !Number.isFinite(Date.parse(c.effectiveAt)))) fail('invalid', 'invalid effectiveAt');
    } else if (actor === 'secretary' && needsExplanation(op, journalTarget(s, op))) fail('invalid', '请说明变更性质、理由，并引用本次证据');
    const stamp = record => ({ ...record, updatedAt: now(), updatedBy: actor });
    switch (op.type) {
      case 'profile.update': {
        if (actor !== 'user') fail('forbidden', 'profile is user-owned');
        if (!plain(op.patch)) fail('invalid', 'profile patch required');
        for (const key of Object.keys(op.patch)) if (!['name', 'description'].includes(key)) fail('invalid', 'unknown profile field');
        if (op.patch.name !== undefined) text(op.patch.name, 'secretary name', 100);
        if (op.patch.description !== undefined && (typeof op.patch.description !== 'string' || op.patch.description.length > 1000)) fail('invalid', 'invalid description');
        s.profile = { ...s.profile, ...op.patch }; break;
      }
      case 'batch.skip': break;
      case 'source.add': {
        if (actor !== 'user') fail('forbidden', 'only user can associate sessions');
        const row = op.source; safeId(row?.id);
        if (has(s.sources, row.id)) fail('exists', 'source already associated');
        if (!['dsh', 'codebuddy', 'demo', 'archive'].includes(row.kind)) fail('invalid', 'unknown source adapter');
        text(row.title, 'source title', 300); text(row.locator, 'source locator', 4000);
        if (row.kind === 'archive' && !/^[a-f0-9]{64}$/.test(row.archiveHash ?? '')) fail('invalid', 'archive needs content hash');
        if (op.primary) {
          if (s.primarySourceId || Object.keys(s.sources).length || row.kind !== 'dsh') fail('single-primary', '主会话必须是唯一的 DSH 来源');
          s.primarySourceId = row.id;
        }
        s.sources[row.id] = stamp({ id: row.id, title: row.title, kind: row.kind, locator: row.locator, ...(row.kind === 'archive' ? { archiveHash: row.archiveHash, ...(row.parentSourceId != null ? { parentSourceId: safeId(row.parentSourceId) } : {}) } : {}), cursor: -1, fingerprint: null, tracking: false, status: 'idle', error: null }); break;
      }
      case 'source.update': {
        const row = own(s.sources, op.id, 'source');
        const patch = op.patch;
        if (!plain(patch)) fail('invalid', 'source patch required');
        for (const key of Object.keys(patch)) {
          if (!['title', 'tracking', 'status', 'error', 'cursor', 'fingerprint', 'parentSourceId'].includes(key)) fail('invalid', `unknown source field: ${key}`);
          if (key === 'parentSourceId') {
            if (actor !== 'user') fail('forbidden', 'evidence association is user-owned');
            if (patch[key] !== null) safeId(patch[key]);
          }
          if (['cursor', 'fingerprint', 'status', 'error'].includes(key) && actor !== 'system') fail('forbidden', 'checkpoint fields are system-owned');
          if (key === 'tracking' && (actor !== 'user' || typeof patch[key] !== 'boolean')) fail('forbidden', 'tracking is user-owned');
          if (key === 'cursor' && (!Number.isInteger(patch[key]) || patch[key] < row.cursor)) fail('invalid', 'checkpoint cannot move backwards');
          if (key === 'title') text(patch[key], 'source title', 300);
        }
        s.sources[op.id] = stamp({ ...row, ...patch }); break;
      }
      case 'source.remove': {
        if (actor !== 'user') fail('forbidden', 'source removal is user-owned');
        const source = own(s.sources, op.id, 'source');
        if (source.tracking || ['reading', 'modeling'].includes(source.status)) fail('running', 'pause source before removal');
        const linked = this.db.prepare(`SELECT DISTINCT t.object_id FROM understanding_sources r
          JOIN understanding_targets t USING(change_id) WHERE r.source_id=?`).iterate(op.id);
        for (const { object_id } of linked) if (has(s.objects, object_id)) fail('referenced', '已有对象的认识变更仍引用此来源');
        if (Object.values(s.placements).some(p => p.sourceId === op.id) || Object.values(s.sources).some(row => row.parentSourceId === op.id) || [...Object.values(s.objects), ...Object.values(s.relations)].some(row => row.evidence.some(e => e.sourceId === op.id)) || Object.values(s.proposals).some(p => p.sourceId === op.id)) fail('referenced', 'source is still referenced');
        delete s.sources[op.id]; break;
      }
      case 'settings.update': {
        if (actor !== 'user') fail('forbidden', 'settings are user-owned');
        const p = op.patch;
        if (!plain(p)) fail('invalid', 'settings patch required');
        for (const key of Object.keys(p)) {
          if (!has(blank().settings, key) && key !== 'reasoningEffort') fail('invalid', `unknown setting ${key}`);
          if (['automatic', 'consent', 'autoStart'].includes(key) && typeof p[key] !== 'boolean') fail('invalid', 'boolean required');
          if (key === 'startMode' && p[key] !== null && !['full', 'incremental'].includes(p[key])) fail('invalid', 'invalid startup mode');
          if (['model', 'provider', 'rules', 'reasoningEffort'].includes(key) && (typeof p[key] !== 'string' || p[key].length > 12000)) fail('invalid', 'invalid text setting');
          if (key === 'batchSize' && (!Number.isInteger(p[key]) || p[key] < 1 || p[key] > 100)) fail('invalid', 'batch size 1..100 required');
        }
        s.settings = { ...s.settings, ...p }; break;
      }
      case 'object.create': {
        const o = op.object; safeId(o?.id);
        if (has(s.objects, o.id)) fail('exists', 'object already exists');
        text(o.type, 'object type', 100); text(o.title, 'object title', 400);
        if (!plain(o.fields ?? {})) fail('invalid', 'fields must be an object');
        objectValues(o);
        evidence(o.evidence ?? [], s);
        if (actor === 'secretary' && !o.evidence?.length) fail('invalid', 'secretary objects require evidence');
        if (actor === 'secretary' && !review) {
          const match = protectedNamesake(s, o);
          if (match) fail('approval', `当前会话已有同类型的受保护对象「${match.title}」（${match.id}）。请确认是否确为不同对象。`);
        }
        s.objects[o.id] = stamp({ id: o.id, type: o.type, title: o.title, status: o.status ?? 'open', fields: o.fields ?? {}, evidence: o.evidence ?? [], certainty: o.certainty ?? 'inference', occurredAt: o.occurredAt ?? null, learnedAt: o.learnedAt ?? null, protected: actor === 'user', archived: false, createdAt: now() }); break;
      }
      case 'object.update': {
        const o = own(s.objects, op.id, 'object');
        if (actor === 'secretary' && o.protected && !review) fail('protected', 'human-edited object requires approval', { objectId: o.id });
        const p = op.patch;
        if (!plain(p)) fail('invalid', 'object patch required');
        for (const key of Object.keys(p)) if (!['title', 'status', 'fields', 'evidence', 'certainty', 'occurredAt', 'learnedAt', 'archived', 'protected'].includes(key)) fail('invalid', `unknown object field ${key}`);
        if (p.title !== undefined) text(p.title, 'title', 400);
        if (p.fields !== undefined && !plain(p.fields)) fail('invalid', 'fields must be an object');
        objectValues(p);
        if (op.replaceFields !== undefined && (actor !== 'user' || typeof op.replaceFields !== 'boolean')) fail('forbidden', 'full field replacement is an explicit human action');
        if (actor === 'secretary' && p.archived !== undefined && !review) fail('approval', 'archiving an object requires approval');
        if (p.protected !== undefined && actor !== 'user') fail('forbidden', 'only user changes protection');
        if (p.evidence !== undefined) evidence(p.evidence, s);
        if (actor === 'secretary' && !p.evidence?.length) fail('invalid', 'secretary updates require evidence');
        s.objects[o.id] = stamp({ ...o, ...p, evidence: p.evidence === undefined ? o.evidence : currentEvidence(o.evidence, p.evidence, op.change), fields: op.replaceFields ? p.fields ?? {} : { ...o.fields, ...p.fields }, protected: actor === 'user' ? p.protected ?? true : o.protected }); break;
      }
      case 'relation.put': {
        const r = op.relation; safeId(r?.id);
        if (actor === 'secretary' && has(s.relations, r.id) && !review) fail('approval', 'changing a relationship requires approval');
        if (actor === 'secretary' && !r.evidence?.length) fail('invalid', 'secretary relations require evidence');
        s.relations[r.id] = stamp({ id: r.id, from: r.from, to: r.to, kind: r.kind, basis: r.basis, evidence: currentEvidence(s.relations[r.id]?.evidence, r.evidence ?? [], op.change) }); break;
      }
      case 'object.remove': {
        if (actor !== 'user') fail('forbidden', 'object removal is user-owned');
        own(s.objects, op.id, 'object');
        if (Object.values(s.placements).some(p => p.objectId === op.id) || Object.values(s.relations).some(r => r.from === op.id || r.to === op.id) || Object.values(s.proposals).some(p => p.status === 'pending')) fail('referenced', 'remove object references and resolve pending proposals first');
        delete s.objects[op.id]; break;
      }
      case 'relation.remove': {
        if (actor !== 'user') fail('approval', 'removal requires approval');
        own(s.relations, op.id, 'relation'); delete s.relations[op.id]; break;
      }
      case 'placement.put': {
        const p = op.placement; safeId(p?.id);
        const previous = s.placements[p.id];
        if (!previous && p.objectId && Object.values(s.placements).some(row => row.objectId === p.objectId && row.sourceId !== p.sourceId)) text(p.basis, 'cross-session reference basis', 3000);
        if (actor === 'secretary' && previous && !review) fail('approval', 'reorganizing an existing placement requires approval');
        if (p.label !== undefined && (typeof p.label !== 'string' || p.label.length > 400)) fail('invalid', 'invalid placement label');
        if (p.basis != null) text(p.basis, 'reference basis', 3000);
        const normalized = { id: p.id, sourceId: p.sourceId, parentId: p.parentId || null, objectId: p.objectId || null, label: p.label ?? '', basis: p.basis ?? previous?.basis ?? null, order: p.order ?? 0, collapsed: p.collapsed ?? false, position: p.position ?? null };
        if (previous && previous.sourceId !== p.sourceId) fail('invalid', 'cannot move placement to another session');
        if (!Number.isFinite(normalized.order) || typeof normalized.collapsed !== 'boolean') fail('invalid', 'invalid placement settings');
        if (normalized.position && (!Number.isFinite(normalized.position.x) || !Number.isFinite(normalized.position.y))) fail('invalid', 'invalid coordinates');
        s.placements[p.id] = stamp(normalized); break;
      }
      case 'placement.remove': {
        if (actor !== 'user') fail('approval', 'removing an entry requires approval');
        own(s.placements, op.id, 'placement');
        if (Object.values(s.placements).some(p => p.parentId === op.id)) fail('children', 'move or remove child entries first');
        delete s.placements[op.id]; break;
      }
      case 'proposal.put': {
        if (actor !== 'system') fail('forbidden', 'proposal storage is system-owned');
        const p = op.proposal; safeId(p?.id);
        if (has(s.proposals, p.id)) fail('exists', 'proposal already exists');
        s.proposals[p.id] = { ...p, createdAt: now(), status: 'pending' }; break;
      }
      case 'proposal.resolve': {
        if (actor !== 'user') fail('forbidden', 'only user resolves proposals');
        const p = own(s.proposals, op.id, 'proposal');
        if (p.status !== 'pending') fail('conflict', 'proposal already resolved');
        if (!['accepted', 'rejected'].includes(op.status)) fail('invalid', 'invalid decision');
        s.proposals[op.id] = { ...p, status: op.status, resolvedAt: now() };
        if (op.status === 'rejected') {
          const source = own(s.sources, p.sourceId, 'source');
          s.sources[p.sourceId] = stamp({ ...source, tracking: false, status: 'paused', error: null });
        }
        break;
      }
      default: fail('invalid', `unknown operation ${op.type}`);
    }
  }
  validateBatch({ operations }, base = this.read()) {
    const segments = segmentOperations(operations);
    const copy = structuredClone(base), allowed = new Set(['object.create', 'object.update', 'relation.put', 'placement.put']);
    const placements = new Map(), relations = new Map();
    let index = 0;
    for (const segment of segments) for (const op of segment) {
      index++;
      if (!allowed.has(op.type)) fail('forbidden', 'secretary operation denied', diagnostic('operation-denied', index));
      try { safeJson(op, 1); } catch (error) { error.details = diagnostic('kit-json', index); throw error; }
      try { this.apply(copy, op, 'secretary', true); }
      catch (error) { error.details = diagnostic(kitOperationRule(error, op), index); throw error; }
      if (op.type === 'placement.put') placements.set(op.placement.id, index);
      if (op.type === 'relation.put') relations.set(op.relation.id, index);
    }
    try { validate(copy, (kind, id) => (kind === 'placement' ? placements : relations).get(id)); }
    catch (error) { error.details ??= diagnostic('kit-graph'); throw error; }
  }
  applyBatch({ sourceId, cursor, fingerprint, expectedRevision, requestId, operations, summary, proposalId }) {
    // Model-selected operations and the host-selected checkpoint share one transaction.
    const allowed = new Set(['object.create', 'object.update', 'relation.put', 'placement.put']);
    for (const op of operations) if (!allowed.has(op.type)) fail('forbidden', `secretary operation denied: ${op.type}`);
    const actor = proposalId ? 'user' : 'secretary';
    const commands = [...operations, ...(proposalId ? [{ type: 'proposal.resolve', id: proposalId, status: 'accepted' }] : [])];
    if (!commands.length) commands.push({ type: 'batch.skip' });
    return this.commit({ requestId, expectedRevision, actor, summary, operations: commands }, { type: 'source.update', id: sourceId, patch: { cursor, fingerprint, status: 'idle', error: null } });
  }
}
