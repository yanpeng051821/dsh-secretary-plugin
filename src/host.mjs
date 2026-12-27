import { join, isAbsolute } from 'node:path';
import { homedir } from 'node:os';
import { randomUUID, createHash } from 'node:crypto';
import { createUserMessage } from '@deepseek-ai/dsh-llm';
import { fail } from './store.mjs';
import { SecretaryCatalog, requirePrimary } from './catalog.mjs';
import { sessionSources } from './model.mjs';
import { inspectHistory } from './source-history.mjs';
import { hierarchicalBatch } from './hierarchical-context.mjs';
import { Sources, visible } from './sources.mjs';
import { contextFor } from './context.mjs';
import { SecretaryRunner } from './runner.mjs';
import { createGenerator } from './agent.mjs';
import { demoEvents, seedDemo } from './demo.mjs';
import { modelSelection, modelDirectory } from './model-selection.mjs';
import { Documents } from './documents.mjs';
import { draftPreview } from './draft-preview.mjs';
import { runNativeFullBuild, runNativeIncremental } from './full-build-agent.mjs';
import { resolveFullBuildPolicy } from './full-build-config.mjs';
import { readFullBuildReceipts } from './full-build.mjs';
import { observation } from './work-observation.mjs';

import { listNotebookPapers, saveNotebookPaper } from './notebook-paper-store.mjs';
import { SessionNotebooks } from './session-notebooks.mjs';
import { getStudio, saveStudio, studioAsset } from './notebook-studios.mjs';
import { exportNotebook } from './session-notebook-export.mjs';

export const name = 'cognitive-secretary';
export const inject = ['connection', 'sessionPersistence', 'sessions', 'agents', 'tools', 'systemPrompt', 'llm', 'agentDefaultModel', 'sessionController', 'workspaceRegistry'];
const PUBLIC_COMMANDS = new Set(['object.create', 'object.update', 'relation.put', 'relation.remove', 'placement.put', 'placement.remove', 'source.update', 'settings.update', 'profile.update']);

export function apply(ctx, config = {}) {
  ctx.inject(['sessionLogDeepSeek'], child => { child.sessionLogDeepSeek.registerExclusion(request => request.sessionId?.startsWith('cognitive-secretary-') === true); });
  const home = process.env.DSH_HOME || join(homedir(), '.dsh');
  const directory = config.directory || join(home, 'cognitive-secretary');
  if (!isAbsolute(directory)) throw new Error('Secretary directory must be absolute');
  const catalog = new SecretaryCatalog(directory);
  const sources = new Sources(ctx, demoEvents, { indexDirectory: join(directory, 'history-index') });
  const runtimes = new Map();
  const runtime = id => {
    const entry = catalog.get(id);
    if (!runtimes.has(id)) {
      const runner = new SecretaryRunner(entry.store, sources, createGenerator(ctx, directory, createUserMessage), settings => modelSelection(ctx, settings));
      runner.recoverInterrupted();
      const notebooks = new SessionNotebooks(entry.store, sources, ctx, () => runner.status().length > 0 || fullBuildRuns.has(id));
      runtimes.set(id, { notebooks, store: entry.store, documents: new Documents(entry.store, join(directory, 'spaces', id)), runner });
    }
    return runtimes.get(id);
  };
  // Full-build (首建) and incremental runs on the same DSH secretary identity,
  // with the frozen default policy and persisted execution receipts.
  const fullBuildRuns = new Map(), fullBuildStatus = new Map(), fullBuildEvents = new Map();
  const noteFullBuildEvent = (id, event) => {
    const list = fullBuildEvents.get(id) ?? [];
    list.push({ at: Date.now(), event: event.event, stage: event.stage, kind: event.kind, runId: event.runId, code: event.code ?? event.rule });
    if (list.length > 400) list.splice(0, list.length - 400);
    fullBuildEvents.set(id, list);
  };
  const startFullBuild = (id, mode = 'full') => {
    if (runtime(id).notebooks.active) fail('conflict','正在整理笔记');
    if (fullBuildRuns.has(id)) fail('conflict', '全量建模正在运行');
    const { store } = runtime(id), state = store.read();
    const sourceId = state.primarySourceId ?? Object.keys(state.sources)[0];
    if (!sourceId || !Object.hasOwn(state.sources, sourceId)) fail('missing', 'source not associated');
    if (state.sources[sourceId].kind !== 'dsh') fail('invalid', '全量建模需要 DSH 来源');
    const model = modelSelection(ctx, state.settings);
    const policy = resolveFullBuildPolicy();
    const locate = Promise.resolve().then(() => ctx.workspaceRegistry?.list?.() ?? []).catch(() => []);
    fullBuildStatus.set(id, { status: 'running', mode, startedAt: Date.now() });
    const promise = locate.then(workspaces => {
      const locator = state.sources[sourceId].locator;
      const cwd = workspaces.find(w => w.sessionIds?.includes(locator))?.path ?? directory;
      const common = { store, sources, sourceId, cwd, model, createUserMessage, ...policy, onEvent: event => noteFullBuildEvent(id, event) };
      return mode === 'incremental' ? runNativeIncremental(ctx, common) : runNativeFullBuild(ctx, common);
    }).then(result => { fullBuildStatus.set(id, { status: result?.status === 'unchanged' ? 'unchanged' : 'finished', mode, finishedAt: Date.now(), result: result && { cursor: result.cursor, revision: result.revision, operations: result.operations } }); return result; },
      error => { fullBuildStatus.set(id, { status: 'failed', mode, finishedAt: Date.now(), error: String(error?.message ?? error).slice(0, 500), code: error?.code ?? null }); throw error; })
      .finally(() => { fullBuildRuns.delete(id); });
    promise.catch(() => {});
    fullBuildRuns.set(id, promise);
    return { started: true, mode, sourceId };
  };
  // Only lightweight wakeups run inside append observers; polling reconciles missed wakeups.
  let waking = false, disposed = false, wakeTimer;
  const wake = async () => {
    if (waking || disposed) return;
    waking = true;
    try {
      for (const entry of catalog.list()) {
        if (disposed) break;
        const {runner,notebooks,store}=runtime(entry.id);
        if (!notebooks.active) await runner.tick();
        await notebooks.tick(store.read().primarySourceId);
      }
    } catch (error) { console.error('Secretary wake failed:', error.code ?? error.name); }
    finally { waking = false; }
  };
  const timer = setInterval(() => { void wake(); }, 10000);
  ctx.on('session/event', session => {
    if (disposed || session.id.startsWith('cognitive-secretary-')) return;
    clearTimeout(wakeTimer); wakeTimer = setTimeout(() => { void wake(); }, 500);
  });
  ctx.effect(() => async () => { disposed = true; clearInterval(timer); clearTimeout(wakeTimer); await Promise.all([...runtimes.values()].flatMap(({runner,notebooks})=>[runner.dispose(),notebooks.dispose()])); catalog.close(); }, 'cognitive-secretary lifecycle');

  const route = (path, method, handler, scoped = true) => ctx.connection.fetch.register({
    path: `/api/cognitive-secretary/${path}`, methods: [method], requestBody: 'buffered',
    async fetch(request) {
      try {
        let body = {};
        if (method === 'POST') {
          const raw = await request.text(); if (raw.length > (path==='notebook-draft-save'?4300000:1000000)) fail('too-large', '请求内容过大');
          body = JSON.parse(raw);
        }
        const url = new URL(request.url);
        const result = await handler(body, url, scoped ? runtime(url.searchParams.get('secretaryId')) : null);
        if (result instanceof Response) { result.headers.set('cache-control', 'no-store'); return result; }
        return Response.json(result, { headers: { 'cache-control': 'no-store' } });
      } catch (error) {
        return Response.json({ error: { code: error.code ?? 'internal', message: error.code ? error.message : '操作失败；请检查配置或服务日志', details: error.details } }, { status: ['conflict', 'protected', 'pending', 'single-primary'].includes(error.code) ? 409 : error.code === 'forbidden' ? 403 : error.code ? 400 : 500 });
      }
    },
  });
  route('secretaries', 'GET', () => catalog.list().map(item => {
    const id=item.sources[0]?.id;
    const info=id && runtime(item.id).notebooks.status(id);
    return {...item, notebook:info?.summary, notebookRunning:info?.job?.running, notebookAt:info?.updated};
  }), false);
  route('notebook-status','GET',(_,url,{notebooks})=>{
    const id=url.searchParams.get('sourceId');
    notebooks.source(id);
    return notebooks.status(id);
  });
  route('notebook','GET',(_,url,{notebooks})=>notebooks.read(url.searchParams.get('sourceId'),url.searchParams.get('series')));
  route('notebook-documents','GET',(_,url,{notebooks})=>{
    const q=url.searchParams, batch=q.get('batch');
    return listNotebookPapers(notebooks,{sourceId:q.get('sourceId'),series:q.get('series'),
      batch:/^(?:-1|0|[1-9]\d*)$/.test(batch)?Number(batch):NaN});
  });
  route('notebook-document-save','POST',(body,_,{notebooks})=>saveNotebookPaper(notebooks,body));
  route('notebook-review','POST',(body,_,{notebooks})=>notebooks.review(body));
  route('notebook-edit','POST',(body,_,{notebooks})=>notebooks.edit(body));
  route('notebook-estimate','POST',(body,_,{notebooks})=>notebooks.estimate(body));
  route('notebook-start','POST',(body,_,{notebooks})=>notebooks.start(body));
  route('notebook-pause','POST',({sourceId},_,{notebooks})=>notebooks.pause(sourceId));
  route('notebook-follow','POST',({sourceId,enabled},_,{notebooks})=>notebooks.setFollow(sourceId,enabled));
  route('notebook-editor','GET',async (_,url)=>({html:await studioAsset(url.searchParams.get('mode'))}));
  route('notebook-draft','GET',(_,url,{notebooks})=>{
    const q=url.searchParams;
    return getStudio(notebooks,{sourceId:q.get('sourceId'),mode:q.get('mode'),batch:q.has('batch')?Number(q.get('batch')):NaN,series:q.get('series')});
  });
  route('notebook-draft-save','POST',(body,_,{notebooks})=>saveStudio(notebooks,body));
  route('notebook-export','GET',async (_,url,{notebooks})=>{
    const q=url.searchParams, data=notebooks.read(q.get('sourceId'),q.get('series'));
    const index=Number(q.get('batch')), format=q.get('format');
    const doc=index===-1?data?.book.full:data?.book.batches[index];
    if(!doc||!['md','xmind'].includes(format))fail('invalid','未知版本或格式');
    const scope=q.get('scope')??'original';
    const bytes=await exportNotebook(doc,format,scope);
    return new Response(bytes,{headers:{'content-type':format==='md'?'text/markdown; charset=utf-8':'application/octet-stream',
      'content-disposition':'attachment; filename="session-notes.'+format+'"'}});
  });
  route('create', 'POST', async body => {
    const source = requirePrimary(body.sources);
    const checked = await sources.check({ ...source, id: source.id || createHash('sha256').update(`${source.kind}:${source.locator}`).digest('hex').slice(0, 24) });
    return catalog.create({ ...body, sources: [checked] });
  }, false);
  route('state', 'GET', (_, url, { store, runner }) => {
    const state = store.read();
    let modelIssue = null;
    try { modelSelection(ctx, state.settings); } catch (error) { if (error.code !== 'configuration') throw error; modelIssue = error.message; }
    const coverage = runner.coverage(state);
    const secretaryId = url.searchParams.get('secretaryId');
    return { state: url.searchParams.get('knownRevision') === String(state.revision) ? null : state, modelIssue, running: runner.status(), coverage,
      activity: runner.activity(coverage, state), secretary: catalog.summary(secretaryId, state),
      fullBuild: { policy: resolveFullBuildPolicy(), running: fullBuildRuns.has(secretaryId), status: fullBuildStatus.get(secretaryId) ?? null } };
  });
  route('source-check', 'POST', ({ sourceId }, _, { store }) => {
    const all = store.read().sources;
    if (!Object.hasOwn(all, sourceId)) fail('missing', 'source not associated');
    return inspectHistory(sources, all[sourceId]);
  });
  route('history', 'GET', (_, __, { store }) => store.history(200));
  route('understanding-history', 'GET', (_, url, { store }) => store.understandingHistory(url.searchParams.get('objectId'), Number(url.searchParams.get('offset') ?? 0)));
  route('snapshot', 'GET', (_, url, { store }) => ({ state: store.snapshot(Number(url.searchParams.get('revision'))) }));
  route('sources', 'GET', () => sources.list(), false);
  route('models', 'GET', () => modelDirectory(ctx), false);
  route('documents', 'GET', (_, url, { documents }) => documents.list(url.searchParams.get('sourceId')));
  route('document', 'GET', (_, url, { documents }) => documents.preview(url.searchParams.get('sourceId'), url.searchParams.get('id')));
  route('document-reader', 'GET', async (_, url, { documents, store }) => {
    const sourceId = url.searchParams.get('sourceId'), id = url.searchParams.get('id');
    const source = store.read().sources[sourceId];
    const workspaces = source?.kind === 'dsh'
      ? await Promise.resolve().then(() => ctx.workspaceRegistry?.list?.() ?? []).catch(() => []) : [];
    const matches = Array.isArray(workspaces) ? workspaces.filter(w => Array.isArray(w?.sessionIds) && w.sessionIds.includes(source.locator)) : [];
    return documents.readDraft(sourceId, id, matches.length === 1 ? matches[0].path : null);
  });
  route('document-save', 'POST', (body, _, { documents }) => documents.save(body));
  route('document-add', 'POST', (body, _, { documents }) => documents.add(body));
  route('document-render', 'POST', async ({ content }, _, { documents }) => {
    if (typeof content !== 'string' || content.length > 900000) fail('too-large', '正文过长');
    const { renderMarkdown } = await import('./documents.mjs');
    return { html: renderMarkdown(content) };
  });
  route('document-file', 'GET', (_, url, { documents }) => {
    const file = documents.bytes(url.searchParams.get('sourceId'), url.searchParams.get('id'));
    const inline = ['image', 'pdf'].includes(file.kind) && url.searchParams.get('download') !== '1';
    return new Response(file.bytes, { headers: {
      'content-type': inline ? file.mime : 'application/octet-stream',
      'content-disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(file.path.split('/').at(-1))}`,
      'x-content-type-options': 'nosniff',
      'content-security-policy': "default-src 'none'; sandbox",
    } });
  });
  route('preview', 'GET', async (_, url, { store }) => {
    const state = store.read(), id = url.searchParams.get('sourceId');
    if (!Object.hasOwn(state.sources, id)) fail('missing', 'source not associated');
    if (state.sources[id].kind === 'archive') fail('read-only', '历史摘录不参与增量处理');
    const job = store.readHistoryJob(id);
    const target = job && job.status !== 'abandoned' && state.sources[id].cursor < job.target.cursor ? job.target : undefined;
    const batch = await sources.batch(state.sources[id], state.settings.batchSize, { target });
    const range = batch && { from: batch.from, to: batch.to, total: batch.total, userMessages: batch.userMessages, evidenceEntries: batch.evidenceIndex.length, more: batch.more };
    return { revision: state.revision, range, content: batch ? JSON.stringify(visible({ context: contextFor(state, id, batch), batch: hierarchicalBatch(batch) }), null, 2) : '', notice: '本地预览，不调用模型。用户消息构成骨架，助手与证据仅提供可寻址索引；实际处理时按需补读的内容也可能发送给提供方。' };
  });
  route('associate', 'POST', async ({ source, expectedRevision, requestId }, _, { store }) => {
    requirePrimary([source]);
    if (sessionSources(store.read()).length) fail('single-primary', '已关联主会话，不能再添加会话');
    const checked = await sources.check({ ...source, id: source.id || randomUUID() });
    return store.commit({ expectedRevision, requestId, actor: 'user', summary: '关联主会话', operations: [{ type: 'source.add', source: checked, primary: true }] });
  });
  route('commit', 'POST', async ({ expectedRevision, requestId, summary, operations }, _, { store, runner, notebooks }) => {
    if (!Array.isArray(operations) || operations.some(op => !PUBLIC_COMMANDS.has(op.type))) fail('forbidden', 'unsupported user command');
    const result = store.commit({ expectedRevision, requestId, summary, operations, actor: 'user' });
    for (const op of operations) {
      if (op.type === 'source.update' && op.patch.tracking === false) await runner.pause(op.id);
      if (op.type === 'settings.update' && op.patch.consent === false) {
        for (const id of runner.status()) await runner.pause(id);
        for (const id of Object.keys(store.read().sources)) await notebooks.pause(id);
      }
    }
    return result;
  });
  route('process', 'POST', ({ sourceId, mode }, _, { runner, notebooks }) => {
    if(notebooks.active) fail('conflict','正在整理笔记');
    return runner.start(sourceId, { mode: mode === 'history' ? 'full' : mode });
  });
  route('full-build', 'POST', ({ mode = 'full' }, url) => startFullBuild(url.searchParams.get('secretaryId'), mode));
  route('full-build-status', 'GET', (_, url) => { const id = url.searchParams.get('secretaryId'); return { running: fullBuildRuns.has(id), status: fullBuildStatus.get(id) ?? null, events: fullBuildEvents.get(id) ?? [] }; });
  route('full-build-receipts', 'GET', (_, url, { store }) => {
    const run = url.searchParams.get('runId');
    if (run) return readFullBuildReceipts(store, run);
    const exists = store.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='full_build_receipts'").get();
    if (!exists) return [];
    return store.db.prepare('SELECT run, json FROM full_build_receipts ORDER BY rowid DESC LIMIT 500').all().map(row => ({ run: row.run, ...JSON.parse(row.json) }));
  });
  route('activity', 'GET', (_, __, { runner }) => runner.activity());
  route('committed-shape','GET',(_,url,{store})=>{
    const id=url.searchParams.get('sourceId'),batchId=url.searchParams.get('batchId');
    if(!Object.hasOwn(store.read().sources,id))fail('missing','source not associated');
    const run=store.recentBatches(id).find(r=>r.batchId===batchId);
    const revision=run&&observation(run)?.revision;
    if(!Number.isSafeInteger(revision))return null;
    const accepted=run.trace.findLast(r=>r.stage==='review'&&r.code==='accepted'&&r.outcome==='passed');
    const ops=store.committedOperations(accepted?`approval-${accepted.proposalId}`:batchId,revision);
    return ops?{revision,...draftPreview(ops.filter(op=>['object.create','object.update','relation.put','placement.put'].includes(op.type)))}:null;
  });
  route('plan', 'GET', (_, url, { store, runner }) => runner.plan(url.searchParams.get('sourceId')));
  route('history-batches', 'GET', (_, url, { store, runner }) => {
    const sourceId = url.searchParams.get('sourceId'), state = store.read();
    if (!Object.hasOwn(state.sources, sourceId)) fail('missing', 'source not associated');
    const job = runner.historyJob(state.sources[sourceId]);
    return job ? store.historyBatches(job.id).map(batch => batch.outcome === 'running' && !runner.running.has(sourceId)
      ? { ...batch, outcome: 'interrupted' } : batch) : [];
  });
  route('recent-batches', 'GET', (_, url, { store, runner }) => {
    const sourceId = url.searchParams.get('sourceId');
    if (!Object.hasOwn(store.read().sources, sourceId)) fail('missing', 'source not associated');
    const job = store.readHistoryJob(sourceId);
    const recent = store.recentBatches(sourceId);
    const rows = [...recent, ...(job ? store.historyBatches(job.id).filter(batch => !recent.some(run => run.batchId === batch.batchId)) : [])];
    return rows.sort((a, b) => b.startedAt.localeCompare(a.startedAt)).slice(0, 20).map(batch =>
      batch.outcome === 'running' && runner.running.get(sourceId)?.run.batchId !== batch.batchId
        ? { ...batch, outcome: 'interrupted' } : batch);
  });
  route('history-abandon', 'POST', ({ sourceId }, _, { runner }) => {
    runner.abandonHistory(sourceId);
    return { abandoned: true };
  });
  route('pause', 'POST', async ({ sourceId }, _, { store, runner }) => { if (!Object.hasOwn(store.read().sources, sourceId)) fail('missing', 'source not associated'); await runner.pause(sourceId); runner.update(sourceId, { status: 'paused' }); return { paused: true }; });
  route('proposal', 'POST', async ({ id, decision, expectedRevision }, _, { runner }) => {
    if (decision === 'accept') return runner.accept(id, expectedRevision);
    if (decision !== 'reject') fail('invalid', 'invalid decision');
    return runner.reject(id, expectedRevision);
  });
  route('proposal-review', 'GET', (_, url, { runner }) => runner.review(url.searchParams.get('id')));
  route('evidence', 'GET', (_, url, { store }) => {
    const all = store.read().sources, key = url.searchParams.get('sourceId');
    const source = Object.hasOwn(all, key) ? all[key] : null;
    if (!source) fail('forbidden', 'associate source before reading');
    return sources.evidence(source, Number(url.searchParams.get('seq')));
  });
  route('demo', 'POST', (_, __, { store }) => { seedDemo(store); return { state: store.read() }; });
  route('export', 'GET', (_, __, { store }) => ({ exportedAt: new Date().toISOString(), state: store.read(), history: store.history(200) }));
}
