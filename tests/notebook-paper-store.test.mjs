import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { SessionNotebooks } from '../src/session-notebooks.mjs';
import { installPaperStore, listNotebookPapers, saveNotebookPaper } from '../src/notebook-paper-store.mjs';

const scope = { sourceId: 'test', series: 'v1', batch: 0 };
function fixture(t, fullIndex) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  installPaperStore(db);
  const sources = { test: {kind:'dsh', locator:'dsh-x'}, other: {kind:'dsh', locator:'dsh-y'} };
  return new SessionNotebooks({ db, read: () => ({ sources }) }, { fullIndex });
}
const edition = {
  title: '试点', batch: 1, lead:'试点手册',
  main: [{ title: '馆藏', parts: [{ title: '首周', ids: [101,201] }] }],
  items: {
    101: { id:101, at:1, title:'开放日', body:'这周开放。', refs:[1], facts:[] },
    201: { id:201, at:2, title:'回访', body:'预约下周回访。', refs:[2], facts:[] },
  },
  docFiles: [
    {name:'../private/手册.md',text:'# 手册',ids:[101]},
    {name:'手册.md',text:'# 手册',ids:[201,999]},
    {name:'其他.txt',text:'纯文本'},
  ],
};

test('仅列出该版 Markdown，合并同名同内容的关联小节，不打开任何路径', async t => {
  let calls=0;
  const books=fixture(t,{withSource(){calls++;}});
  books.record('test','v1',edition);
  const {files} = await listNotebookPapers(books,scope);
  assert.equal(calls,0);
  assert.match(files[0].id,/^[0-9a-f]{64}$/u);
  assert.deepEqual(files,[{id:files[0].id,name:'手册.md',format:'md',text:'# 手册',ids:[101,201],version:0}]);
  assert.equal(books.db.prepare('SELECT count(*) AS n FROM notebook_papers').get().n,0);
});

test('文稿副本按会话、系列和批次隔离，样本全量与增量互不覆盖', async t => {
  const books=fixture(t);
  books.record('test','v1',edition);
  books.record('test','v1',{...edition,batch:2});
  books.record('test','v2',edition);
  books.record('other','v1',edition);
  books.record('test','sample',{batches:[edition],full:edition},{sample:true});
  const original=books.read('test','v1');
  const {id}=(await listNotebookPapers(books,scope)).files[0];
  const update={id,text:'# 本机副本\n\n**修改**',version:0};
  const saved=await saveNotebookPaper(books,{...scope,...update});
  assert.deepEqual(saved,{...update,version:1});
  assert.deepEqual(books.read('test','v1'),original);
  assert.deepEqual(JSON.parse(books.db.prepare('SELECT document FROM notebook_editions WHERE rev=1').get().document),edition);
  const ids=new Set([id]);
  for (const key of [{sourceId:'other'},{series:'v2'},{batch:1},{series:'sample',batch:-1},{series:'sample',batch:0}]) {
    const args={...scope,...key};
    const file=(await listNotebookPapers(books,args)).files[0];
    assert.ok(!ids.has(file.id));
    ids.add(file.id);
    assert.equal(file.text,'# 手册');
    await assert.rejects(saveNotebookPaper(books,{...args,...update}),{code:'missing'});
  }
});

test('同一版首次并发保存和后续编辑都拒绝旧窗口覆盖', async t => {
  const books=fixture(t);
  books.record('test','v1',edition);
  const {id}=(await listNotebookPapers(books,scope)).files[0];
  const args={...scope,id,version:0,text:'# 第一稿'};
  const results=await Promise.allSettled([saveNotebookPaper(books,args),saveNotebookPaper(books,{...args,text:'# 第二稿'})]);
  assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
  assert.equal(results.find(r=>r.status==='rejected').reason.code,'conflict');
  const updated=await saveNotebookPaper(books,{...args,version:1,text:'# 定稿'});
  assert.equal(updated.version,2);
  await assert.rejects(saveNotebookPaper(books,{...args,version:1}),{code:'conflict'});
  assert.equal((await listNotebookPapers(books,scope)).files[0].text,'# 定稿');
});

test('按版本游标提取，复用扫描结果，原会话离线后仍能读写保存的文稿', async t => {
  let scans=0;
  const checkpoint={cursor:1,fingerprint:'test-prefix'};
  const messages=['开馆','说明.md\n```markdown\n# 说明\n第一段\n```','新版.md\n```md\n# 新版\n```'];
  const view={count:messages.length,get(i) {
    const text=messages[i];
    return {message:{role:'assistant',text},evidence:{text}};
  }};
  const books=fixture(t,{async withSource(source,fn,opts) {
    assert.deepEqual(opts,{checkpoint});
    assert.equal(source.locator,'dsh-x');
    scans++;
    return fn(view);
  }});
  books.record('test','v1',{...edition,checkpoint,docFiles:[]});
  const [first,second]=await Promise.all([listNotebookPapers(books,scope),listNotebookPapers(books,scope)]);
  assert.deepEqual(first,second);
  const {id}=first.files[0];
  assert.deepEqual(first.files,[{id,name:'说明.md',text:'# 说明\n第一段',format:'md',ids:[201],version:0}]);
  await saveNotebookPaper(books,{...scope,id,text:'本机修改',version:0});
  assert.equal(scans,1);
  const offline=new SessionNotebooks(books.store,{fullIndex:{async withSource(){throw Error('/private/secret.txt');}}});
  const result=await listNotebookPapers(offline,scope);
  assert.match(result.issue,/原会话/u);
  assert.doesNotMatch(result.issue,/private/u);
  assert.deepEqual(result.files,[{...first.files[0],text:'本机修改',version:1}]);
  await saveNotebookPaper(offline,{...scope,id,text:'离线修改',version:1});
  assert.equal((await listNotebookPapers(books,scope)).files[0].text,'离线修改');
});

test('同一份内嵌和提取文稿合并，没有引用时只关联正文中完整且唯一的文件名', async t => {
  const text = '手册.md\n```markdown\n# 手册\n```';
  const books=fixture(t,{async withSource(source,fn) {
    return fn({count:1,get:()=>({message:{role:'assistant',text},evidence:{text}})});
  }});
  books.record('test','v1',{...edition,checkpoint:{cursor:0,fingerprint:'fixed'},
    items:{
      101:{...edition.items[101],body:'`馆藏.md` 与 `阅读.md`'},
      201:{...edition.items[201],body:'`新馆藏.md` 与 `阅读.md`'},
    },
    docFiles:[
      {name:'手册.md',text:'# 手册',ids:[201]},
      {name:'馆藏.md',text:'记录'},
      {name:'a/阅读.md',text:'第一份'},
      {name:'b/阅读.md',text:'第二份'},
    ],
  });
  const {files}=await listNotebookPapers(books,scope);
  assert.deepEqual(files.map(f=>[f.name,f.ids]),[['手册.md',[201,101]],['馆藏.md',[101]],['阅读.md',[]],['阅读.md',[]]]);
});

test('校验会话和版本绑定，拒绝外部路径、任意 ID 及异常正文', async t => {
  const books=fixture(t);
  books.record('test','v1',edition);
  const {id}=(await listNotebookPapers(books,scope)).files[0];
  const args={...scope,id,version:0,text:'测试'};
  for (const patch of [{sourceId:'not-linked'},{series:'v2'},{batch:1},{batch:-1},{id:'a'.repeat(64)}]) {
    await assert.rejects(saveNotebookPaper(books,{...args,...patch}),{code:'missing'});
  }
  for (const patch of [{sourceId:0},{batch:-2},{version:-1},{version:1.1},{path:'/tmp/demo.md'},{id:'../demo.md'},
    {text:'a\0b'},{text:'\ud800'},{text:[]}]) {
    await assert.rejects(saveNotebookPaper(books,{...args,...patch}),{code:'invalid'});
  }
  await assert.rejects(saveNotebookPaper(books,{...args,text:'a'.repeat(500001)}),{code:'too-large'});
  assert.equal(books.db.prepare('SELECT count(*) AS n FROM notebook_papers').get().n,0);
  const text='a'.repeat(500000);
  await saveNotebookPaper(books,{...args,text});
  assert.equal((await listNotebookPapers(books,scope)).files[0].text.length,text.length);
});
