import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSessionNotebook } from '../src/session-notebook-engine.mjs';

const row = (n, name, body, day = '2026-10-01') => ({ n, name, day, body });
const rows = [
  row(5, '用户', '导出表格先做哪一项？'),
  row(19, '助手', '导出表格先核对数字，特别是日期格式。'),
  row(20, '用户', '先检查日期格式，暂不发布。', '2026-10-02'),
];
const section = { title: '导出表格', body: '导出表格需要核对数字与日期格式。', refs: [2, 1],
  facts: [['特别核对日期格式。', 2]] };
function fake(log = [], handler) {
  return async req => {
    const packet = JSON.parse(req.content);
    log.push({ ...req, packet });
    const override = handler?.(req.kind, packet, log);
    if (override !== undefined) return typeof override === 'string' ? override : JSON.stringify(override);
    switch (req.kind) {
      case 'read':
        return JSON.stringify({ sections: [{ ...section, refs: packet.rows.map(r => r.index), facts: [] }] });
      case 'review':
        return JSON.stringify({ sections: packet.draft });
      case 'directory':
        return JSON.stringify({ chapters: [['导出表格', '导出表格', packet.sections.map(x => x.index)]] });
      case 'lead':
        return JSON.stringify({ title: '表格交付', lead: '导出表格先核对日期格式，暂不发布。',
          refs: [1, packet.rows.length] });
      default:
        throw Error('不应请求的步骤');
    }
  };
}

test('分段写作和回读引用局部编号，保存时映射为原文位置及对应日期', async () => {
  const log = [], steps = [];
  const ask = fake(log, (kind, packet) => {
    if (kind === 'read') return { sections: [section] };
    if (kind === 'review') {
      assert.deepEqual(packet.draft[0].refs, [1, 2]);
      return { sections: [{ ...section, body: '先核对日期格式，暂不发布。', refs: [3, 1, 2],
        facts: [['先核对日期格式，暂不发布。', 3], ...section.facts, ...section.facts] }] };
    }
  });
  const doc = await buildSessionNotebook({ rows, ask, onProgress: p => steps.push(p) });
  assert.deepEqual(log.map(x => x.kind), ['read', 'review', 'lead']);
  assert.deepEqual(log[0].packet.rows.map(x => x.index), [1, 2, 3]);
  assert.equal(doc.batch, 1);
  assert.equal(doc.cursor, 20);
  assert.equal(doc.until, '2026-10-02');
  assert.equal(doc.title, '表格交付');
  assert.deepEqual(doc.leadRefs, [5, 20]);
  assert.deepEqual(doc.items[501], {
    id: 501, at: 5, day: '2026-10-01', title: '导出表格', body: '先核对日期格式，暂不发布。',
    refs: [5, 19, 20], facts: [{ body: '特别核对日期格式。', day: '2026-10-01', refs: [19] }],
  });
  assert.deepEqual(doc.main[0].parts[0].ids, [501]);
  assert.deepEqual(doc.warnings, []);
  assert.equal(steps.at(-1).stage, 'done');
  assert.ok(steps.some(p => p.stage === 'review'));
  assert.ok(steps.some(p => p.stage === 'directory'));
});

test('增量只回写开放尾段，封存正文不变，无新增时零请求', async () => {
  const source = [rows[0], { ...rows[1], body: rows[1].body.repeat(120) }, rows[2]];
  const first = await buildSessionNotebook({ rows: source, ask: fake() });
  assert.equal(first.segments.length, 2);
  const previous = JSON.parse(JSON.stringify(first));
  const log = [], ask = fake(log);
  const next = [...source, row(41, '助手', '日期格式核对后再发布。', '2026-10-02')];
  const doc = await buildSessionNotebook({ rows: next, previous, ask });
  assert.deepEqual(first, previous);
  assert.equal(doc.batch, 2);
  assert.equal(doc.cursor, 41);
  assert.deepEqual(doc.items[501], first.items[501]);
  assert.deepEqual(doc.items[2001].refs, [20, 41]);
  assert.deepEqual(Object.values(doc.items), Object.values((await buildSessionNotebook({ rows: next, ask: fake() })).items));
  assert.equal(log.filter(q => q.kind === 'read').length, 1);
  assert.equal(log[0].packet.rows.length, 2);
  assert.ok(log[0].packet.context.length <= 680);
  assert.equal(await buildSessionNotebook({ rows: next, previous: doc, ask: assert.fail }), doc);
  await assert.rejects(buildSessionNotebook({ rows: next.slice(1), previous, ask: assert.fail }), { code: 'source-changed' });
  previous.items[501].body = '已被改写';
  await assert.rejects(buildSessionNotebook({ rows: next, previous, ask: assert.fail }), { code: 'source-changed' });
});

test('初稿引用不存在时只修复一次，连续越界不能发布，核对项也检查', async () => {
  for (const field of [{ refs: [5] }, { facts: [['日期格式', 5]] }]) {
    const log = [];
    const ask = fake(log, () => ({ sections: [{ ...section, ...field }] }));
    await assert.rejects(buildSessionNotebook({ rows, ask }), { code: 'invalid-output' });
    assert.equal(log.length, 2);
    assert.notEqual(log[0].system, log[1].system);
  }
  const log = [];
  const ask = fake(log, (_kind, _packet, calls) => calls.length === 1 ? '错误内容' : undefined);
  const doc = await buildSessionNotebook({ rows, ask });
  assert.equal(log.filter(x => x.kind === 'read').length, 2);
  assert.equal(doc.warnings.length, 0);
});

test('复核与导读格式失败后仅保留有效初稿，明确显示降级原因', async () => {
  const log = [];
  const ask = fake(log, kind => ['review', 'lead'].includes(kind) ? '非法回应' : undefined);
  const doc = await buildSessionNotebook({ rows, ask });
  assert.equal(doc.items[501].body, section.body);
  assert.ok(doc.lead.includes(section.body));
  assert.equal(doc.warnings.length, 2);
  assert.equal(log.filter(x => x.kind === 'review').length, 2);
  assert.equal(log.filter(x => x.kind === 'lead').length, 2);
});

test('取消或模型不可用时中止，不能当作格式失败跳过复核', async () => {
  const controller = new AbortController();
  const log = [];
  const ask = fake(log, kind => { if (kind === 'review') controller.abort(); });
  await assert.rejects(buildSessionNotebook({ rows, ask, signal: controller.signal }), { name: 'AbortError' });
  assert.equal(log.length, 2);
  const error = new Error('模型不可用');
  const offline = fake([], kind => { if (kind === 'review') throw error; });
  await assert.rejects(buildSessionNotebook({ rows, ask: offline }), e => e === error);
});

test('原文在切片及发给模型之前脱敏，文档不存原文，超长消息不丢尾段', async () => {
  const log = [];
  const raw = '导出表格先核对日期格式。'.repeat(850) +
    ' 收尾内容 /Users/nobody/secret.md https://private.invalid/file 10.11.12.13 password=doNotStore';
  const doc = await buildSessionNotebook({ rows: [row(21, '用户', raw, '未知日期')], ask: fake(log) });
  const reads = log.filter(x => x.kind === 'read');
  assert.equal(reads.length, 2);
  assert.match(reads[1].content, /收尾内容/u);
  assert.doesNotMatch(JSON.stringify(log), /nobody|private\.invalid|10\.11\.12\.13|doNotStore/u);
  assert.doesNotMatch(JSON.stringify(doc), /收尾内容/u);
  assert.deepEqual(Object.keys(doc.items), ['2101', '2102']);
});

test('不接收空会话、顺序倒置或重复编号', async () => {
  for (const input of [[], rows.toReversed(), [rows[0], rows[0]]]) {
    await assert.rejects(buildSessionNotebook({ rows: input, ask: assert.fail }), { code: 'invalid' });
  }
});

test('编号虽有效但内容与引用来源完全无关时拒收正文或核对项', async () => {
  const unrelated = '讨论鲜花配送，门店已经送达。';
  for (const field of [{ title: '配送完成', body: unrelated }, { facts: [[unrelated, 2]] }]) {
    const ask = fake([], () => ({ sections: [{ ...section, ...field }] }));
    await assert.rejects(buildSessionNotebook({ rows, ask }), { code: 'invalid-output' });
  }
});

test('长会话导读保留起点和最近原话，拒绝只靠早期材料写最新进展', async () => {
  const source = Array.from({ length: 24 }, (_, i) =>
    row(12 + i * 3, i % 2 ? '助手' : '用户', '导出表格需核对日期格式。'));
  source.at(-1).body = '更正，导出表格已核对日期格式。';
  const log = [];
  const ask = fake(log, (kind, data) => {
    if (kind === 'lead') {
      assert.equal(data.rows[0].body, source[0].body);
      assert.equal(data.rows.at(-1).body, source.at(-1).body);
      assert.ok(data.rows.length <= 28 && data.notes.length <= 20);
      return { title: '表格交付', lead: '导出表格需核对日期格式。', refs: [1] };
    }
  });
  const doc = await buildSessionNotebook({ rows: source, ask });
  assert.equal(log.filter(r => r.kind === 'lead').length, 2);
  assert.match(doc.warnings[0], /导读/u);
});

test('暂停后相同材料以相同请求签名恢复，已经完成的步骤无需再推理', async () => {
  const cache = new Map(), calls = [];
  const model = fake(calls);
  const ask = async req => {
    const key = JSON.stringify(req);
    if (!cache.has(key)) cache.set(key, await model(req));
    return cache.get(key);
  };
  const controller = new AbortController();
  await assert.rejects(buildSessionNotebook({ rows, ask, signal: controller.signal,
    onProgress: ({ stage }) => { if (stage === 'review') controller.abort(); } }), { name: 'AbortError' });
  assert.deepEqual(calls.map(q => q.kind), ['read']);
  const doc = await buildSessionNotebook({ rows, ask });
  assert.deepEqual(calls.map(q => q.kind), ['read', 'review', 'lead']);
  assert.equal(doc.batch, 1);
});

test('长回答带有 14 个核对项时只精简阅读列表，正文与所有引用仍须核对', async () => {
  const facts = Array.from({ length: 14 }, (_, i) => ['日期格式第 ' + (i + 1) + ' 项', 2]);
  const log = [];
  const ask = fake(log, kind => kind === 'read' ? { sections: [{ ...section, facts }] } : undefined);
  const doc = await buildSessionNotebook({ rows, ask });
  assert.deepEqual(log.map(x => x.kind), ['read', 'review', 'lead']);
  const item = doc.items[501];
  assert.equal(item.body, section.body);
  assert.equal(item.facts.length, 6);
  assert.equal(item.facts[0].body, facts[0][0]);
  assert.equal(item.facts.at(-1).body, facts.at(-1)[0]);
  assert.ok(item.facts.every(f => f.refs[0] === 19));
  assert.deepEqual(doc.warnings, []);
  for (const [bad, reason] of [[['日期格式', 99], 'references'], [['鲜花配送记录', 2], 'support']]) {
    facts[10] = bad;
    await assert.rejects(buildSessionNotebook({ rows, ask }), { code: 'invalid-output', reason });
  }
});

test('长段两次失败后局部拆分，复核和增量仍使用原始位置，跨行拆分不丢尾段', async () => {
  const long = '导出表格先核对日期格式。'.repeat(245) + '\n最后确认日期格式。'.repeat(310);
  const source = [rows[0], { ...rows[1], body: long }];
  const log = [];
  const ask = fake(log, (kind, packet, calls) => {
    if (calls.length <= 2) return 'bad';
    if (kind === 'read') return { sections: [{ ...section, refs: [packet.rows.length], facts: [['复查日期格式', packet.rows.length]] }] };
  });
  const doc = await buildSessionNotebook({ rows: source, ask });
  const reads = log.filter(x => x.kind === 'read');
  assert.equal(reads.length, 4);
  assert.equal(reads[2].packet.rows.at(-1).body + reads[3].packet.rows[0].body, long);
  assert.equal(doc.segments.length, 1);
  const review = log.find(x => x.kind === 'review').packet;
  assert.equal(review.rows.length, 2);
  assert.deepEqual(review.draft.map(d => d.refs), [[2], [2]]);
  assert.deepEqual(Object.values(doc.items).map(d => d.facts[0].refs), [[19], [19]]);
  assert.deepEqual(doc.warnings, []);
  const next = await buildSessionNotebook({ rows: [...source, rows[2]], previous: doc, ask: fake() });
  assert.deepEqual(next.segments[0], doc.segments[0]);
  assert.deepEqual(next.items[1902], doc.items[1902]);
});

test('拆分只进行一轮，引用越界仍拦截，网络异常直接返回', async () => {
  const source = [row(1, '用户', '导出表格。'.repeat(226)), row(19, '助手', '导出表格日期格式。'.repeat(128))];
  const log = [];
  await assert.rejects(buildSessionNotebook({ rows: source, ask: fake(log, () => ({ sections: [{ ...section, refs: [9] }] })) }),
    { code: 'invalid-output', reason: 'references' });
  assert.equal(log.length, 4);
  const network = [];
  await assert.rejects(buildSessionNotebook({ rows: source, ask: fake(network, () => { throw Error('network'); }) }), /network/);
  assert.equal(network.length, 1);
});

test('浏览器抓包和行内多项凭证先遮盖，再发给写作、回读和导读',async()=>{
  const log=[];
  const body=[
    '导出表格先核对日期格式。',
    'authorization: Basic canaryAuth890',
    'cookie\nSID=canaryCookie123; csrf=canaryOther456',
    'curl -H "Cookie: abc=canaryFirst; b=canaryLast"',
    'curl -H "Authorization: Basic canaryInline"',
    '{"Authorization":"Basic canaryJson", "Cookie":"x=canaryJsonCookie"}',
    ':path\n/csv?a=canaryPath',
    'x-auth-user\ncanaryUser',
    'mail.name@canaryEmail.net',
    '导出表格先核对日期格式。'.repeat(32)
  ].join('\n');
  await buildSessionNotebook({rows:[row(1,'用户',body)],ask:fake(log)});
  assert.doesNotMatch(JSON.stringify(log),/canary/iu);
  assert.match(log[0].content,/导出表格/);
  assert.deepEqual(log.map(x=>x.kind),['read','review','lead']);
});

test('仅剩 Cookie 掩码不能独立支撑无关的正文和结论',async()=>{
  await assert.rejects(buildSessionNotebook({rows:[row(1,'用户','Cookie: sessionid=canary')],ask:fake()}),
    {code:'invalid-output',reason:'support'});
});

test('技术内容的两次改写都缺少依据时只用本段重写，要求保留可回查的原词',async()=>{
  const source=[row(1,'用户','导出表格需要核对数字与日期格式。'.repeat(40))];
  const log=[];
  const ask=fake(log,(kind,packet,calls)=>{
    if(kind!=='read')return;
    if(calls.length<=2)return {sections:[{title:'天气',body:'已经切换节气，花草盛开。',refs:[1]}]};
    assert.ok(!('context' in packet));
    return {sections:[{...section,refs:[1],facts:[]}]};
  });
  const doc=await buildSessionNotebook({rows:source,ask});
  assert.equal(doc.items[101].body,section.body);
  assert.equal(log.filter(q=>q.kind==='read').length,3);
});

test('并发乱序完成时，跨段消息的编号、归档顺序和续写哈希不变',async()=>{
  const source=[row(1,'用户','导出表格先核对日期格式。'.repeat(2200))];
  const sequential=await buildSessionNotebook({rows:source,ask:fake()});
  const steps=[];
  const model=fake();
  const parallel=await buildSessionNotebook({rows:source,concurrency:5,ask:async req=>{
    if(req.segment===1)await new Promise(r=>setTimeout(r,10));
    return model(req);
  },onProgress:p=>{if(p.stage==='read')steps.push(p.done);}});
  assert.deepEqual(parallel,sequential);
  assert.deepEqual(steps,Array.from({length:parallel.segments.length+1},(_,i)=>i));
});

test('同时未通过的每一段都清理本段回执，不连带删除已通过段',async()=>{
  const source=Array.from({length:3},(_,i)=>row(i+1,'用户','导出表格先核对日期格式。'.repeat(150)));
  const rejected=[];
  const model=fake();
  await assert.rejects(buildSessionNotebook({rows:source,concurrency:3,ask:req=>
    req.segment===2?model(req):'invalid-json',onRejected:n=>rejected.push(n)}),{code:'invalid-output'});
  assert.deepEqual(rejected.sort(),[1,3]);
});
