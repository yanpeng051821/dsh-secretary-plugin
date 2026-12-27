import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { getStudio, saveStudio, studioSource } from '../src/notebook-studios.mjs';
import { SessionNotebooks } from '../src/session-notebooks.mjs';

const doc = n=>({
 title:'北馆 & 南馆',lead:'开放试点',batch:n,
 items:{1:{id:1,day:'2026-11-08',title:'试点结果 <img src=x>',body:'本批正文 '+n,facts:[{day:'2026-11-08',body:'核对记录'}]}},
 main:[{title:'北馆',parts:[{title:'名额调整',ids:[1]}]}]
});
const fixture=t=>{
 const db=new DatabaseSync(':memory:');
 t.after(()=>db.close());
 const host=new SessionNotebooks({db,read:()=>({sources:{a:{},b:{},c:{}}})});
 host.record('a','one',doc(1));host.record('a','one',doc(2));host.record('a','two',doc(1));
 host.record('b','one',doc(1));host.record('c','one',{batches:[doc(1),doc(2)],full:doc(9)},{sample:true});
 return host;
};
const base={sourceId:'a',series:'one',batch:0,mode:'markmap'};
const one={version:1,markdown:'# 已编辑'};
test('outline imports body and checks as notes and keeps title markup inert',()=>{
 const {tree,markdown}=studioSource(doc(1));
 assert.equal(tree.children.length,1);
 assert.match(tree.children[0].data.note,/本批正文 1/);
 assert.match(tree.children[0].data.note,/核对记录/);
 assert.equal(markdown.includes('<img'),false);
 assert.equal(markdown.includes('正文'),false);
});
test('新画布使用最终笔记，切换到专题结构后仍能读取原来保存的两种草稿',t=>{
 const host=fixture(t);
 const simple={...base,mode:'simple'};
 const older={root:getStudio(host,simple).tree};
 saveStudio(host,{...simple,version:0,draft:older});
 saveStudio(host,{...base,version:0,draft:one});
 const synthesis={groups:[{title:'开放计划',topics:[{title:'试点',questions:[
   {title:'何时开放？',answer:'核对名额后开放。',refs:[1],ids:[1]},
 ]}]}],receipt:{calls:99}};
 host.db.prepare('INSERT INTO notebook_syntheses(rev,run,content) VALUES(?,?,?)')
   .run(1,'review',JSON.stringify(synthesis));
 for(const [args,draft] of [[base,one],[simple,older]]){
   const loaded=getStudio(host,args);
   assert.equal(loaded.version,1);
   assert.deepEqual(loaded.draft,draft);
   assert.equal(loaded.markdown,'# 北馆 &amp; 南馆\n\n## 开放计划\n\n### 试点\n\n#### 何时开放？');
   assert.equal(loaded.tree.children[0].children[0].children[0].data.note,'核对名额后开放。');
   assert.doesNotMatch(JSON.stringify(loaded.tree),/本批正文|receipt|refs/);
   saveStudio(host,{...args,version:1,draft:null});
   const restored=getStudio(host,args);
   assert.equal(restored.draft,null);
   assert.deepEqual(restored.tree,loaded.tree);
 }
});
test('单章结论进入画布根节点，原有正文和核对要点保留在小节',()=>{
 const item=doc(1);
 item.finalReview={answer:'试点结束后统计人数。',refs:[1]};
 const {tree}=studioSource(item);
 assert.equal(tree.data.note,item.finalReview.answer);
 assert.match(tree.children[0].data.note,/本批正文 1/);
 assert.match(tree.children[0].data.note,/核对记录/);
});
test('writing never mutates the notebook or a different batch, source, series or editor',t=>{
 const host=fixture(t),before=host.read('a','one');
 const result=saveStudio(host,{...base,version:0,draft:one});
 assert.equal(result.version,1);
 assert.deepEqual(getStudio(host,base).draft,one);
 for(const other of [{batch:1},{series:'two'},{sourceId:'b'},{mode:'simple'}])
   assert.equal(getStudio(host,{...base,...other}).draft,null);
 assert.deepEqual(host.read('a','one'),before);
});
test('sample full and incremental are distinct, non-destructive draft targets',t=>{
 const host=fixture(t),sample={...base,sourceId:'c',batch:-1};
 assert.match(getStudio(host,sample).tree.children[0].data.note,/本批正文 9/);
 saveStudio(host,{...sample,version:0,draft:one});
 assert.equal(getStudio(host,{...sample,batch:0}).draft,null);
 const simple={...sample,mode:'simple',batch:1};
 const root=getStudio(host,simple).tree;
 saveStudio(host,{...simple,version:0,draft:{root}});
 assert.deepEqual(getStudio(host,simple).draft.root,root);
});
test('duplicate tabs, stale restore and invalid references cannot overwrite edits',t=>{
 const host=fixture(t);
 const save=(version,draft=one)=>saveStudio(host,{...base,version,draft});
 save(0);
 assert.throws(()=>save(0),{code:'conflict'});
 save(1,null);
 assert.throws(()=>save(1),{code:'conflict'});
 assert.deepEqual([getStudio(host,base).draft,getStudio(host,base).version],[null,2]);
 for(const invalid of [{sourceId:'d'},{batch:2},{batch:-1},{mode:'../simple'},{series:'wrong'},{batch:0.5}])
   assert.throws(()=>getStudio(host,{...base,...invalid}));
 assert.throws(()=>save(2,{markdown:'a'.repeat(4200000)}),{code:'too-large'});
 assert.throws(()=>save(2,JSON.parse('{"markdown":"ok","__proto__":{}}')),{code:'invalid'});
 assert.equal(getStudio(host,base).version,2);
});
