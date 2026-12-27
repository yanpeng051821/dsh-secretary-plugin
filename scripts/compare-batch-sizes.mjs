import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Sources } from '../src/sources.mjs';
import { hierarchicalBatch } from '../src/hierarchical-context.mjs';

// Local-only planning comparison; no secretary store, model client or live DSH connection.
const [file, id, start = '0'] = process.argv.slice(2);
if (!file || !id || !/^\d+$/.test(start)) throw Error('Usage: node scripts/compare-batch-sizes.mjs <DSH JSONL[.zstd]> <session-id> [first-seq]');
const directory = await mkdtemp(join(tmpdir(), 'secretary-size-'));
try {
  const source = { kind: 'dsh', locator: id, id, cursor: -1 };
  const sources = new Sources({ sessionPersistence: { stat: () => ({ location: { kind: 'jsonl', path: resolve(file) } }) } }, [], { indexDirectory: directory });
  await sources.index.withSource(source, view => {
    const first = Number(start);
    assert.ok(first < view.count);
    const expected = [];
    for (let seq = first; seq < view.count; seq++) if (view.get(seq).message?.role === 'user') expected.push(seq);
    for (const cap of [4, 8, 16, 24]) {
      const sizes = [], userCounts = [], seen = [];
      for (let cursor = first - 1; cursor < view.count - 1;) {
        const batch = sources.select({ ...source, cursor }, cap, view), projected = hierarchicalBatch(batch);
        const users = projected.skeleton.users.map(row => row.seq);
        seen.push(...users); userCounts.push(users.length); sizes.push(JSON.stringify(projected).length);
        assert.ok(batch.to > cursor); cursor = batch.to;
      }
      assert.deepEqual(seen, expected);
      sizes.sort((a, b) => a - b);
      console.log(JSON.stringify({ cap, first, events: view.count - first, users: seen.length, batches: sizes.length,
        noUser: userCounts.filter(n => !n).length, peakUsers: Math.max(...userCounts), p95BatchChars: sizes[Math.ceil(sizes.length * .95) - 1] }));
    }
  });
} finally { await rm(directory, { recursive: true, force: true }); }
