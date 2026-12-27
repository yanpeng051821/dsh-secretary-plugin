import test from 'node:test';
import assert from 'node:assert/strict';
import { notebookProgress } from '../src/notebook-progress.mjs';

const start = 1_800_000_000_000;
const read = { running: true, stage: 'read', started: start, total: 824, done: 6 };
const progress = (job, seconds = 30) => notebookProgress(job, start + seconds * 1000);

test('整份进度在写作、核对交替和进入目录时不回退，保存成功后才到 100%', () => {
  const checkpoints = [
    ['source', 0], ['read', 0], ['review', 6], ['read', 6], ['review', 824],
    ['directory', 0], ['directory', 412], ['directory', 824], ['lead', 0],
    ['done', 1], ['published', 1], ['unchanged', 1],
  ];
  assert.deepEqual(checkpoints.map(([stage,done]) => progress({ ...read, stage, done }).percent),
    [0, 0, 0.7, 0.7, 90, 90, 94, 98, 98, 99, 100, 100]);
  assert.equal(progress(read).count, '已完成 6 / 824 段');
  assert.equal(progress({ ...read, stage: 'directory' }).count, '已完成 6 / 824 节');
});

test('启动、缺失计时、复用旧步骤和样本不足时不推断剩余时间', () => {
  for (const change of [
    { stage: 'source' }, { total: 0 }, { done: 2 }, { started: undefined },
    { started: start + 26_000 }, { started: start + 60_000 }, { reused: 5 },
    { reused: 7, phaseStarted: start, phaseBase: 4 }, { stage: 'directory' },
  ]) assert.equal(progress({ ...read, ...change }).eta, '正在估算剩余时间');
});

test('续传仅按当前阶段新完成的段数和耗时估算，忽略并行请求数和历史耗时', () => {
  const resume = { ...read, total: 90, done: 60, calls: 500, reused: 87,
    phaseStarted: start + 10_000, phaseBase: 55 };
  assert.equal(progress(resume, 310).eta, '预计剩余 40 分钟');
  assert.equal(progress({ ...resume, stage: 'review', calls: 501 }, 310).eta, '预计剩余 40 分钟');
  assert.equal(progress({ ...resume, done: 58 }, 550).eta, '预计剩余 2 小时 10 分钟');
  assert.equal(progress({ ...read, total: 90, done: 30 }, 30).eta, '预计剩余 2 分钟');
});

test('进入目录后切换计时，暂停或出错不再展示剩余时间', () => {
  const directory = { ...read, stage: 'directory', total: 54, done: 27, phaseStarted: start + 100_000, phaseBase: 0 };
  assert.equal(progress(directory, 112).eta, '预计剩余不到 1 分钟');
  for (const change of [
    { running: false }, { running:false, stage:'paused' }, { running:false, stage:'error' },
    { done: 54 }, { stage: 'lead' }, { stage: 'done' }, { stage: 'published' },
  ]) assert.equal(progress({ ...directory,...change }, 112).eta, '');
});

test('长会话的串行目录单独预留时间，临近结尾不会多估四分之一轮目录',()=>{
  const long = {...read,readWeight:55,done:824};
  assert.equal(progress(long).percent,55);
  const directory={...long,stage:'directory',phaseBase:0,phaseStarted:start,total:2100,done:0};
  assert.equal(progress(directory).percent,55);
  assert.equal(progress({...directory,done:1050}).percent,76.5);
  assert.equal(progress({...directory,done:2073},420).eta,'预计剩余不到 1 分钟');
  assert.equal(progress({...directory,done:2100}).percent,98);
});

test('合并预算的任务为最终审视留出进度，单独补归纳从零开始',()=>{
  const combined={...read,mode:'incremental',finalPass:true};
  const phases=[['read',824],['directory',0],['directory',824],['lead',0],['outline',0],
    ['routing',0],['routing',824],['synthesis',0],['synthesis',824],['done',1],['published',1]];
  const values=phases.map(([stage,done])=>progress({...combined,stage,done}).percent);
  assert.deepEqual(values,[...values].sort((a,b)=>a-b));
  assert.equal(values.at(-1),100);
  assert.ok(values.slice(0,-1).every(n=>Number.isFinite(n)&&n<100));
  assert.equal(progress({...combined,mode:'synthesis',stage:'outline',done:0}).percent,0);
  assert.equal(progress({...combined,stage:'synthesis',total:84}).count,'已完成 6 / 84 条问答');
});
