import { createHash } from 'node:crypto';
import { mkdirSync, existsSync, openSync, closeSync } from 'node:fs';
import { open, stat } from 'node:fs/promises';
import { join, isAbsolute } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createZstdDecompress } from 'node:zlib';
import { decodeEvent, decodeHeader, importCoverageOf, importContextProjectionOf } from './history-format.mjs';
import { fail } from './store.mjs';

const sha = () => createHash('sha256');
const hash = value => sha().update(value).digest('hex');
// Operational limits: 32 MiB per uncompressed JSON record (before LF), not
// per file/frame. An oversized tool result rejects the entire indexing update;
// a reader never skips it, edits the DSH artifact, or advances the checkpoint.
// Zstd append offsets are physical EOFs of previously completed frame streams.
// A new append must decode as complete frames with newline-terminated records.
// No speculative recovery from a torn frame or DSH generation migration here.
const CHUNK = 256 * 1024, MAX_LINE = 32 * 1024 * 1024;
const locks = new Map();
const stamp = s => [s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs].join(':');
const changed = () => fail('source-changed', 'DSH history changed or was truncated; checkpoint retained');
const damaged = () => fail('index-corrupt', 'local DSH index failed integrity checks; remove its cache file to rebuild');
const fp = chain => `dsh-v1:${chain}`;
const EMPTY = hash('dsh-history-v1');
const PROJECTION_VERSION = 6;
const metrics = () => ({ scanBytes: 0, verifyBytes: 0, readCalls: 0, decodedRows: 0, projectionBytes: 0, projectionRows: 0, statCalls: 0 });

async function exclusive(key, task) {
  const prior = locks.get(key) ?? Promise.resolve();
  const operation = prior.catch(() => {}).then(task);
  locks.set(key, operation);
  try { return await operation; } finally { if (locks.get(key) === operation) locks.delete(key); }
}

function meta(db) {
  const row = db.prepare('SELECT value, checksum FROM meta WHERE id=1').get();
  if (!row) return null;
  if (hash(row.value) !== row.checksum) damaged();
  return JSON.parse(row.value);
}

// For both encodings, allocations are bounded by one physical read, one codec
// output chunk and one event (not by file size or Zstandard frame size).
async function* chunks(file, start, end, hasher, io, counter, report, signal) {
  for (let pos = start; pos < end;) {
    signal?.throwIfAborted();
    const buf = Buffer.allocUnsafe(Math.min(CHUNK, end - pos));
    const { bytesRead } = await file.read(buf, 0, buf.length, pos);
    io.readCalls++; io[counter] += bytesRead;
    if (!bytesRead) changed();
    const bytes = buf.subarray(0, bytesRead);
    pos += bytesRead; hasher.update(bytes); report(pos);
    yield bytes;
  }
}

async function scan(bytes, compressed, visit, signal, maxBytes = Infinity) {
  let parts = [], length = 0, scanned = 0;
  const consume = async output => {
    for await (const buf of output) {
      signal?.throwIfAborted();
      for (let at = 0; at < buf.length;) {
        const nl = buf.indexOf(10, at), end = nl < 0 ? buf.length : nl;
        const part = buf.subarray(at, end);
        length += part.length;
        scanned += part.length + (nl < 0 ? 0 : 1);
        if (scanned > maxBytes) fail('too-large', 'DSH read budget exceeded');
        if (length > MAX_LINE) fail('too-large', 'one DSH event exceeds the 32 MiB reader limit; checkpoint retained');
        if (nl < 0) { parts.push(part); break; }
        const line = parts.length ? Buffer.concat([...parts, part], length) : part;
        if (visit(JSON.parse(line.toString('utf8'))) === false) return;
        parts = []; length = 0; at = nl + 1;
      }
    }
    if (length) fail('source-changed', 'incomplete DSH JSONL record; retry after the writer finishes');
  };
  try {
    if (compressed) await pipeline(Readable.from(bytes, { objectMode: false }), createZstdDecompress(), consume, { signal });
    else await consume(bytes);
  } catch (error) {
    if (signal?.aborted || ['too-large', 'configuration', 'source-changed'].includes(error.code) || error.code?.startsWith('ERR_SQLITE')) throw error;
    fail('source-changed', 'invalid or incomplete DSH history; checkpoint retained');
  }
}

export async function readImportedTitle(snapshot) {
  const location = snapshot?.location, maxBytes = 1024 * 1024;
  if (location?.kind !== 'jsonl' || !isAbsolute(location.path) || !/\.jsonl(?:\.zstd)?$/.test(location.path)) return;
  let file, title;
  try {
    file = await open(location.path, 'r');
    const stat = await file.stat();
    if (!stat.isFile()) return;
    const bytes = chunks(file, 0, Math.min(stat.size, maxBytes), sha(), metrics(), 'scanBytes', () => {});
    let count = 0;
    await scan(bytes, location.path.endsWith('.zstd'), row => {
      if (count++ === 0) { decodeHeader(row, snapshot.header.id); return; }
      if (row.type === 'session/title' && typeof row.data?.title === 'string') { title = row.data.title; return false; }
      if (count > 64) return false;
    }, undefined, maxBytes);
  } catch { /* A bounded listing read may end in a partial line or frame. */ }
  finally { await file?.close(); }
  return title;
}

export class HistoryIndex {
  constructor(ctx, directory, project) {
    this.ctx = ctx; this.directory = directory; this.project = project;
    this.io = metrics(); this.progress = new Map();
  }
  path(id) { return join(this.directory, `${hash(id)}.v1.sqlite`); }

  coverage(source) {
    let value = this.progress.get(source.locator);
    if (!value && existsSync(this.path(source.locator))) {
      let db;
      try {
        db = new DatabaseSync(this.path(source.locator), { readOnly: true });
        const m = meta(db);
        if (m) value = { phase: 'indexed', indexedBytes: m.size, totalBytes: m.size, totalEvents: m.count, importCoverage: m.importCoverage };
      } catch { value = { phase: 'error', indexedBytes: 0, totalBytes: null, totalEvents: null }; }
      finally { db?.close(); }
      if (value) this.progress.set(source.locator, value);
    }
    return value ?? { phase: 'unindexed', indexedBytes: 0, totalBytes: null, totalEvents: null };
  }

  // Only bounded, redacted projections (still private data) enter the cache.
  // A SQLite transaction publishes rows and file identity together, or neither.
  async withSource(source, operation, { signal, checkpoint = source, target } = {}) {
    const id = source.locator, path = this.path(id);
    return exclusive(path, async () => {
      signal?.throwIfAborted();
      if (id.startsWith('cognitive-secretary-')) fail('forbidden', 'cannot observe secretary sessions');
      const live = this.ctx.sessions?.get(id);
      if (live) await this.ctx.sessions.flush(live);
      this.io.statCalls++;
      const snapshot = await this.ctx.sessionPersistence.stat(id, { signal });
      if (!snapshot) fail('source-changed', 'DSH source no longer exists; checkpoint retained');
      const location = snapshot.location;
      if (!location && !snapshot.sizeBytes && snapshot.header?.id === id && !snapshot.formatStatus && snapshot.eventCount === undefined) {
        if (checkpoint.cursor >= 0 || target?.cursor >= 0) changed();
        // The installed JSONL backend exposes pending sessions without a location.
        if (this.ctx.sessionPersistence.name !== 'session-persistence-jsonl') fail('unsupported', 'DSH backend lacks an indexed artifact');
        this.progress.set(id, { phase: 'indexed', indexedBytes: 0, totalBytes: 0, totalEvents: 0 });
        return operation({ count: 0 });
      }
      if (snapshot.formatStatus === 'migration-required' || location?.kind !== 'jsonl'
        || !isAbsolute(location.path) || !/\.jsonl(?:\.zstd)?$/.test(location.path)) fail('unsupported', 'history indexing requires a materialized current DSH JSONL generation');
      mkdirSync(this.directory, { recursive: true, mode: 0o700 });
      if (!existsSync(path)) closeSync(openSync(path, 'a', 0o600));
      const db = new DatabaseSync(path);
      try {
        db.exec(`PRAGMA busy_timeout=1000;
          CREATE TABLE IF NOT EXISTS meta(id INTEGER PRIMARY KEY, value TEXT NOT NULL, checksum TEXT NOT NULL);
          CREATE TABLE IF NOT EXISTS events(seq INTEGER PRIMARY KEY, chain TEXT NOT NULL, legacy TEXT,
            payload TEXT NOT NULL, checksum TEXT NOT NULL, seal TEXT NOT NULL);
          CREATE TABLE IF NOT EXISTS tool_calls(call_key TEXT NOT NULL, seq INTEGER NOT NULL, PRIMARY KEY(call_key, seq));
          CREATE TABLE IF NOT EXISTS user_parts(seq INTEGER NOT NULL, part INTEGER NOT NULL, text TEXT NOT NULL, PRIMARY KEY(seq, part));`);
        const file = await open(location.path, 'r');
        try {
          db.exec('BEGIN IMMEDIATE');
          const before = await file.stat({ bigint: true }), old = meta(db);
          const size = Number(before.size);
          if (!before.isFile() || !Number.isSafeInteger(size)) fail('unsupported', 'unsupported DSH artifact');
          const rowAt = db.prepare('SELECT chain, legacy, checksum, seal FROM events WHERE seq=?');
          const entry = seq => {
            const row = rowAt.get(seq);
            if (!row || row.seal !== hash(JSON.stringify([seq, row.chain, row.legacy, row.checksum]))) damaged();
            return row;
          };
          const legacyNeeded = checkpoint.cursor >= 0 && /^[a-f0-9]{64}$/.test(checkpoint.fingerprint) && old
            && (checkpoint.cursor >= old.count || !entry(checkpoint.cursor).legacy);
          const projectionChanged = old?.projectionVersion !== PROJECTION_VERSION;
          let m = old;
          const report = (phase, indexedBytes, totalEvents = null) => this.progress.set(id, { phase, indexedBytes, totalBytes: size, totalEvents, importCoverage: m?.importCoverage });
          if (!old || old.stamp !== stamp(before) || old.path !== location.path || legacyNeeded || projectionChanged) {
            let from = 0, state, physical = sha();
            // Size growth is NOT proof of append. A middle edit followed by an
            // append is indistinguishable by stat or head/tail sampling.
            if (old && size >= old.size && !legacyNeeded && !projectionChanged) {
              for await (const _ of chunks(file, 0, old.size, physical, this.io, 'verifyBytes', pos => report('verifying', pos), signal)) {}
              if (physical.copy().digest('hex') === old.digest) { from = old.size; state = old; }
            }
            if (!state) { db.exec('DELETE FROM events; DELETE FROM tool_calls; DELETE FROM user_parts'); physical = sha(); }
            let count = state?.count ?? 0, chain = state?.chain ?? EMPTY, header = state?.header;
            let importCoverage = state?.importCoverage ?? null;
            let contextProjection = state?.contextProjection ?? null;
            const legacy = state ? null : sha().update('[');
            const put = db.prepare('INSERT INTO events VALUES (?,?,?,?,?,?)');
            const putCall = db.prepare('INSERT INTO tool_calls VALUES (?,?)');
            const putPart = db.prepare('INSERT INTO user_parts VALUES (?,?,?)');
            const body = chunks(file, from, size, physical, this.io, 'scanBytes', pos => report('indexing', pos), signal);
            if (from < size) await scan(body, location.path.endsWith('.zstd'), row => {
              if (!header) { header = decodeHeader(row, id); chain = hash(JSON.stringify(header)); return; }
              const event = decodeEvent(row, count, header), json = JSON.stringify(event);
              if (count === 0) {
                importCoverage = importCoverageOf(event);
                contextProjection = importContextProjectionOf(event);
              }
              chain = sha().update(chain).update(json).digest('hex');
              const digest = legacy?.update(count ? ',' : '').update(json).copy().update(']').digest('hex') ?? null;
              const projection = this.project(event);
              if (contextProjection && count >= contextProjection.startSeq && count <= contextProjection.endSeq) {
                if ((count === contextProjection.startSeq && event.type !== 'turn/start')
                  || (count === contextProjection.endSeq && event.type !== 'turn/end')) changed();
                projection.user = false;
                projection.message = projection.tool = null;
              }
              // Store long human text separately: normal readers need only the bounded preview.
              if (projection.user && projection.fullUserText !== undefined) {
                const text=projection.fullUserText, hashes=[];
                for(let start=0;start<text.length;) {
                  let end=Math.min(start+5000,text.length);
                  if(end<text.length && /[\uD800-\uDBFF]/.test(text[end-1])) end--;
                  const part=text.slice(start,end);
                  putPart.run(count,hashes.length,part); hashes.push(hash(part)); start=end;
                }
                projection.userParts=hashes;
              }
              delete projection.fullUserText;
              if (projection.tool?.type === 'tool-call' && projection.toolKey) putCall.run(projection.toolKey, count);
              projection.evidence.provenance = { sessionId: id, eventHash: hash(json) };
              const payload = JSON.stringify(projection);
              const checksum = hash(payload);
              put.run(count, chain, digest, payload, checksum, hash(JSON.stringify([count, chain, digest, checksum])));
              this.io.decodedRows++; count++;
            }, signal);
            if (!header) changed();
            if (contextProjection && contextProjection.endSeq >= count) changed();
            m = { stamp: stamp(before), path: location.path, header, size, digest: physical.digest('hex'), count, chain, importCoverage, contextProjection, projectionVersion: PROJECTION_VERSION };
            const value = JSON.stringify(m);
            db.prepare('INSERT OR REPLACE INTO meta VALUES (1,?,?)').run(value, hash(value));
          }
          if (stamp(await stat(location.path, { bigint: true })) !== stamp(before)) changed();
          report('indexed', size, m.count);
          const verify = (seq, fingerprint) => {
            if (!Number.isSafeInteger(seq) || seq < -1 || seq >= m.count) changed();
            if (seq === -1) { if (fingerprint != null) changed(); return; }
            const row = entry(seq);
            if (!fingerprint || (fingerprint !== fp(row.chain) && fingerprint !== row.legacy)) changed();
          };
          // Keep the SQLite snapshot until the synchronous lookup finishes.
          // Even a stale caller's checkpoint must not invalidate a good index.
          try {
            verify(checkpoint.cursor ?? -1, checkpoint.fingerprint);
            if (target) verify(target.cursor, target.fingerprint);
            const get = db.prepare('SELECT payload FROM events WHERE seq=?');
            const getPart = db.prepare('SELECT text FROM user_parts WHERE seq=? AND part=?');
            const calls = db.prepare('SELECT seq FROM tool_calls WHERE call_key=? AND seq<? ORDER BY seq LIMIT 2');
            const read = seq => {
              if (seq < 0 || seq >= m.count) fail('missing', 'evidence not found');
              const { payload } = get.get(seq) ?? {};
              if (!payload || hash(payload) !== entry(seq).checksum) damaged();
              this.io.projectionBytes += Buffer.byteLength(payload); this.io.projectionRows++;
              return JSON.parse(payload);
            };
            return operation({
              count: m.count, importCoverage: m.importCoverage, fingerprint: seq => fp(entry(seq).chain),
              get: read,
              userPart: (seq, part, expectedHash) => {
                const row=getPart.get(seq,part);
                if (!row || hash(row.text)!==expectedHash) damaged();
                return row.text;
              },
              priorCall: (key, beforeSeq) => {
                const rows = calls.all(key, beforeSeq);
                if (!rows.length) return { match: 'not-found' };
                if (rows.length > 1) return { match: 'ambiguous' };
                const { toolKey, tool } = read(rows[0].seq);
                if (toolKey !== key || tool?.type !== 'tool-call') damaged();
                return { match: 'matched', callSeq: tool.seq, callTool: tool.tool };
              },
            });
          } finally { db.exec('COMMIT'); }
        } finally {
          if (db.isTransaction) db.exec('ROLLBACK');
          await file.close();
        }
      } catch (error) {
        const p = this.progress.get(id);
        if (p) this.progress.set(id, { ...p, phase: 'error' });
        throw error;
      } finally { db.close(); }
    });
  }
}
