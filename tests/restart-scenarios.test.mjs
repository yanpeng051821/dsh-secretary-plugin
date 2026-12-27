import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync, appendFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CognitiveStore } from '../src/store.mjs';
import { SecretaryRunner } from '../src/runner.mjs';
import { fixture, physical, headerLine, user, source } from './history-index-fixture.mjs';

const rows = [user(0, '200MB/s 三场景长稳已启动'), user(1, '这是启动采样，五天验收未完成')];
const ref = seq => ({ sourceId: 's', seq });
function open(dir, interruption) {
  const store = new CognitiveStore(join(dir, 'secretary.sqlite')), { sources, file } = fixture(dir);
  const runner = new SecretaryRunner(store, sources, async ({ batch, context }) => {
    const seq = batch.skeleton.users[0].seq;
    if (interruption === 'before' && seq === 1) process.exit(67);
    if (seq === 0) return { summary: 'start run', operations: [
      { type: 'object.create', object: { id: 'long-run', type: 'task', title: '200MB/s 三场景长稳', evidence: [ref(0)] } },
    ] };
    const tasks = context.objects.items.filter(o => o.type === 'task');
    assert.equal(tasks.length, 1);
    return { summary: 'attach receipt', operations: [{ type: 'object.update', id: tasks[0].id,
      patch: { fields: { outcome: '启动已采样，五天未验收' }, evidence: [ref(seq)] } }] };
  });
  if (interruption === 'after') {
    const apply = store.applyBatch.bind(store);
    store.applyBatch = input => {
      const result = apply(input);
      if (input.cursor === 0) process.exit(68);
      return result;
    };
  }
  return { store, runner, file };
}
function seed({ store, file }, split) {
  writeFileSync(file, headerLine + rows.slice(0, split ? 1 : 2).map(physical).join(''));
  store.commit({ expectedRevision: 0, operations: [
    { type: 'source.add', primary: true, source: { ...source, title: 'test' } },
    { type: 'settings.update', patch: { batchSize: 1, provider: 'test', model: 'test' } },
  ] });
}
if (process.argv[2] === 'crash-child') {
  const w = open(process.argv[3], process.argv[4]); seed(w, false);
  await w.runner.start('s', { mode: 'full' });
  await w.runner.running.get('s')?.promise;
  await w.runner.tick();
  throw Error('did not hit interruption point');
} else {
  for (const scenario of ['full', 'append', 'before', 'after']) test(`same task and evidence after ${scenario}`, async t => {
    const dir = mkdtempSync(join(tmpdir(), 'secretary-scenario-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    if (['before', 'after'].includes(scenario)) {
      const child = spawnSync(process.execPath, [fileURLToPath(import.meta.url), 'crash-child', dir, scenario], { timeout: 15000 });
      assert.equal(child.status, scenario === 'before' ? 67 : 68, child.stderr?.toString());
    }
    const w = open(dir), { store, runner } = w;
    t.after(async () => { await runner.dispose(); store.close(); });
    if (['before', 'after'].includes(scenario)) {
      assert.equal(store.read().sources.s.cursor, 0);
      runner.recoverInterrupted();
    } else {
      seed(w, scenario === 'append');
      await runner.start('s', { mode: 'full' });
      await runner.running.get('s')?.promise;
      if (scenario === 'append') {
        store.commit({ expectedRevision: store.read().revision, operations: [
          { type: 'settings.update', patch: { automatic: true } },
          { type: 'source.update', id: 's', patch: { tracking: true } },
        ] });
        appendFileSync(w.file, physical(rows[1]));
      }
    }
    await runner.tick(); await runner.tick();
    const s = store.read();
    assert.equal(s.sources.s.cursor, 1);
    assert.deepEqual(Object.keys(s.objects), ['long-run']);
    assert.deepEqual(s.objects['long-run'].evidence.map(r => r.seq), [0, 1]);
    assert.equal(s.objects['long-run'].fields.outcome, '启动已采样，五天未验收');
    assert.deepEqual(store.history().filter(c => c.actor === 'secretary').map(c => c.summary), ['attach receipt', 'start run']);
  });
  for (const mode of ['manual', 'tracking', 'paused', 'revoked', 'full', 'twice']) test(`restart policy: ${mode}`, async t => {
    const dir = mkdtempSync(join(tmpdir(), 'secretary-policy-'));
    let w = open(dir);
    t.after(async () => { await w.runner.dispose(); w.store.close(); rmSync(dir, { recursive:true, force:true }); });
    seed(w, false);
    const track = mode === 'tracking';
    if (track) w.store.commit({ expectedRevision:w.store.read().revision, operations:[
      {type:'settings.update',patch:{automatic:true}}, {type:'source.update',id:'s',patch:{tracking:true}}] });
    const shutdown = async (first, explicitPause = false) => {
      const { promise: entered, resolve } = Promise.withResolvers();
      w.runner.generate = ({signal}) => new Promise((_, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), {once:true}); resolve();
      });
      if (first && track) {
        w.store.commit({ expectedRevision:w.store.read().revision, operations:[{type:'settings.update',patch:{consent:true}}] });
        const work = w.runner.tick(); await entered; await w.runner.dispose(); await work;
      } else {
        const work = first ? w.runner.start('s',{mode:mode === 'manual' ? 'incremental' : 'full'}) : w.runner.tick();
        await entered;
        if (explicitPause) await w.runner.pause('s');
        await w.runner.dispose(); await work;
      }
      w.store.close(); w = open(dir);
    };
    await shutdown(true, mode === 'paused');
    if (mode === 'revoked') w.store.commit({ expectedRevision:w.store.read().revision, operations:[
      {type:'settings.update',patch:{consent:false}}] });
    w.runner.recoverInterrupted();
    if (mode === 'twice') {
      await shutdown(false); w.runner.recoverInterrupted();
      assert.match(w.store.read().sources.s.error,/连续两次/);
    }
    await w.runner.tick(); await w.runner.tick();
    assert.equal(w.store.read().sources.s.cursor, mode === 'tracking' || mode === 'full' ? 1 : -1);
    if (!['tracking','full','twice'].includes(mode)) assert.equal(w.store.read().sources.s.status,'paused');
  });
  test('a source rewritten while the service was down is not consumed on restart', async t => {
    const dir = mkdtempSync(join(tmpdir(), 'secretary-rewrite-'));
    const child = spawnSync(process.execPath, [fileURLToPath(import.meta.url), 'crash-child', dir, 'before'], {timeout:15000});
    const w = open(dir);
    t.after(async () => { await w.runner.dispose(); w.store.close(); rmSync(dir,{recursive:true,force:true}); });
    assert.equal(child.status,67);
    const before = w.store.read(), prior = before.sources.s;
    writeFileSync(w.file,headerLine + [user(0,'替换旧来源'),rows[1]].map(physical).join(''));
    let calls=0; w.runner.generate = async () => { calls++; throw Error('source should have been rejected'); };
    w.runner.recoverInterrupted(); await w.runner.tick(); await w.runner.tick();
    const state = w.store.read();
    assert.equal(calls,0);
    assert.equal(state.sources.s.cursor,prior.cursor);
    assert.equal(state.sources.s.fingerprint,prior.fingerprint);
    assert.deepEqual(state.objects,before.objects);
    assert.equal(w.store.readBatchRun('s').failure?.code,'source-changed');
  });
}
