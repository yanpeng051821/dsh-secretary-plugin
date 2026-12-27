import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { appendFile, mkdtemp, open, rm, stat, truncate } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { zstdCompressSync, constants } from 'node:zlib';
import { digest } from '../src/sources.mjs';
import { CognitiveStore } from '../src/store.mjs';
import { SecretaryRunner } from '../src/runner.mjs';
import { fixture, source, headerLine, user, physical, provenance } from './history-index-fixture.mjs';

const zip = s => zstdCompressSync(s, { params: { [constants.ZSTD_c_checksumFlag]: 1 } });
const stateFile = dir => join(dir, 'state.sqlite');
const changes = { summary: 'synthetic no-op', operations: [] };
const report = (sources, io) => ({ ...sources.index.io, ...io });
const bad = { code: 'source-changed' };

async function child(dir, phase) {
  const { sources, io } = fixture(dir, true), store = new CognitiveStore(stateFile(dir));
  const seen = [];
  const runner = new SecretaryRunner(store, sources, async ({ batch, readEvidence, validateDraft }) => {
    seen.push([batch.from, batch.to]);
    const ref = await readEvidence(batch.skeleton.users[0].seq);
    assert.equal(ref.provenance.sessionId, source.locator);
    assert.ok(ref.text.startsWith('generated-'));
    assert.equal(ref.role, 'user');
    validateDraft(changes); return changes;
  });
  try {
    if (phase === 'build') store.commit({ expectedRevision: 0, operations: [
      { type: 'source.add', source: { ...source, title: 'generated' } },
      { type: 'settings.update', patch: { consent: true, batchSize: 3, provider: 'stub', model: 'stub' } },
    ] });
    if (phase === 'build') {
      const job = await runner.startHistory(source.id);
      assert.ok(job.target.cursor > 3);
    }
    if (phase === 'reject') {
      await assert.rejects(runner.process(source.id), bad);
      assert.equal(seen.length, 0);
    } else {
      assert.equal((await runner.process(source.id)).status, 'committed');
      if (phase === 'restart') {
        while (runner.coverage().s.historyJob.status !== 'completed') await runner.process(source.id);
        assert.equal(store.historyBatches(runner.historyJob(store.read().sources.s).id).length, 20);
      }
      const ref = await sources.evidence(store.read().sources.s, 0);
      assert.equal(ref.provenance.eventHash, digest(provenance));
    }
    return { pid: process.pid, seen, cursor: store.read().sources.s.cursor, coverage: runner.coverage().s, ...report(sources, io) };
  } finally { await runner.dispose(); store.close(); }
}
if (process.argv[2] === '--fixture-child') {
  console.log(JSON.stringify(await child(process.argv[3], process.argv[4])));
} else test('200+ MiB actual Zstandard file: fresh-process restart, append, provenance and middle rewrite plus growth', { timeout: 180000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-index-physical-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const { file, sources } = fixture(dir, true), writer = await open(file, 'w');
  let count = 1, size = 0, replaceAt, alternate;
  const add = async b => { await writer.writeFile(b); size += b.length; };
  try {
    await add(zip(headerLine)); await add(zip(physical(provenance)));
    // 1-MiB independent high-entropy payloads make the *physical* file large.
    while (size < 201 * 1024 * 1024) {
      const text = `generated-${count}:` + randomBytes(1024 * 1024).toString('base64');
      let frame = zip(physical(user(count, text)));
      if (count === 100) {
        replaceAt = size;
        const sizes = new Map();
        for (let i = 0; i < 100; i++) {
          const candidate = zip(physical(user(count, `generated-middle-${i.toString().padStart(3, '0')}`)));
          if (sizes.has(candidate.length)) { frame = sizes.get(candidate.length); alternate = candidate; break; }
          sizes.set(candidate.length, candidate);
        }
        assert.ok(alternate, 'equal-size checksummed replacement');
      }
      await add(frame); count++;
    }
  } finally { await writer.close(); }
  const run = phase => {
    const result = spawnSync(process.execPath, [import.meta.filename, '--fixture-child', dir, phase], { encoding: 'utf8', timeout: 100000 });
    assert.equal(result.status, 0, result.stderr || result.error?.message);
    return JSON.parse(result.stdout.trim());
  };
  const build = run('build');
  assert.equal(build.scanBytes, size); assert.equal(build.verifyBytes, 0); assert.deepEqual(build.seen, [[0, 3]]);
  const resume = run('restart');
  assert.notEqual(resume.pid, build.pid); assert.equal(resume.seen[0][0], 4);
  assert.equal(resume.cursor, count - 1); assert.equal(resume.coverage.remainingEvents, 0);
  assert.equal(resume.scanBytes + resume.verifyBytes, 0); assert.equal(resume.decodedRows, 0);
  assert.equal(resume.metadataBytes, resume.metadataCalls * 8192);
  assert.equal(resume.coverage.importCoverage.importedSpan, 'partial');
  assert.equal(resume.coverage.importCoverage.originalCompleteness, 'unknown');
  const tail = zip(physical(user(count, 'generated-append')));
  await appendFile(file, tail);
  const append = run('append');
  assert.equal(append.verifyBytes, size); assert.equal(append.scanBytes, tail.length);
  assert.equal(append.decodedRows, 1); assert.deepEqual(append.seen, [[count, count]]);
  const fd = await open(file, 'r+');
  try { assert.equal((await fd.write(alternate, 0, alternate.length, replaceAt)).bytesWritten, alternate.length); } finally { await fd.close(); }
  await appendFile(file, zip(physical(user(count + 1, 'generated-growth-after-edit'))));
  const rewrite = run('reject');
  assert.equal(rewrite.cursor, count); assert.equal(rewrite.verifyBytes, size + tail.length);
  assert.equal(rewrite.scanBytes, (await stat(file)).size);
  await truncate(file, replaceAt);
  const truncated = run('reject'); assert.equal(truncated.cursor, count);
  assert.equal(truncated.scanBytes, replaceAt); assert.equal(truncated.verifyBytes, 0);
  const summary = r => ({ scanBytes: r.scanBytes, verifyBytes: r.verifyBytes, headerBytes: r.metadataBytes,
    projectionBytes: r.projectionBytes, decodedRows: r.decodedRows, batches: r.seen.length });
  t.diagnostic(JSON.stringify({ physicalBytes: size, events: count, indexBytes: (await stat(sources.index.path(source.locator))).size,
    build: summary(build), restart: summary(resume), append: summary(append), rewrite: summary(rewrite), truncate: summary(truncated) }));
});
