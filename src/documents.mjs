import { readFileSync, statSync, realpathSync, mkdirSync, writeFileSync, renameSync, unlinkSync, existsSync, chmodSync } from 'node:fs';
import { join, dirname, basename, extname, isAbsolute } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import MarkdownIt from 'markdown-it';
import sanitizeHtml from 'sanitize-html';
import mammoth from 'mammoth';
import ExcelJS from 'exceljs';
import { parse } from 'csv-parse/sync';
import { fail } from './store.mjs';
import { sessionArtifacts, latestWrite, supportedDraft, isRemoteArtifact as isRemote } from './reading.mjs';
import { attachmentBasis, targetDigest, readDraftFile } from './draft-reader.mjs';

const MAX_FILE = 30 * 1024 * 1024, MAX_TEXT = 2 * 1024 * 1024;
const markdown = new MarkdownIt({ html: false, linkify: true, breaks: false });
const sanitize = (html, inert = false) => sanitizeHtml(html, {
  allowedTags: sanitizeHtml.defaults.allowedTags.concat(['del']),
  allowedAttributes: { a: ['href', 'title', 'target', 'rel'], code: ['class'], th: ['colspan', 'rowspan'], td: ['colspan', 'rowspan'] },
  allowedSchemes: ['http', 'https', 'mailto'],
  transformTags: { a: inert ? 'span' : sanitizeHtml.simpleTransform('a', { target: '_blank', rel: 'noopener noreferrer' }) },
});
// Preview never executes document HTML or fetches document-embedded remote images.
export const renderMarkdown = text => sanitize(markdown.render(text));
const digest = value => createHash('sha256').update(value).digest('hex');
const formats = {
  md: ['markdown', 'text/markdown'], markdown: ['markdown', 'text/markdown'],
  pdf: ['pdf', 'application/pdf'], png: ['image', 'image/png'], jpg: ['image', 'image/jpeg'], jpeg: ['image', 'image/jpeg'], gif: ['image', 'image/gif'], webp: ['image', 'image/webp'],
  docx: ['docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
  xlsx: ['spreadsheet', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'], csv: ['spreadsheet', 'text/csv'], tsv: ['spreadsheet', 'text/tab-separated-values'],
  html: ['html', 'text/html'], htm: ['html', 'text/html'],
};
const textExtensions = new Set('txt log json jsonl yaml yml xml toml ini cfg conf sh bash zsh py js jsx ts tsx mjs cjs java c cpp h go rs sql css properties env'.split(' '));
const formatFor = path => {
  const extension = extname(path || '').slice(1).toLowerCase();
  const [kind, mime] = Object.hasOwn(formats, extension) ? formats[extension] : (textExtensions.has(extension) ? ['text', 'text/plain'] : ['unsupported', 'application/octet-stream']);
  return { extension, kind, mime };
};
const localPath = o => !isRemote(o) && typeof o.fields.path === 'string' && isAbsolute(o.fields.path) ? o.fields.path : null;
const associated = (state, sourceId) => {
  if (!sourceId || !Object.hasOwn(state.sources, sourceId) || state.sources[sourceId].parentSourceId) fail('forbidden', '请选择已关联的会话');
  return sessionArtifacts(state, sourceId);
};
function csvSheet(content, extension, name) {
  let rows;
  try {
    rows = parse(content, { delimiter: extension === 'tsv' ? '\t' : ',', bom: true, relax_column_count: true, to: 1001, max_record_size: 100000 });
  } catch { fail('invalid', '表格格式不完整，或单行过长'); }
  return { name, rows: rows.slice(0, 1000).map(row => row.slice(0, 60)), truncated: rows.length > 1000 || rows.some(row => row.length > 60) };
}
function info(state, object, sourceId) {
  const event = !isRemote(object) && latestWrite(object, sourceId);
  const recorded = event && supportedDraft(formatFor(event.path).extension) ? event.path : null;
  const path = recorded ? null : localPath(object), format = formatFor(recorded ?? path);
  let availability = 'unavailable', size = null, modifiedAt = null;
  if (recorded) availability = 'receipt';
  else if (isRemote(object) || (!path && object.fields.external_locator)) availability = 'external';
  else if (path) {
    try { const stat = statSync(path); availability = stat.isFile() ? 'local' : 'unavailable'; size = stat.size; modifiedAt = stat.mtime.toISOString(); }
    catch (e) { availability = e.code === 'ENOENT' ? 'missing' : 'unavailable'; }
  }
  const placements = Object.values(state.placements).filter(p => p.sourceId === sourceId && p.objectId === object.id);
  const locations = placements.map(p => {
    const titles = []; let current = p;
    while (current) { titles.unshift(current.label || state.objects[current.objectId]?.title || '分组'); current = state.placements[current.parentId]; }
    return titles.join(' / ');
  });
  const tasks = Object.values(state.relations).filter(r => ['belongs_to', 'artifact_context'].includes(r.kind) && (r.from === object.id || r.to === object.id)).map(r => state.objects[r.from === object.id ? r.to : r.from]).filter(o => o?.type === 'task').map(o => o.title);
  return { id: object.id, title: object.title, summary: object.fields.summary || '', path, locator: object.fields.external_locator || object.fields.path || null, paths: object.fields.paths || [], hostScope: object.fields.hostScope || null,
    ...format, availability, size, modifiedAt, editable: availability === 'local' && format.kind === 'markdown', locations, tasks: [...new Set(tasks)], evidence: object.evidence };
}
function readLocal(row) {
  if (row.availability !== 'local') fail('unavailable', '尚无可读取的本地正文');
  const path = realpathSync(row.path), stat = statSync(path);
  if (!stat.isFile() || stat.size > MAX_FILE) fail('too-large', '文件预览和下载上限为 30 MB');
  const bytes = readFileSync(path);
  return { path, bytes, stat, version: digest(Buffer.concat([Buffer.from(`${row.path}\0${path}\0`), bytes])) };
}
const decode = bytes => {
  if (bytes.length > MAX_TEXT) fail('too-large', '文本预览上限为 2 MB');
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch { fail('encoding', '当前文本不是 UTF-8 编码，请转换后再预览'); }
};

export class Documents {
  constructor(store, directory) { this.store = store; this.directory = directory; }
  list(sourceId) {
    const state = this.store.read(), documents = associated(state, sourceId);
    return { revision: state.revision, documents: documents.map(o => info(state, o, sourceId)).sort((a, b) => a.title.localeCompare(b.title, 'zh-CN')) };
  }
  readDraft(sourceId, id, workspace) {
    const { content, extension } = readDraftFile(this.store, sourceId, id, workspace);
    if (['md', 'markdown'].includes(extension)) return { extension, html: sanitize(markdown.render(content), true) };
    if (['csv', 'tsv'].includes(extension)) return { extension, sheet: csvSheet(content, extension, '') };
    return { extension, content };
  }
  row(sourceId, id) {
    const row = this.list(sourceId).documents.find(d => d.id === id);
    if (!row) fail('forbidden', '文档不属于当前会话');
    return row;
  }
  bytes(sourceId, id) { const row = this.row(sourceId, id); return { ...row, ...readLocal(row) }; }
  preview(sourceId, id) {
    const row = this.row(sourceId, id);
    if (row.availability !== 'local') return row;
    const { bytes, version } = readLocal(row), result = { ...row, version };
    if (['markdown', 'text', 'html'].includes(row.kind)) {
      const content = decode(bytes);
      return { ...result, content, ...(row.kind === 'markdown' ? { html: renderMarkdown(content) } : row.kind === 'html' ? { html: sanitize(content) } : {}) };
    }
    if (row.kind === 'docx') return mammoth.convertToHtml({ buffer: bytes }, { externalFileAccess: false }).then(out => ({ ...result, html: sanitize(out.value), warnings: out.messages.map(m => m.message) }));
    if (row.kind === 'spreadsheet') {
      if (['csv', 'tsv'].includes(row.extension)) {
        return { ...result, sheets: [csvSheet(decode(bytes), row.extension, basename(row.path))] };
      }
      const workbook = new ExcelJS.Workbook();
      return workbook.xlsx.load(bytes).then(() => ({ ...result, sheets: workbook.worksheets.slice(0, 12).map(sheet => {
        const rows = [];
        for (let i = 1; i <= Math.min(sheet.rowCount, 1000); i++) rows.push(Array.from({ length: Math.min(sheet.columnCount, 60) }, (_, n) => sheet.getRow(i).getCell(n + 1).text));
        return { name: sheet.name, rows, truncated: sheet.rowCount > 1000 || sheet.columnCount > 60 };
      }), truncated: workbook.worksheets.length > 12 }));
    }
    return result;
  }
  save({ sourceId, id, content, version, expectedRevision }) {
    if (typeof content !== 'string' || Buffer.byteLength(content) > 900000) fail('too-large', 'Markdown 编辑上限为 900 KB');
    const state = this.store.read();
    if (state.revision !== expectedRevision) fail('conflict', '认知空间已更新，请刷新后重试；草稿仍保留');
    const row = this.row(sourceId, id);
    if (!row.editable) fail('forbidden', '仅本地 Markdown 文档可编辑');
    const original = readLocal(row);
    if (original.version !== version) fail('conflict', '文件已被外部修改，请重新载入；当前草稿仍保留');
    if (decode(original.bytes) === content) return this.preview(sourceId, id);
    const backupDirectory = join(this.directory, 'document-history', digest(row.id));
    mkdirSync(backupDirectory, { recursive: true, mode: 0o700 });
    const backup = join(backupDirectory, `${Date.now()}-${randomUUID()}.md`);
    writeFileSync(backup, original.bytes, { mode: 0o600, flag: 'wx' });
    const temporary = join(dirname(original.path), `.secretary-${randomUUID()}.tmp`);
    const bytes = Buffer.from(content), nextVersion = digest(Buffer.concat([Buffer.from(`${row.path}\0${original.path}\0`), bytes]));
    let replaced = false;
    try {
      writeFileSync(temporary, bytes, { flag: 'wx', mode: original.stat.mode & 0o777 });
      chmodSync(temporary, original.stat.mode & 0o777);
      if (readLocal(this.row(sourceId, id)).version !== version) fail('conflict', '文件已被外部修改，未覆盖');
      renameSync(temporary, original.path); replaced = true;
      this.store.commit({ expectedRevision, actor: 'user', summary: `保存笔记：${row.title}`, operations: [{ type: 'object.update', id, patch: { fields: { documentVersion: nextVersion, documentBackup: backup, documentEditedAt: new Date().toISOString() } } }] });
    } catch (error) {
      // Rollback only our bytes; never overwrite a later external edit.
      if (replaced && existsSync(original.path) && digest(readFileSync(original.path)) === digest(bytes)) {
        writeFileSync(temporary, original.bytes, { mode: original.stat.mode & 0o777 }); renameSync(temporary, original.path);
      }
      throw error;
    } finally { if (existsSync(temporary)) unlinkSync(temporary); }
    return this.preview(sourceId, id);
  }
  add({ sourceId, title, path, content, parentId = null, expectedRevision }) {
    const state = this.store.read(); associated(state, sourceId);
    if (state.revision !== expectedRevision) fail('conflict', '认知空间已更新，请刷新后重试');
    if (parentId && state.placements[parentId]?.sourceId !== sourceId) fail('forbidden', '上级节点不属于当前会话');
    if (path && (typeof path !== 'string' || !isAbsolute(path) || path.length > 4000 || path.split('/').includes('..'))) fail('invalid', '请选择本地文件的绝对路径');
    if (!path && (typeof content !== 'string' || Buffer.byteLength(content) > 900000)) fail('invalid', '新笔记正文无效');
    const id = randomUUID(), managed = !path;
    if (managed) {
      const folder = join(this.directory, 'notes'); mkdirSync(folder, { recursive: true, mode: 0o700 }); path = join(folder, `${id}.md`);
    } else {
      const canonical = realpathSync(path), stat = statSync(canonical);
      if (!stat.isFile()) fail('invalid', '请选择文件，而非目录');
      if (Object.values(state.objects).some(o => { try { return localPath(o) && realpathSync(localPath(o)) === canonical; } catch { return false; } })) fail('exists', '文件已关联为产物，请复用现有对象');
    }
    const name = title?.trim() || basename(path);
    if (name.length > 400) fail('invalid', '文档名称最多 400 字');
    if (managed) writeFileSync(path, content, { flag: 'wx', mode: 0o600 });
    try {
      this.store.commit({ expectedRevision, actor: 'user', summary: `${managed ? '创建笔记' : '关联文档'}：${name}`, operations: [
        { type: 'object.create', attachmentTarget: targetDigest(realpathSync(path)), object: { id, type: 'artifact', title: name, certainty: 'observation', fields: { path, ...(managed ? { managedNote: true } : {}) } } },
        { type: 'placement.put', placement: { id: randomUUID(), sourceId, objectId: id, parentId, basis: attachmentBasis } },
      ] });
    } catch (error) { if (managed) unlinkSync(path); throw error; }
    return this.row(sourceId, id);
  }
}
