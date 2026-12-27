import test from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import MarkdownIt from 'markdown-it';
import { exportNotebook } from '../src/session-notebook-export.mjs';

function sample() {
  return {
    title:'印刷与交付', lead:'纸张已选定，尚待验收。',
    history:[{why:'不可导出的记录'}],
    main:[
      {title:'印刷',parts:[{title:'原料',ids:[301,201]},{title:'装订',ids:[401]}]},
      {title:'交付',parts:[{title:'唯一章名',ids:[502]}]},
    ],
    items:{
      301:{ id:301,title:'纸张色差',day:'2026-02-08',body:'色差 < 2 & 厚度 > 0.3。',
        facts:[{day:'2026-02-08',body:'以〔本地文件〕为准。',refs:[9999]}] },
      201:{ id:201,title:'纸张尺寸',day:'2026-02-07',body:'双方确认了尺寸。' },
      401:{ id:401,title:'验收安排',day:'2026-02-09',body:'参照[工单](file:///private/task.md)。' },
      502:{ id:502,title:'收货',day:'未知日期',body:'见〔地址〕。代号 [REDACTED]。' },
    }
  };
}

test('Markdown 保持原目录顺序，单章直接列节，正文和折叠核对要点均可脱离原应用阅读',async()=>{
  const doc = sample();
  const buffer = await exportNotebook(doc,'md');
  assert.ok(Buffer.isBuffer(buffer));
  const text = buffer.toString();
  assert.match(text,/^# 印刷与交付\n\n纸张已选定，尚待验收。/u);
  assert.deepEqual(text.split('\n').filter(line=>line.startsWith('#')),[
    '# 印刷与交付','## 印刷','### 原料','#### 02/08 · 纸张色差','#### 02/07 · 纸张尺寸',
    '### 装订','#### 02/09 · 验收安排','## 交付','### 收货',
  ]);
  assert.ok(text.includes('色差 &lt; 2 &amp; 厚度 &gt; 0.3。'));
  assert.ok(text.includes('<details><summary>核对要点 · 当时记录</summary>\n\n- 02/08　以相关文稿为准。\n\n</details>'));
  assert.doesNotMatch(text,/不可导出|9999|〔地址〕|REDACTED|private|file:|唯一章名/u);
  assert.deepEqual(doc,sample());
});

test('XMind 三个条目均可解包，目录、标题和注释与正文一致，重复导出字节一致',async()=>{
  const doc = sample();
  const bytes = await exportNotebook(doc,'xmind');
  assert.ok(Buffer.isBuffer(bytes));
  assert.deepEqual(bytes, await exportNotebook(doc,'xmind'));
  const zip = await JSZip.loadAsync(bytes,{checkCRC32:true});
  assert.deepEqual(Object.keys(zip.files),['content.json','metadata.json','manifest.json']);
  const get = async file=>JSON.parse(await zip.file(file).async('string'));
  const [sheet] = await get('content.json');
  const {rootTopic:root} = sheet;
  assert.equal(sheet.id,(await get('metadata.json')).activeSheetId);
  assert.deepEqual((await get('manifest.json'))['file-entries'],{'content.json':{},'metadata.json':{}});
  const ids = new Set([sheet.id]);
  function walk(topic) {
    assert.ok(topic.id && !ids.has(topic.id));
    ids.add(topic.id);
    assert.equal(topic.class,topic===root?'topic':undefined);
    topic.children.attached.forEach(walk);
  }
  walk(root);
  assert.equal(ids.size,10);
  assert.equal(root.title,doc.title);
  assert.equal(root.notes.plain.content,doc.lead);
  const [print,ship] = root.children.attached;
  const [colors,sizes] = print.children.attached[0].children.attached;
  assert.equal(colors.title,'02/08 · 纸张色差');
  assert.equal(sizes.title,'02/07 · 纸张尺寸');
  assert.equal(ship.children.attached[0].title,'收货');
  assert.equal(colors.notes.plain.content,'色差 < 2 & 厚度 > 0.3。\n\n核对要点（当时记录）\n• 02/08　以相关文稿为准。');
  assert.ok(colors.notes.realHTML.content.startsWith('色差 &lt; 2 &amp; 厚度 &gt; 0.3。'));
  assert.doesNotMatch(JSON.stringify(sheet),/不可导出|9999|〔地址〕|REDACTED|private|file:|唯一章名/u);
  assert.deepEqual(doc,sample());
});

test('正文中嵌入的 HTML 与 Markdown 不能注入新标题、外链或折叠段落',async()=>{
  const doc = sample();
  doc.items[401].body='文字。\n# 伪标题\n</details><script>处理</script>\n![图片](https://example.invalid/x)';
  const md = (await exportNotebook(doc,'md')).toString();
  assert.doesNotMatch(md,/^# 伪标题|<script>|example\.invalid/mu);
  assert.equal(md.match(/<\/details>/gu).length,1);
});

test('最终问答导出的 Markdown 保留常用排版和代码字面量，小标题只占用目录之后的两级',async()=>{
  const doc = sample();
  const answer = [
    '## 复核','> 先看 **尺寸** 和 *色差*。','','- ~~旧流程~~','- [x] 完成现场核对','',
    '### 下一步','1. 运行 `items[0] < limit && ok`','2. 记录结果','',
    '| 项目 | 状态 |','| --- | --- |','| 色差 | 达标 |','',
    '```python','# comment','if items[0] < limit:','    print("ok")','```',
  ].join('\n');
  doc.synthesis = {groups:[{title:'工艺',topics:[{title:'成品',questions:[
    {title:'怎样复核？',answer},{title:'何时发货？',answer:'明早。'},
  ]}]}]};
  const md = (await exportNotebook(doc,'md','final')).toString();
  const rendered = new MarkdownIt({ html:true }).render(md);
  assert.ok(md.includes(answer.replace('## 复核','##### 复核').replace('### 下一步','###### 下一步')));
  for (const fragment of ['<h5>复核</h5>','<h6>下一步</h6>','<blockquote>','<strong>尺寸</strong>',
    '<em>色差</em>','<s>旧流程</s>','<ol>','<table>','<code>items[0] &lt; limit &amp;&amp; ok</code>',
    '<pre><code class="language-python"># comment\nif items[0] &lt; limit:', '<h4>何时发货？</h4>']) {
    assert.ok(rendered.includes(fragment),fragment);
  }
  const archive = await JSZip.loadAsync(await exportNotebook(doc,'xmind','final'));
  const [{rootTopic}] = JSON.parse(await archive.file('content.json').async('string'));
  assert.equal(rootTopic.children.attached[0].children.attached[0].children.attached[0].notes.plain.content,answer);
});

test('Markdown 导出保护单章结论、手工导读和小节边界，未闭合代码块不吞掉后文',async()=>{
  const doc = sample();
  doc.main = [{title:'交付',parts:[{title:'交付确认',ids:[301,201,401,502]}]}];
  doc.editedFields=['lead'];
  doc.lead = '# 领取方式\n> 预约领取';
  doc.finalReview = {answer:'最终安排\n===\n\n~~~js\nconst value = a[0] > 2'};
  doc.items[301].body = '## 复核\n\n> ```\n> a < b\n> ```\n\n[详情](file:///private/file.md)\n![](https://example.invalid/a)\n</details><img src="x"><script>x</script>';
  const md = (await exportNotebook(doc,'md','final')).toString();
  const html = new MarkdownIt({html:true}).render(md);
  assert.match(md,/##### 领取方式\n> 预约领取\n\n##### 最终安排/u);
  assert.match(md,/~~~js\nconst value = a\[0\] > 2\n~~~\n\n## 交付/u);
  assert.ok(html.includes('<pre><code>a &lt; b\n</code></pre>'));
  assert.ok(html.includes('<h3>02/07 · 纸张尺寸</h3>'));
  assert.equal(html.match(/<\/details>/gu).length,1);
  assert.doesNotMatch(html,/<img|<script|<a |file:|private|example\.invalid/u);
  doc.items[301].body = '> text\\`\n> code `<b>literal</b>`\n\n![](file:///private/data)\n标题\n====';
  const mixed = (await exportNotebook(doc,'md','final')).toString();
  assert.doesNotMatch(new MarkdownIt({html:true}).render(mixed),/<b>|private|file:/u);
});

test('拒绝不支持的格式以及目录中重复或缺失的小节',async()=>{
  await assert.rejects(exportNotebook(sample(),'html'),{code:'invalid'});
  for(const ids of [[301],[301,301],[301,200]]) {
    const doc = sample();
    doc.main[0].parts[0].ids=ids;
    await assert.rejects(exportNotebook(doc,'md'),{code:'invalid'});
    await assert.rejects(exportNotebook(doc,'xmind'),{code:'invalid'});
  }
});

test('多章最终笔记仅导出方向、专题、问题和答案，原稿导出仍保持一致', async()=>{
  const doc = sample();
  doc.synthesis = {
    groups:[{title:'印刷工艺',topics:[{title:'成品验收',questions:[
      {title:'何时验收？',answer:'先核对[清单](file:///private/list.md)，再收货。',refs:[301],ids:[301,502]},
      {title:'哪些指标？',answer:'厚度 > 0.3 & 色差 < 2。',refs:[401],ids:[201,401]},
    ]}]}],
    receipt:{log:'内部日志',path:'/private/log'},
  };
  for (const format of ['md','xmind']) {
    const original = await exportNotebook(sample(),format);
    assert.deepEqual(await exportNotebook(doc,format),original);
    assert.deepEqual(await exportNotebook(doc,format,'original'),original);
    assert.deepEqual(await exportNotebook(doc,format,'final'),await exportNotebook(doc,format,'synthesis'));
  }
  const text = (await exportNotebook(doc,'md','synthesis')).toString();
  assert.deepEqual(text.trim().split('\n\n'),[
    '# 印刷与交付','## 印刷工艺','### 成品验收',
    '#### 何时验收？','先核对清单，再收货。','#### 哪些指标？','厚度 &gt; 0.3 &amp; 色差 &lt; 2。',
  ]);
  const zip = await JSZip.loadAsync(await exportNotebook(doc,'xmind','synthesis'),{checkCRC32:true});
  const raw = await zip.file('content.json').async('string');
  assert.doesNotMatch(raw,/内部日志|不可导出|纸张|原料|清单\]|file:|private|"refs"|"ids"|"receipt"/u);
  const [{rootTopic:root}] = JSON.parse(raw);
  assert.equal(root.title,'印刷与交付');
  const [group] = root.children.attached;
  const [topic] = group.children.attached;
  assert.equal(group.title,'印刷工艺');
  assert.equal(topic.title,'成品验收');
  assert.deepEqual(topic.children.attached.map(q=>[q.title,q.notes.plain.content,q.children.attached]),[
    ['何时验收？','先核对清单，再收货。',[]],['哪些指标？','厚度 > 0.3 & 色差 < 2。',[]],
  ]);
});

test('单章导出包含最终结论，保留手工导读，去重并过滤引用和外链', async()=>{
  const doc = sample();
  doc.main = [{title:'交付',parts:[{title:'交付确认',ids:[301,201,401,502]}]}];
  doc.finalReview = {answer:'请核对[清单](file:///private/list.md)。',refs:[9999]};
  const original = (await exportNotebook(doc,'md','original')).toString();
  assert.ok(original.includes(doc.lead));
  assert.doesNotMatch(original,/请核对清单/u);
  async function checkReview(lead) {
    const text = (await exportNotebook(doc,'md','final')).toString();
    const archive = await JSZip.loadAsync(await exportNotebook(doc,'xmind','final'));
    const content = await archive.file('content.json').async('string');
    const [{rootTopic}] = JSON.parse(content);
    assert.equal(rootTopic.notes?.plain.content ?? '',lead);
    assert.equal(text.split('\n\n## 交付')[0],['# 印刷与交付',lead].filter(Boolean).join('\n\n'));
    assert.doesNotMatch(text+content,/file:|private|9999|"refs"/u);
  }
  await checkReview('请核对清单。');
  doc.editedFields = ['lead'];
  doc.lead = '验收有变。';
  await checkReview('验收有变。\n\n请核对清单。');
  doc.lead = '请核对 清单。';
  await checkReview(doc.lead);
  doc.lead = '';
  await checkReview('请核对清单。');
  doc.finalReview.answer = doc.items[201].body;
  doc.lead = '手工导读。';
  await checkReview(doc.lead);
  delete doc.editedFields;
  doc.lead = '旧导读。';
  await checkReview('');
  doc.lead = doc.finalReview.answer;
  await checkReview('');
});

test('归纳缺失、内容为空或范围错误时拒绝导出，不能退回原笔记', async()=>{
  const doc = sample();
  for (const format of ['md','xmind']) {
    await assert.rejects(exportNotebook(doc,format,'other'),{code:'invalid'});
    await assert.rejects(exportNotebook(doc,format,'synthesis'),{code:'invalid'});
    assert.deepEqual(await exportNotebook(doc,format,'final'),await exportNotebook(doc,format,'original'));
    for (const groups of [undefined,[],[{title:'方向',topics:[]}],
      [{title:'方向',topics:[{title:'专题',questions:[{title:'何时验收？',answer:' '}]}]}]]) {
      await assert.rejects(exportNotebook({...doc,synthesis:{groups}},format,'synthesis'),{code:'invalid'});
      await assert.rejects(exportNotebook({...doc,synthesis:{groups}},format,'final'),{code:'invalid'});
    }
  }
});
