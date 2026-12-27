import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, appendFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { zstdCompressSync } from 'node:zlib';
import { importCoverageOf } from '../src/history-format.mjs';
import { inspectHistory } from '../src/source-history.mjs';
import { fixture, headerLine, physical, provenance, source, user } from './history-index-fixture.mjs';

const manifest = (change = () => {}) => {
  const event = structuredClone(provenance);
  change(event.data.coverage, event.data);
  return event;
};
const range = (start, end = start) => ({ start, end });

test('imported title remains discoverable on a cold compressed session without indexing it', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-title-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const { file, ctx, sources } = fixture(dir, true);
  const title = '研究会话的实际标题';
  const titleEvent = { type: 'session/title', seq: 2, time: 102, data: { title, source: { kind: 'user' }, messageSeqs: [] } };
  await writeFile(file, zstdCompressSync(headerLine + physical(provenance) + physical(user(1, 'fixture')) + physical(titleEvent)));
  const id = source.locator;
  ctx.workspaceRegistry = { list: () => [{ id: 'workspace', title: '目标工作区', path: dir, sessionIds: [id, 'native-session'] }] };
  ctx.sessionController = { list: async () => ({ items: [id, 'native-session', 'imported-detached'].map(sessionId => ({ sessionId, formatStatus: 'current' })) }) };
  const choices = await sources.list();
  assert.deepEqual(choices.map(s => [s.id, s.title, s.workspace.title]), [[id, title, '目标工作区']]);
  assert.equal(sources.coverage(source).phase, 'unindexed');
});

test('coverage requires importer provenance and a complete consistent partition of observed turns', () => {
  assert.equal(importCoverageOf(user(0, 'ordinary DSH')), null);
  assert.equal(importCoverageOf({ ...provenance, seq: 1 }), null);
  const valid = importCoverageOf(provenance);
  assert.equal(valid.importedSpan, 'partial');
  assert.deepEqual(valid.retainedRanges, [range(3, 5)]);
  assert.deepEqual(valid.omittedRanges, [range(1, 2)]);
  for (const change of [
    (c, d) => delete d.coverage,
    c => { c.version = 2; }, c => { delete c.source; },
    c => { c.source.agent = 'other'; }, c => { c.source.sessionId = 'other'; },
    c => { c.source.hash = 'b'.repeat(64); }, c => { c.mode = 'full-fidelity'; },
    c => { c.originalCompleteness = 'complete'; }, c => { c.status = 'finished'; },
    c => { c.retainedRanges = [range(2, 4)]; }, c => { c.omittedRanges = [range(1)]; },
    c => { c.retainedRanges = [range(4, 6)]; }, c => { c.retainedRanges = [range(4, 5), range(3)]; },
    c => { c.importedSpan = 'all-observed'; }, (c, d) => { d.retainedTurns = 1; },
    (c, d) => { c.mode = d.mode = 'full-fidelity'; },
  ]) {
    const event = manifest(change), p = importCoverageOf(event);
    assert.equal(p.importedSpan, 'unknown', change.toString());
    assert.equal(p.observedTurns, null);
    assert.equal(p.retainedRanges, null); assert.equal(p.omittedRanges, null);
    assert.equal(p.retainedTurns, event.data.retainedTurns); assert.equal(p.droppedTurns, 2);
    assert.equal(p.originalCompleteness, 'unknown'); assert.equal(p.status, 'unknown');
  }
  for (const turns of [0, 1]) {
    const p = importCoverageOf(manifest((c, d) => {
      c.mode = d.mode = 'full-fidelity'; c.observedTurns = d.retainedTurns = turns; d.droppedTurns = 0;
      c.retainedRanges = turns ? [range(1)] : []; c.omittedRanges = [];
      c.importedSpan = turns ? 'all-observed' : 'unknown';
    }));
    assert.equal(p.observedTurns, turns); assert.equal(p.originalCompleteness, 'unknown');
  }
});

test('validates the complete manifest before sampling its ranges for the model or UI', () => {
  const event = manifest((c, d) => {
    c.observedTurns = 600; d.retainedTurns = d.droppedTurns = 300;
    c.retainedRanges = Array.from({ length: 300 }, (_, n) => range(2 * n + 1));
    c.omittedRanges = Array.from({ length: 300 }, (_, n) => range(2 * n + 2));
  });
  const p = importCoverageOf(event);
  assert.equal(p.rangesTruncated, true); assert.equal(p.retainedRanges.length, 32); assert.equal(p.retainedTurns, 300);
  event.data.coverage.retainedRanges[298] = range(598);
  assert.equal(importCoverageOf(event).importedSpan, 'unknown');
});

test('batch and display share index metadata; local inspection and retry retain the checkpoint', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-coverage-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const { file, sources, io } = fixture(dir);
  const event = manifest(c => { c.omittedRanges = [range(2, 3)]; });
  const initial = headerLine + physical(event) + physical(user(1, 'fixture'));
  await writeFile(file, initial);
  assert.equal(sources.coverage(source).importCoverage, null);
  assert.equal(io.metadataCalls, 0);
  const batch = await sources.batch(source);
  const checkpoint = Object.freeze({ ...source, cursor: batch.to, fingerprint: batch.fingerprint });
  assert.deepEqual(batch.importCoverage, importCoverageOf(event));
  assert.deepEqual(sources.coverage(checkpoint).importCoverage, batch.importCoverage);
  const warm = fixture(dir).sources;
  assert.deepEqual(warm.coverage(checkpoint).importCoverage, batch.importCoverage);
  const info = await inspectHistory(warm, checkpoint);
  assert.equal(info.firstEventAt, 1); assert.equal(info.lastEventAt, 101); assert.equal(info.cursor, 1);
  assert.equal(warm.index.io.projectionRows, 2); assert.equal(warm.index.io.scanBytes, 0);
  await appendFile(file, '{');
  await assert.rejects(inspectHistory(warm, checkpoint), { code: 'source-changed' });
  assert.equal(warm.coverage(checkpoint).processedEvents, 2);
  await writeFile(file, initial + physical(user(2, 'repair')));
  const retried = await inspectHistory(warm, checkpoint);
  assert.equal(retried.cursor, 1); assert.equal(retried.totalEvents, 3); assert.equal(retried.lastEventAt, 102);
  assert.equal(warm.coverage(checkpoint).remainingEvents, 1);
});
