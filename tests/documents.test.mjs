import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, symlinkSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ExcelJS from 'exceljs';
import { CognitiveStore } from '../src/store.mjs';
import { Documents, renderMarkdown } from '../src/documents.mjs';

function setup(t) {
  const directory = mkdtempSync(join(tmpdir(), 'secretary-documents-'));
  const store = new CognitiveStore(':memory:');
  t.after(() => { store.close(); rmSync(directory, { recursive: true, force: true }); });
  const commit = operations => store.commit({ expectedRevision: store.read().revision, operations });
  commit(['s1', 's2'].map(id => ({ type: 'source.add', source: { id, title: id, kind: 'demo', locator: id } })));
  return { directory, store, commit, documents: new Documents(store, join(directory, 'owned')) };
}
function add(ctx, name, content = '# Title\n\nOriginal', sourceId = 's1') {
  const path = join(ctx.directory, name); writeFileSync(path, content);
  return ctx.documents.add({ sourceId, title: name, path, expectedRevision: ctx.store.read().revision });
}
test('documents are session scoped, including collapsed map branches; unknown IDs cannot read paths', t => {
  const c = setup(t), one = add(c, 'one.md'), two = add(c, 'two.md', '# Other', 's2');
  c.commit([{ type: 'placement.put', placement: { ...Object.values(c.store.read().placements).find(p => p.objectId === one.id), collapsed: true } }]);
  assert.deepEqual(c.documents.list('s1').documents.map(d => d.id), [one.id]);
  assert.throws(() => c.documents.preview('s1', two.id), { code: 'forbidden' });
  assert.throws(() => c.documents.preview('s1', '../secret'), { code: 'forbidden' });
});
test('Markdown saves original Unicode file, retains prior bytes and records one Kit change', t => {
  const c = setup(t), row = add(c, 'notes.md'), doc = c.documents.preview('s1', row.id);
  const revision = c.store.read().revision;
  const saved = c.documents.save({ sourceId: 's1', id: row.id, content: '# 新认识\n\n**已修正**', version: doc.version, expectedRevision: revision });
  assert.match(readFileSync(doc.path, 'utf8'), /新认识/);
  assert.match(saved.html, /<strong>已修正<\/strong>/);
  assert.equal(c.store.read().revision, revision + 1);
  const fields = c.store.read().objects[row.id].fields;
  assert.equal(readFileSync(fields.documentBackup, 'utf8'), doc.content);
  assert.equal(fields.documentVersion, saved.version);
  assert.match(c.store.history(1)[0].summary, /保存笔记/);
  assert.equal(Object.keys(c.store.read().objects).length, 1);
});
test('stale file, changed mapping, symlink retarget and stale state never overwrite external edits', t => {
  const c = setup(t), row = add(c, 'notes.md'), doc = c.documents.preview('s1', row.id);
  const input = { sourceId: 's1', id: row.id, version: doc.version, content: '# Mine', expectedRevision: c.store.read().revision };
  writeFileSync(doc.path, '# External');
  assert.throws(() => c.documents.save(input), { code: 'conflict' });
  assert.equal(readFileSync(doc.path, 'utf8'), '# External');
  const current = c.documents.preview('s1', row.id);
  c.commit([{ type: 'object.update', id: row.id, patch: { title: 'Renamed' } }]);
  assert.throws(() => c.documents.save({ ...input, version: current.version }), { code: 'conflict' });
  const other = join(c.directory, 'other.md'); writeFileSync(other, '# External');
  c.commit([{ type: 'object.update', id: row.id, patch: { fields: { path: other } } }]);
  assert.throws(() => c.documents.save({ ...input, version: current.version, expectedRevision: c.store.read().revision }), { code: 'conflict' });
  const link = join(c.directory, 'link.md'); symlinkSync(other, link);
  assert.throws(() => c.documents.add({ sourceId: 's1', path: link, expectedRevision: c.store.read().revision }), { code: 'exists' });
});
test('failed Kit commit restores original file without losing content', t => {
  const c = setup(t), row = add(c, 'notes.md'), doc = c.documents.preview('s1', row.id);
  const commit = c.store.commit;
  c.store.commit = () => { throw new Error('simulated database failure'); };
  assert.throws(() => c.documents.save({ sourceId: 's1', id: row.id, content: '# Changed', version: doc.version, expectedRevision: c.store.read().revision }));
  c.store.commit = commit;
  assert.equal(readFileSync(doc.path, 'utf8'), doc.content);
});
test('retargeting a symbolic link after preview invalidates the content version', t => {
  const c = setup(t), one = join(c.directory, 'one.md'), two = join(c.directory, 'two.md'), link = join(c.directory, 'linked.md');
  writeFileSync(one, '# Same'); writeFileSync(two, '# Same'); symlinkSync(one, link);
  const row = c.documents.add({ sourceId: 's1', path: link, expectedRevision: c.store.read().revision });
  const doc = c.documents.preview('s1', row.id);
  unlinkSync(link); symlinkSync(two, link);
  assert.throws(() => c.documents.save({ sourceId: 's1', id: row.id, content: '# Updated', version: doc.version, expectedRevision: c.store.read().revision }), { code: 'conflict' });
  assert.equal(readFileSync(one, 'utf8'), '# Same'); assert.equal(readFileSync(two, 'utf8'), '# Same');
});
test('remote locations and missing files remain visible, not read from local /root', t => {
  const c = setup(t);
  c.commit([{ type: 'object.create', object: { id: 'remote', type: 'artifact', title: 'Remote logs', fields: { hostScope: 'remote host', paths: ['/root/logs/a.csv'], external_locator: 'SSH' }, evidence: [{ sourceId: 's1', seq: 0 }] } }, { type: 'object.create', object: { id: 'missing', type: 'artifact', title: 'Missing', fields: { path: join(c.directory, 'absent.md') }, evidence: [{ sourceId: 's1', seq: 1 }] } }]);
  assert.equal(c.documents.preview('s1', 'remote').availability, 'external');
  assert.equal(c.documents.preview('s1', 'missing').availability, 'missing');
  assert.throws(() => c.documents.bytes('s1', 'remote'), { code: 'unavailable' });
});
test('HTML and Markdown sanitize scripts, unsafe links and remote tracking images', t => {
  const c = setup(t), row = add(c, 'page.html', '<script>alert(1)</script><h2>Safe</h2><img src="https://tracker/pixel"><a href="javascript:alert(1)">x</a>');
  const doc = c.documents.preview('s1', row.id);
  assert.match(doc.html, /<h2>Safe<\/h2>/);
  assert.doesNotMatch(doc.html, /script|javascript:|tracker|<img/);
  assert.doesNotMatch(renderMarkdown('![x](https://tracker/pixel)\n\n[x](javascript:alert(1))'), /<img|href="javascript:/);
});
test('CSV and XLSX use structured parsers; binary formats are identified correctly', async t => {
  const c = setup(t), csv = add(c, 'metrics.csv', 'name,value\n"a,b",42');
  assert.deepEqual(c.documents.preview('s1', csv.id).sheets[0].rows[1], ['a,b', '42']);
  const path = join(c.directory, 'metrics.xlsx'), workbook = new ExcelJS.Workbook();
  workbook.addWorksheet('Metrics').addRows([['name', 'value'], ['one', 42]]);
  await workbook.xlsx.writeFile(path);
  const row = c.documents.add({ sourceId: 's1', path, expectedRevision: c.store.read().revision });
  assert.deepEqual((await c.documents.preview('s1', row.id)).sheets[0].rows[1], ['one', '42']);
  const pdf = add(c, 'sample.pdf', '%PDF-1.4\n');
  assert.equal(c.documents.preview('s1', pdf.id).kind, 'pdf');
  const image = add(c, 'image.png', Buffer.from([137, 80, 78, 71]));
  assert.equal(c.documents.preview('s1', image.id).kind, 'image');
  assert.equal(c.documents.bytes('s1', image.id).mime, 'image/png');
});
test('new Markdown adds exactly one object and map entry; stale creation leaves no object', t => {
  const c = setup(t), row = c.documents.add({ sourceId: 's1', title: 'New note', content: '# New', expectedRevision: c.store.read().revision });
  assert.equal(Object.keys(c.store.read().objects).length, 1);
  assert.equal(Object.values(c.store.read().placements)[0].objectId, row.id);
  assert.equal(c.documents.preview('s1', row.id).content, '# New');
  assert.throws(() => c.documents.add({ sourceId: 's1', title: 'Stale', content: '', expectedRevision: 0 }), { code: 'conflict' });
  assert.equal(Object.keys(c.store.read().objects).length, 1);
});
