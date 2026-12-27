import test from 'node:test';
import assert from 'node:assert/strict';
import { evidenceCatalog, CATALOG_LIMITS } from '../src/full-build-evidence-catalog.mjs';

const tasks = [
  { id: 'a', refs: [10, 20] },
  { id: 'b', refs: [60] },
];
const users = [10, 20, 60, 90];
const directory = [
  { seq: 11, type: 'assistant' }, { seq: 12, type: 'tool-result', hint: 'config-readback' },
  { seq: 13, type: 'tool-result', hint: 'sample' }, { seq: 14, type: 'tool-result', hint: 'sample' },
  { seq: 21, type: 'tool-result', hint: 'sample' }, { seq: 58, type: 'assistant' },
  { seq: 55, type: 'tool-result', hint: 'no-output' }, // inside the 20->60 window
  { seq: 61, type: 'tool-result', hint: 'sample' }, { seq: 62, type: 'assistant' },
  { seq: 91, type: 'tool-result', hint: 'sample' }, // past the next user turn
  { seq: 200, type: 'tool-result', hint: 'sample' }, // outside every window
];

test('catalogue is grouped by skeleton task and stops at the next user turn', () => {
  const out = evidenceCatalog(tasks, directory, users);
  assert.deepEqual(out.map(g => g.task), ['a', 'b']);
  const a = out[0].items, b = out[1].items;
  assert.deepEqual(a.map(x => x.seq), [11, 12, 13, 14, 21, 55, 58]);
  assert.deepEqual(b.map(x => x.seq), [61, 62]);
  assert.ok(![...a, ...b].some(x => x.seq === 91 || x.seq === 200), 'no address beyond the next user turn or the span');
  assert.deepEqual([...new Set(a.map(x => x.kind))], ['reply', 'record']);
  assert.equal(a[0].afterUser, 10);
  assert.equal(a.find(x => x.seq === 12).hint, 'config-readback');
  assert.equal(b[0].afterUser, 60);
  assert.deepEqual(b.map(x => x.seq), [61, 62]);
  assert.ok(!b.some(x => a.some(y => y.seq === x.seq)), 'no address shared with another task');
});

test('catalogue is bounded, deduplicated and never carries bodies', () => {
  const many = Array.from({ length: 200 }, (_, i) => ({ seq: 11 + i, type: i % 2 ? 'tool-result' : 'assistant', hint: i % 2 ? 'sample' : undefined, text: 'BODY' }));
  const out = evidenceCatalog([{ id: 'a', refs: [10] }], many, [10, 900]);
  assert.equal(out.length, 1);
  assert.ok(out[0].items.length <= CATALOG_LIMITS.perTask);
  assert.equal(new Set(out[0].items.map(x => x.seq)).size, out[0].items.length);
  assert.ok(out[0].items.every(x => !('text' in x) && Object.keys(x).every(k => ['seq', 'kind', 'hint', 'afterUser'].includes(k))));
  // At most three per (kind, hint) class, so plain replies and sample records are both reachable.
  assert.ok(out[0].items.filter(x => x.kind === 'reply').length <= CATALOG_LIMITS.perKind);
  assert.ok(out[0].items.filter(x => x.hint === 'sample').length <= CATALOG_LIMITS.perKind);
});

test('no anchors or empty directory produces no catalogue', () => {
  assert.deepEqual(evidenceCatalog([], directory, users), []);
  assert.deepEqual(evidenceCatalog([{ id: 'a', refs: [999] }], directory, users), []);
  assert.deepEqual(evidenceCatalog(tasks, [], users), []);
});
