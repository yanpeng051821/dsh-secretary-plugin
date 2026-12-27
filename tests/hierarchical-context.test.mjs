import assert from 'node:assert/strict';
import test from 'node:test';
import { hierarchicalBatch } from '../src/hierarchical-context.mjs';
import { receiptHint } from '../src/sources.mjs';

const batch = {
  from: 1, to: 100, userMessages: 2,
  events: [
    { seq: 1, role: 'user', text: '开始长稳，先查配置' },
    { seq: 2, role: 'assistant', text: '我去读取配置与日志，稍后汇总结果。' },
    { seq: 4, role: 'user', text: '继续观察，不要停旧长稳' },
  ],
  evidenceIndex: Array.from({ length: 60 }, (_, index) => ({ seq: index + 3, type: index % 2 ? 'tool-call' : 'tool-result' }))
    .concat([{ seq: 99, type: 'tool-result', isError: true }, { seq: 100, type: 'tool-result', match: 'matched', callSeq: 0 }]),
};

test('user messages stay complete while assistant and tool bodies become addressable', () => {
  const result = hierarchicalBatch(batch);
  assert.equal(result.skeleton.users.length, 2);
  assert.equal(result.skeleton.users[0].seq, 1);
  assert.equal(result.skeleton.assistant.length, 1);
  assert.deepEqual(result.skeleton.assistant[0], { seq: 2, userSeq: 1 });
  assert.equal(result.evidence.total, 62);
  assert.equal(result.evidence.candidates.length, 12);
  assert.equal(result.evidence.candidates[0].isError, true);
  assert.equal(result.evidence.candidates[1].match, 'matched');
  assert.ok(result.evidence.candidates.some(row=>row.seq===3));
  assert.ok(result.evidence.candidates.some(row=>row.seq===61));
  assert.equal(result.evidence.omitted, 50);
  assert.equal(result.evidenceIndex, undefined);
  assert.deepEqual(result.skeleton.users.map(row => row.seq), [1, 4]);
  assert.equal(hierarchicalBatch(null), null);
});
test('classify a readback as an index hint only; never expose the matched source text',()=>{
  assert.equal(receiptHint('配置读回: private-value'), 'config-readback');
  assert.equal(receiptHint('[调用无输出]'), 'no-output');
  assert.equal(receiptHint('LATENCY=9ms'), 'sample');
  const result=hierarchicalBatch({...batch,evidenceIndex:[...batch.evidenceIndex,{seq:101,type:'tool-result',hint:'config-readback',text:'private-value'}]});
  assert.ok(result.evidence.candidates.some(row=>row.seq===101 && row.hint==='config-readback'));
  assert.doesNotMatch(JSON.stringify(result),/private-value/);
});
