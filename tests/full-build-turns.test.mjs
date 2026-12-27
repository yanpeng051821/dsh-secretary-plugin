import test from 'node:test';
import assert from 'node:assert/strict';
import {taskTurns} from '../src/full-build-turns.mjs';
const make=(seq)=>({message:{role:'user',text:'在阅读第 '+seq+' 章后修改了练习目标',time:seq*1000}});
const task=(id,refs)=>({id,refs,summary:'按章节练习'});
test('task excerpts are limited to its cited user sources and avoid already visible episodes',()=>{
 const g={tasks:[task('a',[8,4,4,3,2,1]),task('b',[5,7])],facts:[{type:'event',id:'change-x',parentId:'a',refs:[4]}]};
 const result=taskTurns({get:n=>n===3?{message:{text:'更新后用这个密码登录'}}:n===5?{message:{role:'assistant',text:'旁边另一个任务的回复'}}:make(n)},
  {userSeqs:[1,3,4,5,7,8]},g,new Map([[4,{}]]));
 assert.deepEqual(result.get('a').items.map(q=>q.seq),[1,8]);
 assert.equal(result.get('a').items[1].recordedAt,new Date(8000).toISOString());
 assert.deepEqual(result.get('b').items.map(q=>q.seq),[7]);
 assert.ok(!g.tasks[0].fields);
});
test('sparse history keeps both endpoints, never invents a time or turns logs into prose',()=>{
 const all=Array.from({length:100},(_,i)=>i);
 const view={get:n=>n===1?{message:{text:'INFO this is a log'}}:n===2?{message:{text:'旧材料不全不推断',truncated:true}}:n===0?{message:{text:'先完成练习第一章'}}:make(n)};
 const r=taskTurns(view,{userSeqs:all},{tasks:[task('a',all.toReversed())],facts:[]}).get('a');
 assert.equal(r.items.length,8);assert.equal(r.omitted,90);
 assert.equal(r.items[0].recordedAt,null);assert.equal(r.items[0].seq,0);assert.equal(r.items.at(-1).seq,99);
});
