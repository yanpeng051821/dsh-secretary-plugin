import test from 'node:test';
import assert from 'node:assert/strict';
import { deriveVersionLinks, mergeDerivedLinks, evidenceKinds, imageMentions } from '../src/full-build-derived.mjs';

const artifact = (id, title, summary, refs = [1]) => ({ id, type: 'artifact', title, fields: { summary }, refs });

test('derived version links connect artifacts written to the same path in order', () => {
  const graph = { tasks: [], facts: [
    artifact('doc-v1', 'report.md 初版', '写入 /work/report.md', [1]),
    artifact('doc-v2', 'report.md 修订', '更新 /work/report.md', [5]),
    artifact('other', 'notes.md', '写入 /work/notes.md', [3]),
  ], links: [] };
  const receipts = [
    { seq: 1, path: '/work/report.md' }, { seq: 5, path: '/work/report.md' }, { seq: 3, path: '/work/notes.md' },
  ];
  const links = deriveVersionLinks(graph, receipts);
  assert.equal(links.length, 1);
  assert.deepEqual([links[0].from, links[0].kind, links[0].to], ['doc-v2', 'revises', 'doc-v1']);
  assert.deepEqual(links[0].refs, [5, 1]);
  assert.match(links[0].basis, /\/work\/report\.md/);
  const merged = mergeDerivedLinks(graph, links);
  assert.equal(merged.links.length, 1);
  assert.equal(mergeDerivedLinks(merged, links), merged, 'existing link is not duplicated');
  assert.deepEqual(deriveVersionLinks(graph, [{ seq: 1, path: '/work/report.md' }]), [], 'single version adds nothing');
  assert.deepEqual(deriveVersionLinks(graph, [{ seq: 1, path: '/work/unknown.bin' }]), []);
});

test('evidence labels distinguish user quotes from replies and tool results', () => {
  const graph = { objects: {
    t: { id: 't', type: 'task', evidence: [{ seq: 0 }, { seq: 1 }, { seq: 2 }, { seq: 99 }] },
    f: { id: 'f', type: 'observation', evidence: [{ seq: 3 }] },
  } };
  const kinds = evidenceKinds(graph, { userSeqs: [0, 1], directory: [{ seq: 1, type: 'tool-result' }, { seq: 2, type: 'assistant' }, { seq: 3, type: 'tool-result' }] });
  assert.deepEqual(kinds.t.map(x => x.kind), ['user-quote', 'user-quote', 'assistant-reply', 'unknown']);
  assert.deepEqual(kinds.f.map(x => x.kind), ['tool-result']);
});

test('image mentions find attached images and local file references in user turns', () => {
  const rows = [
    { seq: 0, text: '先看 @image#1:Clipboard_Screenshot_1793156714.png 这张配置' },
    { seq: 1, text: '普通文字，没有附件' },
    { seq: 2, text: '截图见 /tmp/shot.png，另见 ![x](https://a/b.jpg)' },
  ];
  assert.deepEqual(imageMentions(rows), [{ seq: 0, count: 2 }, { seq: 2, count: 2 }]);
  assert.deepEqual(imageMentions([]), []);
});

test('versionRelationOps only emits issued evidence and skips existing relations', async () => {
  const { versionRelationOps } = await import('../src/full-build-derived.mjs');
  const graph = { tasks: [], facts: [
    artifact('v1', 'report.md 初版', '写入 /work/report.md', [1]),
    artifact('v2', 'report.md 修订', '更新 /work/report.md', [5]),
  ], links: [] };
  const receipts = [{ seq: 1, path: '/work/report.md' }, { seq: 5, path: '/work/report.md' }];
  const rows = versionRelationOps(graph, receipts, 's', [1, 5]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].type, 'relation.put');
  assert.equal(rows[0].relation.kind, 'revises');
  assert.deepEqual(rows[0].relation.evidence, [{ sourceId: 's', seq: 5 }, { sourceId: 's', seq: 1 }]);
  assert.deepEqual(versionRelationOps(graph, receipts, 's', [1]), [], 'unissued evidence is refused');
  assert.deepEqual(versionRelationOps(graph, receipts, 's', [1, 5], new Set([rows[0].relation.id])), [], 'existing relation is not duplicated');
});
