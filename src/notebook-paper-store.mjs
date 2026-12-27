import { fail } from './store.mjs';
import { digest } from './sources.mjs';
import { notebookDocuments } from './notebook-documents.mjs';

// Only explicit saves create copies. A filename is always a display label, never
// a path to open. Editions, source sessions and the model's input are immutable.
export function installPaperStore(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS notebook_papers (
    source TEXT NOT NULL, series TEXT NOT NULL, batch INTEGER NOT NULL,
    id TEXT NOT NULL, name TEXT NOT NULL, ids TEXT NOT NULL,
    body TEXT NOT NULL, version INTEGER NOT NULL,
    PRIMARY KEY(source,series,batch,id))`);
}

const maxLength = 500000;
function edition(notebooks, args) {
  const { sourceId, series, batch } = args ?? {};
  if (typeof sourceId !== 'string' || !sourceId || typeof series !== 'string' || !series ||
      !Number.isSafeInteger(batch) || batch < -1) fail('invalid','无效的文稿版本');
  const data = notebooks.read(sourceId,series);
  const doc = batch === -1 ? data?.book.full : data?.book.batches[batch];
  if (!doc || data.series !== series) fail('missing','找不到对应的笔记版本');
  return { doc, position:[sourceId,series,batch] };
}

// Cache one immutable snapshot per open store. In particular, opening a second
// view or saving a document must not rescan a long conversation. Failures retry.
const snapshots = new WeakMap();
async function discover(notebooks, {doc,position}) {
  const checkpoint = doc.checkpoint;
  if (!Number.isSafeInteger(checkpoint?.cursor) || checkpoint.cursor < 0 || !checkpoint.fingerprint) return [];
  const source = notebooks.source(position[0]);
  if (source.kind !== 'dsh') return [];
  const key = digest([position, source.locator, checkpoint]);
  const previous = snapshots.get(notebooks);
  if (previous?.key === key) return previous.request;
  const request = notebooks.sources.fullIndex.withSource(source,
    view => notebookDocuments(view,checkpoint), {checkpoint});
  snapshots.set(notebooks,{key,request});
  try {
    return await request;
  } catch (error) {
    if (snapshots.get(notebooks)?.request === request) snapshots.delete(notebooks);
    throw error;
  }
}

function catalog({doc,position}, discovered) {
  const files = new Map(), embedded = new Map(), byMessage = new Map();
  const items = Object.values(doc.items);
  for (const item of items) {
    for (const n of item.refs ?? []) {
      if (!byMessage.has(n)) byMessage.set(n,[]);
      byMessage.get(n).push(item.id);
    }
  }
  function add(record, scanned) {
    const name = typeof record?.name === 'string' && record.name.split(/[\\/]/u).at(-1).trim();
    const text = scanned ? record.body : record?.text;
    if (!name || /[\x00-\x1f]/u.test(name) || typeof text !== 'string' || text.length > maxLength || text.includes('\0')) return;
    const format = record.format || name.match(/\.([^.]+)$/u)?.[1];
    if (!scanned && !/^\.?(?:md|markdown)$/iu.test(format)) return;
    const content = digest([name,text]);
    const id = embedded.get(content) ?? digest([position,scanned ? record.id : content]);
    if (!scanned) embedded.set(content,id);
    if (!files.has(id)) files.set(id,{id,name,format:'md',text,ids:[],version:0});
    const file = files.get(id);
    const ids = scanned ? byMessage.get(record.n) : record.ids;
    if (Array.isArray(ids)) file.ids = [...new Set([...file.ids,...ids.filter(n=>Number.isSafeInteger(n) && doc.items[n]?.id===n)])];
  }
  if (Array.isArray(doc.docFiles)) for (const file of doc.docFiles) add(file,false);
  for (const file of discovered) add(file,true);
  // Tool receipts are often not cited. Only use an explicit, unique filename
  // as a fallback, so two different directories cannot claim the same section.
  const byName = new Map();
  for (const file of files.values()) byName.set(file.name, byName.has(file.name) ? null : file);
  for (const file of byName.values()) {
    if (!file || file.ids.length || file.name.length>240 || !/\.(md|markdown)$/iu.test(file.name)) continue;
    const boundary = '[\\p{L}\\p{N}._-]';
    const exact = new RegExp('(?<!'+boundary+')'+RegExp.escape(file.name)+'(?!'+boundary+')','u');
    for (const item of items) {
      if (exact.test(item.title) || exact.test(item.body)) file.ids.push(item.id);
    }
  }
  return files;
}

async function list(notebooks, scope) {
  let discovered = [], issue;
  try {
    discovered = await discover(notebooks,scope);
  } catch {
    issue = '暂时无法读取原会话中的文稿。已保存的本机副本仍可打开。';
  }
  const files = catalog(scope,discovered);
  const saved = notebooks.db.prepare(`SELECT id,name,ids,body,version FROM notebook_papers
    WHERE source=? AND series=? AND batch=? ORDER BY rowid`).all(...scope.position);
  for (const {id,name,ids,body,version} of saved) {
    files.set(id,{id,name,format:'md',text:body,ids:JSON.parse(ids),version});
  }
  return {files:[...files.values()],...(issue ? {issue} : {})};
}

export async function listNotebookPapers(notebooks,args) {
  return list(notebooks,edition(notebooks,args));
}

export async function saveNotebookPaper(notebooks,args) {
  const {id,text,version} = args ?? {};
  if (typeof id !== 'string' || !/^[a-f0-9]{64}$/u.test(id) ||
      typeof text !== 'string' || text.includes('\0') || !text.isWellFormed() ||
      !Number.isSafeInteger(version) || version < 0 ||
      Object.keys(args).some(k=>!['sourceId','series','batch','id','text','version'].includes(k))) {
    fail('invalid','文稿或版本号无效');
  }
  if (text.length > maxLength) fail('too-large','文稿超过 50 万字符，请先精简正文。');
  const scope = edition(notebooks,args), {db} = notebooks;
  let result;
  if (version === 0) {
    const file = (await list(notebooks,scope)).files.find(f=>f.id===id);
    if (!file) fail('missing','本版笔记中没有这份文稿');
    result = db.prepare(`INSERT OR IGNORE INTO notebook_papers
      (source,series,batch,id,name,ids,body,version) VALUES(?,?,?,?,?,?,?,1)`)
      .run(...scope.position,id,file.name,JSON.stringify(file.ids),text);
  } else {
    result = db.prepare(`UPDATE notebook_papers SET body=?,version=version+1
      WHERE source=? AND series=? AND batch=? AND id=? AND version=?`)
      .run(text,...scope.position,id,version);
  }
  if (result.changes!==1) fail('conflict','其他窗口已保存新版，请保留本页修改后重新打开文稿。');
  return {id,version:version+1,text};
}
