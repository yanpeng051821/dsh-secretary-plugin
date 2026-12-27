import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, chmodSync, existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { CognitiveStore, fail } from './store.mjs';
import { sessionSources } from './model.mjs';

export function requirePrimary(sources) {
  if (!Array.isArray(sources) || sources.length !== 1 || sources[0]?.kind !== 'dsh' || sources[0].parentSourceId != null ||
    typeof sources[0].locator !== 'string' || !sources[0].locator.trim()) fail('invalid', '请选择一个 DSH 主会话。外部转录请先导入 DSH。');
  return sources[0];
}

function openCatalogStore(path) {
  const store = new CognitiveStore(path);
  // Legacy catalog entries retain their roots, but cannot gain another one.
  store.singlePrimary = true;
  return store;
}

export class SecretaryCatalog {
  constructor(directory) {
    this.directory = directory;
    this.stores = new Map();
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    const path = join(directory, 'secretaries.sqlite');
    this.db = new DatabaseSync(path);
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS secretaries (id TEXT PRIMARY KEY, created_at TEXT NOT NULL, request_id TEXT UNIQUE, fingerprint TEXT);
      CREATE TABLE IF NOT EXISTS catalog_meta (key TEXT PRIMARY KEY, value TEXT);`);
    for (const suffix of ['', '-wal', '-shm']) if (existsSync(path + suffix)) chmodSync(path + suffix, 0o600);
    // Adopt the original database in place, once. Its commits and evidence stay intact.
    if (!this.db.prepare('SELECT 1 FROM catalog_meta WHERE key=?').get('legacy-checked')) {
      if (existsSync(join(directory, 'cognition.sqlite'))) {
        const store = openCatalogStore(join(directory, 'cognition.sqlite'));
        const state = store.read();
        if (state.revision || Object.keys(state.sources).length) {
          this.db.prepare('INSERT OR IGNORE INTO secretaries VALUES (?,?,NULL,NULL)').run('legacy', new Date().toISOString());
          this.stores.set('legacy', store);
        } else store.close();
      }
      this.db.prepare('INSERT INTO catalog_meta VALUES (?,?)').run('legacy-checked', '1');
    }
  }
  path(id) { return id === 'legacy' ? join(this.directory, 'cognition.sqlite') : join(this.directory, 'spaces', id, 'cognition.sqlite'); }
  get(id) {
    const row = typeof id === 'string' && this.db.prepare('SELECT * FROM secretaries WHERE id=?').get(id);
    if (!row) fail('missing', '秘书不存在，请返回秘书列表');
    if (!this.stores.has(id)) this.stores.set(id, openCatalogStore(this.path(id)));
    return { id, createdAt: row.created_at, store: this.stores.get(id) };
  }
  summary(id, snapshot) {
    const { store, createdAt } = this.get(id), state = snapshot??store.read();
    const latest = store.db.prepare('SELECT at FROM commits ORDER BY revision DESC LIMIT 1').get();
    const sources = sessionSources(state);
    return { id, name: state.profile?.name ?? '长稳测试秘书', description: state.profile?.description ?? '长稳任务、运行记录与历史认识', createdAt, updatedAt: latest?.at ?? createdAt, revision: state.revision,
      objects: Object.keys(state.objects).length, relations: Object.keys(state.relations).length, sources: sources.map(s => ({ id: s.id, title: s.title, kind: s.kind, status: s.status, tracking: s.tracking })),
      pending: Object.values(state.proposals).filter(p => p.status === 'pending').length,
      provider: state.settings.provider, model: state.settings.model, consent: state.settings.consent, automatic: state.settings.automatic,
      startMode: state.settings.startMode ?? null, autoStart: state.settings.autoStart ?? false };
  }
  list() { return this.db.prepare('SELECT id FROM secretaries ORDER BY created_at DESC, id').all().map(r => this.summary(r.id)); }
  create({ name, description = '', settings = {}, sources = [], requestId = randomUUID() }) {
    if (typeof name !== 'string' || !name.trim() || name.length > 100) fail('invalid', '请填写秘书名称（最多100字）');
    if (typeof requestId !== 'string' || !requestId || requestId.length > 200) fail('invalid', 'invalid request id');
    if (!Array.isArray(sources) || sources.length > 100) fail('invalid', 'invalid sources');
    const fingerprint = createHash('sha256').update(JSON.stringify({ name, description, settings, sources })).digest('hex');
    const previous = this.db.prepare('SELECT id,fingerprint FROM secretaries WHERE request_id=?').get(requestId);
    if (previous) {
      if (previous.fingerprint !== fingerprint) fail('idempotency', 'request id reused for different secretary');
      return this.summary(previous.id);
    }
    const primary = requirePrimary(sources);
    const id = randomUUID(), path = this.path(id), store = openCatalogStore(path);
    try {
      store.commit({ expectedRevision: 0, summary: '创建秘书与关联会话', operations: [
        { type: 'profile.update', patch: { name, description } },
        { type: 'settings.update', patch: { ...settings, consent: false, automatic: false, startMode: settings.startMode ?? 'incremental', autoStart: settings.autoStart ?? false } },
        { type: 'source.add', source: primary, primary: true },
      ] });
      this.db.prepare('INSERT INTO secretaries VALUES (?,?,?,?)').run(id, new Date().toISOString(), requestId, fingerprint);
      this.stores.set(id, store);
      return this.summary(id);
    } catch (error) { store.close(); rmSync(join(this.directory, 'spaces', id), { recursive: true, force: true }); throw error; }
  }
  close() { for (const store of this.stores.values()) store.close(); this.stores.clear(); this.db.close(); }
}
