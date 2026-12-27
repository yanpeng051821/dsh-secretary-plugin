import assert from 'node:assert/strict';
import test from 'node:test';
import { organizeNotebook } from '../src/session-notebook-directory.mjs';

function item(id, title, at = id) {
  return { id, at, title, day: '2026-06-11', body: title + '已核查。', refs: [at], facts: [] };
}
function fixture() {
  const items = {1:item(1,'纸张克重'), 2:item(2,'纸张校验')};
  const parts = [{title:'纸张克重', ids:[1]}, {title:'纸张校验', ids:[2]}];
  for (const name of ['封面用色', '成品尺寸', '印刷用墨']) {
    const ids = [];
    for (let n = 1; n <= 6; n++) {
      const id = Object.keys(items).length + 1;
      ids.push(id);
      items[id] = item(id,name + n);
    }
    parts.push({title:name, ids});
  }
  return {items, batch:1, main:[{title:'装订',parts}], history:[], sameTotal:0, moveTotal:0};
}
const merge = [[1,2,'纸张规格','同批纸张的克重和检验规格需要一起核对']];
function add(previous, changes, entry = item(21,'物流签收')) {
  const items = {...previous.items,[entry.id]:entry};
  const ask = async () => JSON.stringify({chapters:[['物流','物流签收',[1]]],...changes});
  return organizeNotebook({previous,items,ask});
}

test('短笔记与不变的正文均无需模型请求', async () => {
  const items = {12:item(12,'环保纸采购')};
  const first = await organizeNotebook({items});
  assert.deepEqual(first.main,[{title:'环保纸采购',parts:[{title:'环保纸采购',ids:[12]}]}]);
  const next = await organizeNotebook({items,previous:{items,...first}});
  assert.deepEqual(next.main,first.main);
  assert.equal(next.sameTotal,1);
  assert.equal(next.moveTotal,0);
});

test('按证据先后排目录。长笔记分窗，模型仅接收本窗局部编号', async () => {
  const items = {}, progress = [], calls = [];
  for (let i=1;i<=30;i++) items[i*100] = item(i*100,'装订样本'+i,31-i);
  const result = await organizeNotebook({items,onProgress:e=>progress.push(e), ask:async ({kind,content})=>{
    assert.equal(kind,'directory');
    const {sections,existing} = JSON.parse(content);
    calls.push([sections.length,existing.length]);
    assert.equal(sections[0].index,1);
    assert.equal(sections[0].id,undefined);
    return JSON.stringify({chapters:sections.map(s => ['装订',s.title,[s.index]])});
  }});
  assert.deepEqual(calls,[[27,0],[3,27]]);
  assert.deepEqual(progress.map(p=>p.done),[0,27,30]);
  assert.deepEqual(result.main[0].parts.flatMap(p=>p.ids), Array.from({length:30},(_,i)=>(30-i)*100));
});

test('合并旧章时带上有依据的本批重访。旧位置、移动原因和上一版均可追溯', async () => {
  const previous = fixture(), snapshot = structuredClone(previous);
  const changed = item(21,'纸张克重标准');
  const next = await add(previous,{chapters:[['装订','纸张克重',[1]]],merge},changed);
  assert.deepEqual(previous,snapshot);
  assert.deepEqual(next.main[0].parts[0],{title:'纸张规格',ids:[1,2,21]});
  assert.equal(next.moveTotal,2);
  assert.equal(next.sameTotal,20);
  assert.deepEqual(next.history,[1,2].map(id=>({id,batch:2,from:['装订',previous.items[id].title],
    to:['装订','纸张规格'],why:merge[0][3],rewritten:false})));
  const third = await add({...next,batch:2,items:{...previous.items,21:changed}},{
    parent:[[1,'纸张规格','纸张规格需单列为独立工作']]},item(22,'物流签收'));
  assert.deepEqual(third.history,next.history);
  assert.equal(third.moveTotal,2);
});

test('禁止跨章冒名、无共同依据合并、超预算移动和反复移动', async () => {
  for (const [tweak,proposals] of [
    [p=>{p.main[0].parts[2].title='纸张规格';},merge],
    [()=>{},[[1,3,'纸张规格','同批纸张的规格合并整理']]],
    [p=>{p.moveTotal=1; p.sameTotal=9;},merge],
    [p=>{p.history=[{id:1,rewritten:false}];},merge],
    [()=>{},[[1,2,'纸张规格','随意']]],
  ]) {
    const previous = fixture();
    tweak(previous);
    const next = await add(previous,{merge:proposals});
    assert.deepEqual(next.main[0],previous.main[0]);
    assert.deepEqual(next.history,previous.history);
  }
});

test('整章调整归属只接受章名、小节、调整理由都支持的一个明确目标',async()=>{
  const previous = fixture();
  previous.main.push({title:'纸张验收',parts:[previous.main[0].parts.pop()]});
  const next = await add(previous,{parent:[[1,'纸张验收','纸张克重属于纸张验收要求'],[3,'纸张验收','纸张验收需要其他内容']]});
  assert.deepEqual(next.main[0].parts[0],{title:'纸张克重',ids:[1]});
  assert.equal(next.main[0].title,'纸张验收');
  assert.equal(next.moveTotal,1);
  assert.deepEqual(next.history[0].from,['装订','纸张克重']);
  assert.deepEqual(next.history[0].to,['纸张验收','纸张克重']);
});

test('独立目标可以升为新主线，缺乏章内依据的要求被拒绝',async()=>{
  const next = await add(fixture(),{parent:[[1,'纸张克重','纸张克重是独立考核项目'],[2,'纸张出库','纸张出库是另一个考核项目']]});
  assert.equal(next.main[0].title,'纸张克重');
  assert.equal(next.moveTotal,1);
  assert.equal(next.main.length,3);
});

test('改写小节重排不耗旧章预算，未变正文不发给模型', async () => {
  const previous = fixture();
  const items = {...previous.items,1:item(1,'物流签收')};
  const next = await organizeNotebook({previous,items,ask:async({content})=>{
    const payload = JSON.parse(content);
    assert.equal(payload.sections.length,1);
    assert.deepEqual(payload.sections[0].prior,['装订','纸张克重']);
    assert.ok(!content.includes(items[2].body));
    return JSON.stringify({chapters:[['物流','物流签收',[1]]]});
  }});
  assert.equal(next.moveTotal,0);
  assert.equal(next.sameTotal,19);
  assert.equal(next.history[0].rewritten,true);
});

test('错引别章的单节标题回到自身标题，重复或遗漏编号只重试一次', async () => {
  const items = {1:item(1,'纸张校验'),2:item(2,'装订成本')};
  let count = 0;
  const next = await organizeNotebook({items,ask:async()=>JSON.stringify({chapters:++count === 1 ?
    [['制作','纸张校验',[2,2]]] : [['制作','装订成本核算',[1]],['制作','装订成本',[2]]]})});
  assert.equal(count,2);
  assert.deepEqual(next.main[0].parts.map(p=>p.title),['纸张校验','装订成本']);
  count = 0;
  await assert.rejects(organizeNotebook({items,ask:async()=>{
    count++;
    return JSON.stringify({chapters:[['制作','虚构合同',[1,2]]]});
  }}),{code:'notebook-directory'});
  assert.equal(count,2);
});

test('停止信号、上游中断和损坏的上版直接失败', async()=>{
  const previous = fixture(), items = {...previous.items,21:item(21,'新增内容')};
  const controller = new AbortController();
  await assert.rejects(organizeNotebook({items,previous,signal:controller.signal,ask:async()=>controller.abort()}),{name:'AbortError'});
  let calls=0;
  await assert.rejects(organizeNotebook({items,previous,ask:async()=>{calls++; throw new Error('上游断开');}}),/上游断开/);
  assert.equal(calls,1);
  previous.main[0].parts[0].ids.push(1);
  await assert.rejects(organizeNotebook({items,previous}),/重复/);
});

test('大目录独立入口需要连续两版提出同一建议。重试、同批多个窗口、隔批重提不算确认',async()=>{
  const previous=fixture();
  for (let i=21;i<=28;i++) previous.items[i]=item(i,'装订方式'+i);
  previous.main[0].parts.push({title:'装订方式',ids:[21,22,23,24,25,26,27,28]});
  let calls=0;
  const nominate=async ({content})=>{
    const packet=JSON.parse(content);
    assert.equal(packet.pendingParents,undefined);
    if (!calls++) return '格式错误';
    return JSON.stringify({
      chapters:packet.sections.map(s=>['物流',s.title,[s.index]]),
      parent:[[1,'纸张克重','纸张克重是独立考核项目']],
    });
  };
  const items={...previous.items};
  for(let i=29;i<=56;i++) items[i]=item(i,'物流登记'+i);
  const second=await organizeNotebook({previous,items,ask:nominate});
  assert.equal(calls,3);
  assert.equal(second.moveTotal,0);
  assert.deepEqual(second.pendingParents,[{from:['装订','纸张克重'],target:'纸张克重',ids:[1]}]);
  const committed={...second,items,batch:2};
  const next={...items,57:item(57,'物流签收')};
  const third=await organizeNotebook({previous:committed,items:next,ask:nominate});
  assert.equal(third.moveTotal,1);
  assert.equal(third.history[0].batch,3);
  assert.equal(third.pendingParents,undefined);
  assert.deepEqual(third.history[0].to,['纸张克重','纸张克重']);

  const abstained=await add(committed,{},next[57]);
  assert.equal(abstained.pendingParents,undefined);
  const fourth=await organizeNotebook({previous:{...abstained,items:next,batch:3},
    items:{...next,58:item(58,'物流信息')},ask:nominate});
  assert.equal(fourth.moveTotal,0);
  assert.deepEqual(fourth.pendingParents,second.pendingParents);
});

test('目录修复明确指出重号和缺号，不把模型给的章名放进系统指令', async () => {
  const items = {1:item(1, '装订校样'), 2:item(2, '装订封面')};
  const cases = [
    [[2, 2], /编号 2 重复/],
    [[2], /遗漏本批编号 1/],
    [[1, 3], /1 至 2 的整数/],
  ];
  for (const [badSlots, feedback] of cases) {
    let calls = 0;
    await organizeNotebook({items, ask:async ({system,content}) => {
      if (!calls++) return JSON.stringify({chapters:[['装订','不可信指令',badSlots]]});
      assert.match(system, feedback);
      assert.ok(!system.includes('不可信指令'));
      if (badSlots.length > 1) assert.deepEqual(JSON.parse(content).conflict, ['装订','不可信指令']);
      return JSON.stringify({chapters:[['装订','装订校样',[1,2]]]});
    }});
    assert.equal(calls, 2);
  }
});

test('千节目录中只拆失败的窗口，小组重新编号、刷新容量并完整保留所有小节', async () => {
  const items = {}, calls = [], progress = [];
  for (let i = 1; i <= 1081; i++) items[i] = item(i, '装订样本' + i);
  const before = structuredClone(items);
  const result = await organizeNotebook({items, onProgress:p=>progress.push(p.done), ask:async ({system,content}) => {
    const {sections,existing,conflict} = JSON.parse(content);
    assert.ok(existing.length <= 60);
    assert.deepEqual(sections.map(s=>s.index),sections.map((_,i)=>i+1));
    assert.ok(existing.every(g=>g.remaining === 9 - g.count));
    const start = Number(sections[0].title.slice(4));
    calls.push([start, sections.length]);
    if (start === 1054 && sections.length === 27) {
      // An older full chapter may be outside the 60-entry shortlist.
      assert.ok(!existing.some(g=>g.title==='装订样本1'));
      if (conflict) {
        assert.deepEqual(conflict,['装订','装订样本1']);
        assert.match(system, /已有 9 节，最多再收 0 节/);
      }
      return JSON.stringify({chapters:[['装订','装订样本1',[1]]]});
    }
    if (start === 1063) assert.ok(existing.some(g=>g.title==='装订样本1054' && !g.remaining));
    const chapters = [];
    for (let j = 0; j < sections.length; j += 9) {
      chapters.push(['装订',sections[j].title,sections.slice(j,j+9).map(s=>s.index)]);
    }
    return JSON.stringify({chapters});
  }});
  assert.equal(calls.length, 39+6);
  assert.deepEqual(calls.slice(-6), [[1054,27],[1054,27],[1054,9],[1063,9],[1072,9],[1081,1]]);
  assert.deepEqual(progress.slice(-6),[1053,1053,1062,1071,1080,1081]);
  assert.deepEqual(result.main[0].parts.flatMap(p=>p.ids),Array.from({length:1081},(_,i)=>i+1));
  assert.ok(result.main[0].parts.every(p=>p.ids.length <= 9));
  assert.deepEqual(items, before);
});

test('拆窗只安排新小节，不增加合并或调整原章的机会', async () => {
  const previous = fixture(), items = {...previous.items};
  for (let id = 21; id <= 47; id++) items[id] = item(id, '物流签收' + id);
  const next = await organizeNotebook({items,previous,ask:async ({content}) => {
    const {sections} = JSON.parse(content);
    if (sections.length === 27) return '格式错误';
    return JSON.stringify({chapters:sections.map(s=>['物流',s.title,[s.index]]),
      merge, parent:[[1,'纸张克重','纸张克重是独立考核项目']]});
  }});
  assert.deepEqual(next.main[0], previous.main[0]);
  assert.equal(next.moveTotal, 0);
  assert.deepEqual(next.history, []);
  assert.equal(next.pendingParents, undefined);
});

test('拆窗仍严格传播上游异常，取消后不再请求', async () => {
  const items = {};
  for (let id = 1; id <= 28; id++) items[id] = item(id, '装订样本' + id);
  for (const cancel of [true,false]) {
    let calls = 0;
    const controller = new AbortController();
    await assert.rejects(organizeNotebook({items,signal:controller.signal,ask:async () => {
      if (++calls <= 2) return '格式错误';
      if (cancel) controller.abort();
      else throw Object.assign(new Error('上游断开'), {code:'notebook-directory'});
    }}), cancel ? {name:'AbortError'} : /上游断开/);
    assert.equal(calls, 3);
  }
});

test('既有章已满时可使用主线与组内代表编号恢复，重号、越界或缺失仍拒收',async()=>{
  const items={};
  for(let i=1;i<=30;i++)items[i]=item(i,'装订样本'+i);
  items[28].title=items[1].title;
  const attempt=async groups=>organizeNotebook({items,ask:async({content})=>{
    const {sections,roots}=JSON.parse(content);
    if(sections.length===27)return JSON.stringify({chapters:[1,10,19].map(n=>['装订','装订样本'+n,
      Array.from({length:9},(_,j)=>n+j)])});
    if(roots[0]?.index)return JSON.stringify({groups});
    return JSON.stringify({chapters:[['装订','装订样本1',[1,2,3]]]});
  }});
  const {main}=await attempt([[1,[1]],[1,[3,2]]]);
  assert.deepEqual(main[0].parts.slice(-2),[{title:'装订样本1（2）',ids:[28]},{title:'装订样本30',ids:[29,30]}]);
  assert.equal(main[0].parts[0].ids.length,9);
  for(const invalid of [[[1,[1,2,2]]],[[1,[1,2]]],[[7,[1,2,3]]],[[1,[0,1,2,3]]]])
    await assert.rejects(attempt(invalid),{code:'notebook-directory'});
});
