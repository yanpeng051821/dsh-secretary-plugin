import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Sources } from '../src/sources.mjs';
import { inspectHistory } from '../src/source-history.mjs';

// Optional integration check across independent plugin checkouts; no DSH writes.
if (!process.argv[2]) throw new Error('Usage: node scripts/check-import-coverage.mjs <session-importer checkout>');
const { compileToDshV4 } = await import(pathToFileURL(resolve(process.argv[2], 'src/compiler/dsh-v4.ts')));
const dir = await mkdtemp(join(tmpdir(), 'secretary-import-coverage-'));
try {
  const time = Date.UTC(2026, 0, 1);
  const turns = Array.from({ length: 8 }, (_, index) => ({
    index, timestamp: time + 1000 * index, userText: `Turn ${index + 1}: ${'synthetic evidence '.repeat(48)}`,
    steps: [{ assistantText: 'A synthetic observation.', toolCalls: [], droppedThinkingCount: 0 }],
  }));
  const input = { title: 'Fixture', sourceAgent: 'codex', sourceHash: 'a'.repeat(64), sourcePath: '/test/source.jsonl',
    sourceSessionId: 'synthetic-codex', createdAt: time, updatedAt: time + 7000, turns, warnings: [], compactions: [],
    changedFiles: [], droppedThinkingCount: 0, droppedSystemInjections: 0 };
  for (const mode of ['resume-lite', 'full-fidelity']) {
    const id = `synthetic-${mode}`;
    const { header, events, manifest } = compileToDshV4(input, { sessionId: id, cwd: dir, mode, budget: { maxTokens: 256 } });
    const path = join(dir, `${id}.jsonl`);
    await writeFile(path, [{ type: 'session', ...header }, ...events].map(r => JSON.stringify(r)).join('\n') + '\n', { mode: 0o600 });
    const sources = new Sources({ sessionPersistence: { stat: async () => ({ location: { kind: 'jsonl', path } }) } }, [], { indexDirectory: dir });
    const source = { id, locator: id, kind: 'dsh', cursor: -1 };
    const batch = await sources.batch(source, 1);
    assert.equal(batch.importCoverage.mode, mode);
    assert.equal(batch.importCoverage.importedSpan, mode === 'resume-lite' ? 'partial' : 'all-observed');
    assert.equal(batch.importCoverage.originalCompleteness, 'unknown');
    assert.deepEqual(batch.importCoverage.retainedRanges, manifest.coverage.retainedRanges);
    assert.deepEqual(batch.importCoverage.omittedRanges, manifest.coverage.omittedRanges);
    assert.equal(sources.coverage(source).processedEvents, 0);
    assert.equal((await inspectHistory(sources, source)).totalEvents, events.length);
    console.log(`${mode}: observed ${turns.length}, retained ${manifest.retainedTurns}, omitted ${manifest.droppedTurns}, processed by secretary 0`);
  }
} finally { await rm(dir, { recursive: true, force: true }); }
