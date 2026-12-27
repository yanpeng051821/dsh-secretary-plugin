import { test } from 'node:test';
import assert from 'node:assert/strict';
import { peakTime, newMeter, addUsage, costOf, budgetGuard, requestAllowance } from '../src/notebook-cost.mjs';

test('按北京时间分时计费，缓存读、缓存写、非缓存输入和输出各计一次', () => {
  const monday = Date.UTC(2026,11,21);
  for(const [hour, expected] of [[0,false],[1,true],[4,false],[6,true],[10,false],[24*5+6,false]])
    assert.equal(peakTime(monday+hour*3600000), expected);
  const meter=newMeter();
  const usage={inputTokens:500000,cacheWriteTokens:500000,cacheReadTokens:1000000,outputTokens:1000000,totalTokens:3000000};
  assert.equal(addUsage(meter,usage,false),3000000);
  assert.deepEqual(costOf(meter),{spent:5.02,approximate:false});
  addUsage(meter,usage,true);
  assert.ok(Math.abs(costOf(meter).spent-15.06)<1e-7);
  assert.equal(costOf(newMeter(1000000),false).approximate,true);
  const req={system:'规则',content:'abc'};
  assert.equal(requestAllowance(req,100,monday),665/1e6);
  assert.equal(requestAllowance(req,100,monday+3599000),1330/1e6);
});

test('并行预留在途费用，余额不足时等待，实际用量过高时不再发起下一次',async()=>{
  const job={cost:{spent:0},budgetYuan:0.04};
  const guard=budgetGuard(job,new AbortController().signal);
  const gate=Promise.withResolvers();
  let calls=0;
  const first=guard(.03,async()=>{calls++;await gate.promise;job.cost.spent=.025;});
  const next=guard(.02,async()=>{calls++;});
  assert.equal(calls,1);
  gate.resolve();
  await first;
  await assert.rejects(next,{code:'budget'});
  assert.equal(calls,1);
  await guard(.01,async()=>{calls++;});
  assert.equal(calls,2);
});
