import { isDeepStrictEqual } from 'node:util';
import { fail } from './store.mjs';
import { editedEdition, saveNotebookEdits } from './session-notebook-edits.mjs';

// Review is local to one published edition. This is a reading aid, never evidence
// for the model or authority to accept a proposed change to the source.
export function installReviews(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS notebook_reviews (
    source TEXT NOT NULL, series TEXT NOT NULL, batch INTEGER NOT NULL,
    version INTEGER NOT NULL, ids TEXT NOT NULL, PRIMARY KEY(source,series,batch))`);
}
const position = a => [a.sourceId,a.series,a.batch];
function read(db,a) {
  return db.prepare('SELECT version,ids FROM notebook_reviews WHERE source=? AND series=? AND batch=?').get(...position(a));
}
export function withReview(doc,row) {
  doc.reviewVersion=row?.version??0;
  doc.reviewedIds=row?JSON.parse(row.ids):[];
  return doc;
}
function locked(db,run) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result=run();
    db.exec('COMMIT');
    return result;
  } catch(e) {
    db.exec('ROLLBACK');
    throw e;
  }
}
function write(db,a,version,ids) {
  db.prepare(`INSERT INTO notebook_reviews VALUES(?,?,?,?,?)
    ON CONFLICT(source,series,batch) DO UPDATE SET version=excluded.version,ids=excluded.ids`)
    .run(...position(a),version+1,JSON.stringify(ids));
}
const conflict=()=>fail('conflict','笔记或复核进度已更新，请重新打开后再核对。');
export function markReviewed(books,a) {
  if(!a || typeof a!=='object'||Object.keys(a).some(k=>!['sourceId','series','batch','version','editVersion','id','checked'].includes(k))
    ||!Number.isSafeInteger(a.id)||typeof a.checked!=='boolean') fail('invalid','复核信息无效');
  return locked(books.db,()=>{
    const doc=withReview(editedEdition(books,a),read(books.db,a));
    if(doc.items[a.id]?.id!==a.id)fail('invalid','小节不存在');
    if(doc.editVersion!==a.editVersion||doc.reviewVersion!==a.version)conflict();
    const ids=new Set(doc.reviewedIds);
    a.checked?ids.add(a.id):ids.delete(a.id);
    const reviewedIds=[...ids];
    write(books.db,a,a.version,reviewedIds);
    return {reviewedIds,version:a.version+1};
  });
}
export function editAndInvalidateReview(books,args) {
  return locked(books.db,()=>{
    const {reviewVersion,...edit}=args??{};
    const {doc}=saveNotebookEdits(books,edit);
    const row=read(books.db,edit);
    if(reviewVersion!==undefined&&reviewVersion!==(row?.version??0))conflict();
    withReview(doc,row);
    if(!doc.reviewedIds.length)return {doc};
    const affected=new Set();
    for(const c of edit.changes??[]){
      if(c.kind==='item')affected.add(c.id);
      else if(c.kind==='main'||c.kind==='part'){
        const parts=doc.main[c.index].parts;
        for(const part of c.kind==='main'?parts:[parts[c.part]])for(const id of part.ids)affected.add(id);
      }
    }
    const ids=edit.reset&&!doc.synthesis?.groups?.length?[]:doc.reviewedIds.filter(n=>!affected.has(n));
    if(ids.length!==doc.reviewedIds.length){
      write(books.db,edit,doc.reviewVersion,ids);
      doc.reviewVersion++;
      doc.reviewedIds=ids;
    }
    return {doc};
  });
}

// Match the section's actual context, not its position in a list. Adding a
// sibling is harmless unless that causes a human-assigned label to be lost.
function reviewContexts(doc,patch,checked){
  const context=new Map(),support=new Set(doc.support??[]);
  for(const [i,main] of doc.main.entries()){
    const rootEdit=patch['main.'+i]?.title;
    for(const [j,part] of main.parts.entries()){
      const partEdit=patch['part.'+i+'.'+j]?.title;
      for(const id of part.ids){
        if(checked.has(id))context.set(id,[main.title,part.title,rootEdit,partEdit,patch['item.'+id],support.has(id)]);
      }
    }
  }
  return context;
}

// Called inside the publication transaction, after inheritEdits. Read the two
// patches once, without loading the notebook history or modifying model inputs.
export function inheritReviews(db,sourceId,series,previous,next){
  if(!Number.isSafeInteger(previous?.batch)||previous.batch<1||next.batch!==previous.batch+1)return;
  const row=db.prepare(`SELECT r.ids, a.patch AS priorPatch, b.patch AS newPatch
    FROM notebook_reviews r
    LEFT JOIN notebook_edits a ON a.source=r.source AND a.series=r.series AND a.batch=r.batch
    LEFT JOIN notebook_edits b ON b.source=r.source AND b.series=r.series AND b.batch=r.batch+1
    WHERE r.source=? AND r.series=? AND r.batch=? AND r.ids<>'[]'`)
    .get(sourceId,series,previous.batch-1);
  if(!row)return;
  const checked=new Set(JSON.parse(row.ids));
  const before=reviewContexts(previous,JSON.parse(row.priorPatch??'{}'),checked);
  const after=reviewContexts(next,JSON.parse(row.newPatch??'{}'),checked);
  const keep=[...checked].filter(id=>{
    const item=previous.items[id];
    return item?.id===id&&item.refs?.length&&before.has(id)
      &&isDeepStrictEqual(item,next.items[id])&&isDeepStrictEqual(before.get(id),after.get(id));
  });
  if(keep.length)db.prepare('INSERT INTO notebook_reviews(source,series,batch,version,ids) VALUES(?,?,?,1,?)')
    .run(sourceId,series,next.batch-1,JSON.stringify(keep));
}
