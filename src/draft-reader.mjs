import { openSync, closeSync, readSync, realpathSync, statSync, fstatSync, constants } from 'node:fs';
import { basename, dirname, extname, isAbsolute, join, resolve, relative, sep } from 'node:path';
import { createHash } from 'node:crypto';
import { fail } from './store.mjs';
import { isRemoteArtifact, latestWrite, sessionArtifacts, supportedDraft } from './reading.mjs';

export const attachmentBasis = '用户在当前会话关联文档';
export const targetDigest = path => createHash('sha256').update(path).digest('hex');
const maxBytes = 2 * 1024 * 1024;
const denied = () => fail('forbidden', '文稿未获授权，或文件位置已变更。请在笔记中核对关联。');

// Resolve the immutable association rather than accepting a path from a URL,
// a title, an edited object field or a Markdown link.
function attachment(db, sourceId, object) {
  const row = db.prepare(
    "SELECT json_extract(operations,'$[0].object.fields.path') AS path, " +
    "json_extract(operations,'$[0].attachmentTarget') AS binding FROM commits " +
    "WHERE actor='user' AND json_extract(operations,'$[0].type')='object.create' " +
    "AND json_extract(operations,'$[0].object.id')=? AND json_extract(operations,'$[1].placement.sourceId')=? " +
    "AND json_extract(operations,'$[1].placement.basis')=? ORDER BY revision DESC LIMIT 1"
  ).get(object.id, sourceId, attachmentBasis);
  if (!row?.path || object.fields.path !== row.path || !isAbsolute(row.path) || row.path.split(sep).includes('..')) denied();
  const path = realpathSync(row.path);
  if (row.binding) {
    if (targetDigest(path) !== row.binding) denied();
  } else if (path !== join(realpathSync(dirname(row.path)), basename(row.path))) denied();
  return path;
}

function generated(db, sourceId, object, event, workspace) {
  if (!workspace || !isAbsolute(workspace) || !event.path || /[\\\0\r\n]/.test(event.path) || event.path.split('/').includes('..')) denied();
  // Bind both the immutable object and the host's receipt to the same
  // completed build. Model-authored fields alone never authorize a read.
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='full_build_work'").get()) denied();
  const saved = db.prepare(`
    SELECT json_extract(op.value, '$.object') AS entry
    FROM full_build_work w
      JOIN commits c ON c.request_id=json_extract(w.json, '$.requestId'),
      json_each(c.operations) op
    WHERE w.source=? AND json_extract(w.json, '$.status')='finished' AND c.actor='secretary'
      AND json_extract(c.operations, '$[#-1].type')='source.update'
      AND json_extract(c.operations, '$[#-1].id')=w.source
      AND json_extract(op.value, '$.type')='object.create'
      AND json_extract(op.value, '$.object.id')=?
      AND EXISTS (
        SELECT 1 FROM json_each(w.json, '$.evolution.receipts') r
        WHERE json_extract(r.value, '$.seq')=? AND json_extract(r.value, '$.origin')=?
          AND json_extract(r.value, '$.action')=? AND json_extract(r.value, '$.path')=?
      ) LIMIT 1`).get(sourceId, object.id, event.seq, event.origin, event.action, event.path);
  const original = saved && latestWrite(JSON.parse(saved.entry), sourceId);
  if (!original || ['seq', 'origin', 'path', 'action'].some(k => original[k] !== event[k])) denied();
  const root = realpathSync(workspace);
  if (dirname(root) === root) denied();
  const candidate = resolve(workspace, event.path);
  const parts = relative(workspace, candidate).split(sep);
  if (!parts.length || parts.some(part => !part || part.startsWith('.')) || basename(candidate) !== event.file) denied();
  const path = join(root, ...parts);
  if (realpathSync(path) !== path) denied();
  return path;
}

function readUtf8(path) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1 || realpathSync(path) !== path) denied();
    const current = statSync(path);
    if (stat.dev !== current.dev || stat.ino !== current.ino) denied();
    if (stat.size > maxBytes) fail('too-large', '文稿预览上限为 2 MB');
    const bytes = Buffer.alloc(stat.size);
    let offset = 0;
    while (offset < bytes.length) {
      const n = readSync(fd, bytes, offset, bytes.length - offset);
      if (!n) fail('conflict', '文稿已变更，请重新打开');
      offset += n;
    }
    const after = fstatSync(fd);
    if (stat.size !== after.size || stat.mtimeMs !== after.mtimeMs) fail('conflict', '文稿已变更，请重新打开');
    try {
      if (bytes.includes(0)) throw new Error();
      return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch { fail('encoding', '仅支持 UTF-8 文稿'); }
  } finally { closeSync(fd); }
}

export function readDraftFile(store, sourceId, id, workspace) {
  const object = sessionArtifacts(store.read(), sourceId).find(o => o.id === id);
  if (!object || isRemoteArtifact(object)) denied();
  const event = latestWrite(object, sourceId);
  const extension = extname(event?.path ?? String(object.fields.path ?? '')).slice(1).toLowerCase();
  if (!supportedDraft(extension)) fail('unsupported', '仅支持 Markdown、TXT、JSON、CSV 和 TSV');
  try {
    const path = event ? generated(store.db, sourceId, object, event, workspace) : attachment(store.db, sourceId, object);
    if (extname(path).slice(1).toLowerCase() !== extension) denied();
    return { extension, content: readUtf8(path) };
  } catch (e) {
    if (['forbidden', 'conflict', 'too-large', 'encoding'].includes(e.code)) throw e;
    fail('unavailable', '文件已移走或暂时无法读取');
  }
}
