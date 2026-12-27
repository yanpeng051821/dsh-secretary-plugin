import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { inheritReviews } from '../src/notebook-review.mjs';
import { inheritEdits } from '../src/session-notebook-edits.mjs';
import { SessionNotebooks } from '../src/session-notebooks.mjs';

const sourceId='test',series='notes';
const position={sourceId,series,batch:0};
const item=id=>({id,at:id,day:'2026-12-18',title:'预约规则',body:'仅开放北馆。',refs:[id],
  facts:[{refs:[id],day:'2026-12-18',body:'南馆暂不参与。'}]});
const edition=()=>({
  title:'图书馆预约',lead:'试点',batch:1,items:{201:item(201),301:item(301)},
  main:[{title:'预约',parts:[{title:'名额',ids:[201]}]},{title:'核对',parts:[{title:'按周',ids:[301]}]}],
});
function fixture(t,sources,ctx){
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  return new SessionNotebooks({db,read:()=>({sources:{test:{kind:'dsh',locator:'test',title:'试点'}}})},sources,ctx);
}
function prepare(t,{edits=[],change=()=>{},seriesKey=series}={}){
  const a=edition(),b=edition(),books=fixture(t);
  b.batch=2;
  change(b);
  books.record(sourceId,seriesKey,a);
  const args={...position,series:seriesKey};
  if(edits.length)books.edit({...args,version:0,changes:edits});
  for(const [version,id] of [201,301].entries())
    books.review({...args,id,checked:true,version,editVersion:edits.length?1:0});
  books.record(sourceId,seriesKey,b);
  inheritEdits(books.db,sourceId,seriesKey,a,b);
  return {a,b,books};
}
test('增量核对按原始小节、归属、依据逐一比对。任何一处变化仅撤销对应小节',t=>{
  const cases=[
    ['标题',b=>b.items[201].title+='（修订）'],
    ['正文',b=>b.items[201].body='北馆和南馆都开放。'],
    ['日期',b=>b.items[201].day='2026-12-19'],
    ['起点',b=>b.items[201].at=110],
    ['依据',b=>b.items[201].refs.push(500)],
    ['核对项',b=>b.items[201].facts[0].body='南馆参与。'],
    ['核对项引用',b=>b.items[201].facts[0].refs=[501]],
    ['辅助归属',b=>b.support=[201]],
    ['主线',b=>b.main[0].title='另一个试点'],
    ['章节',b=>b.main[0].parts[0].title='预约名额'],
    ['移动',b=>b.main[1].parts.push(b.main.shift().parts[0])],
    ['重编',b=>{b.items[210]={...b.items[201],id:210};delete b.items[201];b.main[0].parts[0].ids=[210];}],
    ['删除',b=>{delete b.items[201];b.main.shift();}],
  ];
  for(const [name,change] of cases){
    const {books,a,b}=prepare(t,{change});
    inheritReviews(books.db,sourceId,series,a,b);
    const [prior,next]=books.read(sourceId).book.batches;
    assert.deepEqual(prior.reviewedIds,[201,301],name);
    assert.deepEqual(next.reviewedIds,[301],name);
    assert.equal(next.reviewVersion,1,name);
  }
});

test('新增同级内容可沿用标记。人工改名或修改若未同步则重新核对，单次读取与小节数量无关',t=>{
  const append=b=>{b.items[501]=item(501);b.main[0].parts[0].ids.push(501);};
  const title={kind:'item',id:201,title:'人工限定的名额'};
  for(const [edit,change,expected] of [
    [title,append,[201,301]],
    [{kind:'main',index:0,title:'北馆预约'},append,[301]],
    [{kind:'part',index:0,part:0,title:'每周名额'},append,[301]],
    [{kind:'part',index:0,part:0,title:'每周名额'},undefined,[201,301]],
    [title,b=>b.main.reverse(),[201,301]],
  ]){
    const {books,a,b}=prepare(t,{edits:[edit],change});
    const statements=[];
    inheritReviews({prepare(sql){statements.push(sql);return books.db.prepare(sql);}},sourceId,series,a,b);
    assert.equal(statements.length,2);
    assert.ok(!statements.join('').includes('notebook_editions'));
    const next=books.read(sourceId).book.batches[1];
    assert.deepEqual(next.reviewedIds,expected);
  }
  const {books,a,b}=prepare(t,{edits:[title]});
  books.db.prepare('DELETE FROM notebook_edits WHERE batch=1').run();
  inheritReviews(books.db,sourceId,series,a,b);
  assert.deepEqual(books.read(sourceId).book.batches[1].reviewedIds,[301]);
});

test('不同来源、独立版本和跨批跳跃没有承接关系，不能沿用核对标记',t=>{
  const {books,a,b}=prepare(t);
  inheritReviews(books.db,'other',series,a,b);
  inheritReviews(books.db,sourceId,'independent',a,b);
  inheritReviews(books.db,sourceId,series,a,{...b,batch:3});
  assert.equal(books.db.prepare('SELECT count(*) AS n FROM notebook_reviews').get().n,1);
});

test('真实发布事务中的核对延续、失败回滚、重试和独立全量隔离。模型只见合成原文',async t=>{
  const messages=['图录纸张'.repeat(420),'图录纸张定为白卡纸。'];
  const inputs=[];
  const sources={fullIndex:{withSource:async(_source,fn)=>fn({
    count:messages.length,fingerprint:n=>'synthetic-'+n,
    get:n=>({message:{role:'user',time:Date.UTC(2026,7,4,0,0,n),text:messages[n]}}),
  })}};
  const books=fixture(t,sources,{llm:{async *stream(req){
    const data=JSON.parse(req.messages[0].content[0].text);
    inputs.push(data);
    const response=data.question?{answer:data.rows.at(-1).body,refs:[data.rows.length]}:
      data.notes?{title:'图录印刷',lead:data.rows.at(-1).body.slice(-50),refs:[data.rows.length]}:
      data.sections?{chapters:[['印刷','图录纸张',data.sections.map(x=>x.index)]]}:
      {sections:[{title:'图录纸张',body:data.rows.at(-1).body.slice(-50),refs:data.rows.map(x=>x.index),facts:[]}]};
    yield {type:'text-delta',text:JSON.stringify(response)};
    yield {type:'finish',reason:{kind:'stop'}};
  }}});
  async function run(mode,stage='published'){
    books.start({sourceId,mode,authorized:true});
    await books.active.promise;
    assert.equal(books.status(sourceId).job.stage,stage,books.status(sourceId).job.message);
  }
  await run('full');
  const {series:key,book}=books.read(sourceId),[fixed,tail]=Object.values(book.batches[0].items);
  const args={sourceId,series:key,batch:0};
  books.edit({...args,version:0,changes:[{kind:'item',id:fixed.id,title:'本地校订'}]});
  for(const [version,{id}] of [fixed,tail].entries())books.review({...args,id,checked:true,version,editVersion:1});
  messages.push('图录纸张改为铜版纸。');
  books.db.exec(`CREATE TEMP TRIGGER fail_review BEFORE INSERT ON notebook_reviews WHEN NEW.batch=1
    BEGIN SELECT RAISE(ABORT,'simulated failure'); END`);
  await run('incremental','error');
  assert.equal(books.read(sourceId).book.batches.length,1);
  assert.equal(books.db.prepare('SELECT count(*) AS n FROM notebook_edits WHERE batch=1').get().n,0);
  const calls=inputs.length;
  books.db.exec('DROP TRIGGER fail_review');
  await run('incremental');
  assert.equal(inputs.length,calls,'发布回滚后可复用包括末步归纳在内的全部回执');
  const [prior,next]=books.read(sourceId).book.batches;
  assert.deepEqual(prior.reviewedIds,[fixed.id,tail.id]);
  assert.deepEqual(next.reviewedIds,[fixed.id]);
  assert.equal(next.items[fixed.id].title,'本地校订');
  assert.match(next.items[tail.id].body,/铜版纸/);
  assert.match(prior.finalReview.answer,/白卡纸/);
  assert.match(next.finalReview.answer,/铜版纸/);
  assert.deepEqual(next.finalReview.refs,[tail.id]);
  books.review({...args,id:fixed.id,checked:false,version:2,editVersion:1});
  assert.deepEqual(books.read(sourceId).book.batches[1],next);
  await run('full');
  assert.deepEqual(books.read(sourceId).book.batches[0].reviewedIds,[]);
  assert.deepEqual(books.read(sourceId,key).book.batches[1],next);
  assert.doesNotMatch(JSON.stringify(inputs),/本地校订|reviewedIds|reviewVersion/);
  assert.doesNotMatch(JSON.stringify(books.db.prepare('SELECT document FROM notebook_editions').all()),/本地校订|reviewedIds|reviewVersion/);
});
