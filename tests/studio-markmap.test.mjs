import test from 'node:test';
import assert from 'node:assert/strict';
import { parseStudio, withNotes } from '../src/studio-markmap.mjs';

test('Markmap 标题和原文同行定位，引用中的标题不会分裂正文', () => {
  const tree = { data:{ note:'导读' }, children:[
    { data:{ note:'甲段\n# 仍然是正文' }, children:[{ data:{note:'后文'} }] },
    { data:{} },
  ] };
  const source = withNotes('# 文稿\n\n## 甲\n\n### 验证\n\n## 乙',tree);
  const heads = parseStudio(source);
  assert.deepEqual(heads.map(h=>[h.title,h.parent,h.note,h.end]),[
    ['文稿',-1,'导读',4], ['甲',0,'甲段\n# 仍然是正文',3], ['验证',1,'后文',3], ['乙',0,'',4],
  ]);
  for (const x of heads) assert.equal(source.slice(x.at,x.at+x.title.length),x.title);
  assert.equal(parseStudio(source.replace('甲\n','改名后\n'))[1].note,'甲段\n# 仍然是正文');
});

test('忽略代码块里的标题，重复标题分别定位，禁止有损的跳层与多根', () => {
  const s = '# 文稿\n## 题\n~~~md\n## 代码块\n~~~\n## 题\n```md\n## 源码\n```';
  const heads = parseStudio(s);
  assert.deepEqual(heads.map(h=>h.title), ['文稿','题','题']);
  assert.equal(heads[1].note,'~~~md\n## 代码块\n~~~');
  assert.throws(()=>parseStudio('# 题\n### 跳层'),/上一级/);
  assert.throws(()=>parseStudio('# 题\n# 多个根'),/重复/);
  assert.throws(()=>parseStudio('这里没有标题'),/总标题/);
});
