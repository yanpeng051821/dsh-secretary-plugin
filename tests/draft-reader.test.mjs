import test from 'node:test';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, symlinkSync, linkSync, unlinkSync } from 'node:fs';
import { CognitiveStore } from '../src/store.mjs';
import { Documents } from '../src/documents.mjs';
import { draftGroups, displayText, documentTitle, paragraphs, jsonPreview } from '../src/reading.mjs';

function setup(t) {
  const base = mkdtempSync(join(tmpdir(), 'draft-reading-'));
  const workspace = join(base, 'work');
  mkdirSync(workspace);
  const store = new CognitiveStore(':memory:');
  const docs = new Documents(store, join(base, 'owned'));
  const revision = () => store.read().revision;
  const commit = operations => store.commit({ expectedRevision: revision(), operations });
  const add = (name, content, sourceId = 's1') => {
    const path = join(base, name);
    writeFileSync(path, content);
    return docs.add({ sourceId, path, title: name, expectedRevision: revision() });
  };
  const record = (id, path, sourceId = 's1') => {
    const event = { action: 'write', origin: 1, seq: 3, file: path.split('/').at(-1), path };
    store.applyBatch({
      sourceId, fingerprint: id, cursor: revision() + 10, requestId: id, expectedRevision: revision(),
      summary: 'generated', operations: [{ type: 'object.create', object: {
        id, title: id, type: 'artifact', fields: { evolution: { events: [event] } },
        evidence: [1, 3].map(seq => ({ seq, sourceId }))
      } }]
    });
    store.db.exec('CREATE TABLE IF NOT EXISTS full_build_work(source TEXT PRIMARY KEY, generation INTEGER NOT NULL, json TEXT NOT NULL)');
    const job = { requestId: id, status: 'finished', evolution: { receipts: [event] } };
    store.db.prepare('INSERT OR REPLACE INTO full_build_work VALUES (?, 1, ?)').run(sourceId, JSON.stringify(job));
    return event;
  };
  const read = id => docs.readDraft('s1', id, workspace);
  t.after(() => { store.close(); rmSync(base, { recursive: true, force: true }); });
  commit(['s1', 's2'].map(id => ({ type: 'source.add', source: { id, title: id, kind: 'demo', locator: id } })));
  return { base, workspace, store, revision, add, read, record, docs, commit };
}
test('reader renders Markdown with inert links and no executable tags, images or location metadata', t => {
  const c = setup(t);
  const note = c.docs.add({ sourceId: 's1', title: '笔记', expectedRevision: c.revision(),
    content: '# 文稿\n\n[点此](https://example.org/) ![图片](https://example.org/1.png)\n\n<script>alert(1)</script>' });
  const result = c.read(note.id);
  assert.deepEqual(Object.keys(result).sort(), ['extension', 'html']);
  assert.match(result.html, /<h1>文稿<\/h1>/);
  assert.match(result.html, /点此/);
  assert.doesNotMatch(result.html, /<(?:script|a|img)\b|href=|src=|example.org/);
});
test('reader preserves TXT, JSON numeric precision and quoted CSV fields, with clear size limits', t => {
  const c = setup(t);
  assert.equal(c.read(c.add('plain.txt', '正文\n<hello>').id).content, '正文\n<hello>');
  const value = '{"x":9007199254740993,"x":1.00000,"ab":"a,b:[\\\"]"}';
  const json = c.read(c.add('data.json', value).id);
  assert.equal(jsonPreview(json.content).replace(/\s/g, ''), value);
  assert.match(jsonPreview(json.content), /\n  "x":/);
  assert.equal(jsonPreview('invalid'), 'invalid');
  assert.deepEqual(c.read(c.add('a.csv', 'name,price\n"a,b",3').id).sheet.rows[1], ['a,b', '3']);
  const table = c.read(c.add('many.tsv', 'x\ty\n'.repeat(1002)).id).sheet;
  assert.equal(table.rows.length, 1000);
  assert.equal(table.truncated, true);
  assert.throws(() => c.read(c.add('bad.csv', '"unclosed').id), { code: 'invalid' });
  assert.throws(() => c.read(c.add('large.md', Buffer.alloc(2 * 1024 * 1024 + 1)).id), { code: 'too-large' });
  assert.throws(() => c.read(c.add('binary.txt', Buffer.from([255])).id), { code: 'encoding' });
  assert.throws(() => c.read(c.add('danger.html', '<script>').id), { code: 'unsupported' });
});
test('reader denies fabricated IDs, foreign or archived documents and unverified paths', t => {
  const c = setup(t);
  const local = c.add('local.md', 'local');
  const other = c.add('other.md', 'other', 's2');
  c.commit([
    { type: 'object.create', object: { id: 'manual', type: 'artifact', title: 'path', fields: { path: local.path }, evidence: [{ sourceId: 's1', seq: 1 }] } },
    { type: 'object.update', id: local.id, patch: { archived: true } },
  ]);
  for (const id of [other.id, local.id, '../secret', 'manual', '__proto__']) assert.throws(() => c.read(id), { code: 'forbidden' });
  assert.throws(() => c.docs.readDraft('constructor', other.id), { code: 'forbidden' });
  assert.throws(() => c.docs.add({ sourceId: 's1', path: c.workspace + '/../local.md', expectedRevision: c.revision() }), { code: 'invalid' });
});
test('linked notes cannot be redirected by field edits, hard links or symlink replacement', t => {
  const c = setup(t), original = c.add('original.md', 'old'), other = c.add('other.md', 'other');
  const linked = c.add('linked.md', 'linked');
  unlinkSync(linked.path);
  symlinkSync(other.path, linked.path);
  assert.throws(() => c.read(linked.id), { code: 'forbidden' });
  linkSync(original.path, join(c.workspace, 'alias.md'));
  assert.throws(() => c.read(original.id), { code: 'forbidden' });
  c.commit([{ type: 'object.update', id: original.id, patch: { fields: { path: other.path } } }]);
  assert.throws(() => c.read(original.id), { code: 'forbidden' });
});
test('workspace drafts need a committed receipt with source evidence, never a path in the summary', t => {
  const c = setup(t);
  writeFileSync(join(c.workspace, 'note.md'), '## 当前文稿');
  const event = c.record('report', 'note.md');
  assert.match(c.read('report').html, /<h2>当前文稿/);
  assert.throws(() => c.docs.readDraft('s1', 'report'), { code: 'forbidden' });
  assert.throws(() => c.docs.readDraft('s2', 'report', c.workspace), { code: 'forbidden' });
  writeFileSync(join(c.workspace, 'work.txt'), 'other');
  c.commit([{ type: 'object.update', id: 'report', patch: { fields: { evolution: { events: [{ ...event, path: 'work.txt', file: 'work.txt' }] } } } }]);
  assert.throws(() => c.read('report'), { code: 'forbidden' });
  c.record('other', join(c.workspace, 'work.txt'));
  assert.equal(c.read('other').content, 'other');
  c.store.db.exec("UPDATE full_build_work SET json=json_remove(json,'$.evolution.receipts')");
  assert.throws(() => c.read('other'), { code: 'forbidden' });
});
test('generated drafts cannot traverse, escape via symlink or access hidden files or remote resources', t => {
  const c = setup(t);
  const outside = join(c.base, 'outside.txt');
  writeFileSync(outside, 'secret');
  writeFileSync(join(c.workspace, '.hidden.txt'), 'hidden');
  symlinkSync(outside, join(c.workspace, 'link.txt'));
  symlinkSync(c.base, join(c.workspace, 'dir'));
  for (const [i, path] of ['.hidden.txt', '../outside.txt', outside, 'link.txt', 'dir/outside.txt'].entries()) {
    const id = 'file-' + i;
    c.record(id, path);
    assert.throws(() => c.read(id), { code: 'forbidden' });
  }
  const remote = c.add('remote.md', 'remote');
  c.commit([{ type: 'object.update', id: remote.id, patch: { fields: { hostScope: 'external' } } }]);
  assert.throws(() => c.read(remote.id), { code: 'forbidden' });
});
test('leaf shows own, attached and explicitly related documents separately from other same-session notes', t => {
  const c = setup(t);
  const own = c.add('owner.md', 'owner'), related = c.add('related.md', 'linked'), other = c.add('other.txt', 'other');
  c.add('unrelated.md', 'different session', 's2');
  const parentId = Object.values(c.store.read().placements).find(p => p.objectId === own.id).id;
  const child = c.docs.add({ title: 'child', sourceId: 's1', parentId, content: '# New', expectedRevision: c.revision() });
  c.commit([{ type: 'relation.put', relation: { id: 'rel', from: related.id, to: own.id, kind: 'references', basis: 'related', evidence: [] } }]);
  const groups = draftGroups(c.store.read(), 's1', own.id);
  assert.equal(groups.related[0].self, true);
  assert.deepEqual(new Set(groups.related.map(d => d.id)), new Set([related.id, own.id, child.id]));
  assert.deepEqual(groups.others.map(d => d.id), [other.id]);
});
test('labels and leaf text remove document directories while preserving paragraph order and URLs', () => {
  assert.equal(documentTitle({ title: '/Users/alice/Work Files/总结.md' }), '总结.md');
  assert.equal(displayText('最新写入记录：/Users/李明/资料/notes 1.md。'), '最新写入记录：notes 1.md。');
  assert.equal(displayText('报告 C:\\data\\reports\\review.md'), '报告 review.md');
  assert.equal(displayText('文稿 /tmp/one.md 移至 /archive/two.md。'), '文稿 one.md 移至 two.md。');
  assert.equal(displayText('文稿 \x60/Users/sample/note.md\x60'), '文稿 \x60note.md\x60');
  assert.equal(displayText('https://example.test/notes/a.md'), 'https://example.test/notes/a.md');
  assert.equal(paragraphs('摘要\n结论').length, 2);
  const many = '结论。'.repeat(80);
  assert.ok(paragraphs(many).length > 1);
  assert.equal(paragraphs(many).join(''), many);
});
