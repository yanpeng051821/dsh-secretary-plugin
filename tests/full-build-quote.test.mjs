import test from 'node:test';
import assert from 'node:assert/strict';
import {recoverQuote} from '../src/full-build-quote.mjs';
const lookup=(quote,parts,refs=[1])=>recoverQuote({quote,refs},new Map([[1,parts]]));
test('recover only the original span within one cited part',()=>{
 const source='校对：新实例  需要保留 v2.0 设置，继续运行';
 assert.equal(lookup('新实例需要保留v2.0设置',[source]),'新实例  需要保留 v2.0 设置');
 assert.equal(lookup('新实例 需要 保留 v2.0 设置',['新实例需要保留v2.0设置']),'新实例需要保留v2.0设置');
 assert.equal(lookup('请先 保存文件',['🌿 请先保存文件']),'请先保存文件');
});
test('no silent corrections to quantities, identifiers, versions, ambiguous or uncited text',()=>{
 const q='新实例需要保留v2.0设置',a='新实例 需要保留v2.0设置';
 for(const parts of [[a,a],[a+a],['新实例','需要保留v2.0设置'],['新实例需要保留v2.1设置'],[a.replace(' ','\n')],[a.replace('v2','v 2')]])
   assert.equal(lookup(q,parts),null);
 assert.equal(lookup('要求调整到120ms',['要求调整到1 20ms']),null);
 assert.equal(lookup('要求调整到120ms',['要求调整到120 ms']),null);
 assert.equal(lookup('执行命令ab-c',['执行命令ab -c']),null);
 assert.equal(lookup(q,[a],[1,2]),null);
 assert.equal(lookup(q,[a],[2]),null);
 assert.equal(lookup(q,[a.replace(' ',' '.repeat(200))]),null);
});
