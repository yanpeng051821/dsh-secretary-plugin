import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, appendFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Sources } from '../src/sources.mjs';
import { contextFor, readContext } from '../src/context.mjs';
import { CognitiveStore } from '../src/store.mjs';

test('CodeBuddy append, partial write, secret masking and reasoning exclusion', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'secretary-source-')); t.after(() => rm(dir, { recursive: true }));
  const path = join(dir, 'session.jsonl'), sources = new Sources({});
  await writeFile(path, JSON.stringify({ type: 'user', message: { role: 'user', content: 'Prepare task; password=EXAMPLE_SECRET' } }) + '\n' + JSON.stringify({ type: 'assistant', message: { content: [{ type: 'thinking', thinking: 'HIDDEN_INTERNAL' }] } }) + '\n');
  const source = { id: 's', kind: 'codebuddy', locator: path, cursor: -1 };
  const batch = await sources.batch(source); assert.equal(batch.events.length, 1); assert.ok(!JSON.stringify(batch).includes('EXAMPLE_SECRET')); assert.ok(!JSON.stringify(await sources.evidence(source, 1)).includes('HIDDEN_INTERNAL'));
  source.cursor = batch.to; source.fingerprint = batch.fingerprint;
  await appendFile(path, JSON.stringify({ type: 'user', message: { content: 'Next useful observation' } }) + '\n');
  assert.equal((await sources.batch(source)).from, 2);
  await appendFile(path, '{'); await assert.rejects(sources.batch(source), { code: 'source-changed' });
});
test('progressive context is bounded and retrieves large fields without loss', () => {
  const state = { revision: 4, sources: { s: { id: 's' } }, placements: {}, objects: {}, relations: {} };
  for (let i = 0; i < 160; i++) { state.objects[`o${i}`] = { id: `o${i}`, type: i % 3 ? 'task' : 'event', title: `Task ${i}`, fields: { long: 'x'.repeat(40000), constraint: 'Do not stop original run' }, evidence: [] }; state.placements[`p${i}`] = { id: `p${i}`, sourceId: 's', objectId: `o${i}` }; }
  const context = contextFor(state, 's'); assert.equal(context.objects.items.length, 40); assert.equal(context.objects.nextOffset, 40); assert.ok(JSON.stringify(context).length < 18000);
  const ids = context.objects.items.map(o => o.id); let cursor = 40; do { const result = readContext(state, 's', { kind: 'objects', offset: cursor }); ids.push(...result.items.map(o => o.id)); cursor = result.nextOffset; } while (cursor !== null); assert.equal(new Set(ids).size, 160);
  const detail = readContext(state, 's', { kind: 'object', objectId: 'o0' }); assert.equal(detail.fields.items[0].truncated, true); assert.equal(detail.fields.items[1].value, 'Do not stop original run');
  let offset = 0, value = ''; do { const chunk = readContext(state, 's', { kind: 'field', objectId: 'o0', field: 'long', offset }); value += chunk.text; offset = chunk.nextOffset; } while (offset !== null);
  assert.equal(JSON.parse(value), state.objects.o0.fields.long);
  assert.throws(() => readContext(state, 's', { kind: 'object', objectId: 'not-visible' }), { code: 'forbidden' });
});
test('field replacement is explicit and malformed values roll back', t => {
  const store = new CognitiveStore(':memory:'); t.after(() => store.close());
  const change = operations => store.commit({ expectedRevision: store.read().revision, operations });
  change([{ type: 'object.create', object: { id: 'o', type: 'custom', title: 'Custom object', fields: { a: 1, b: 2 } } }]);
  change([{ type: 'object.update', id: 'o', patch: { fields: { a: 3 } } }]); assert.deepEqual(store.read().objects.o.fields, { a: 3, b: 2 });
  change([{ type: 'object.update', id: 'o', replaceFields: true, patch: { fields: { a: 3 } } }]); assert.deepEqual(store.read().objects.o.fields, { a: 3 });
  for (const patch of [{ protected: 'yes' }, { certainty: 'verified' }, { occurredAt: 'last week' }, { fields: JSON.parse('{"__proto__":{"polluted":true}}') }]) assert.throws(() => change([{ type: 'object.update', id: 'o', patch }]), { code: 'invalid' });
  assert.equal({}.polluted, undefined);
});
