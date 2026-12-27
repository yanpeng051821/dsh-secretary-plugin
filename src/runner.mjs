import { randomUUID } from 'node:crypto';
import { fail } from './store.mjs';
import { contextFor, readContext, scopeFor } from './context.mjs';
import { onlyPresentationChanged, reviewOperations } from './review.mjs';
import { checkModelRelations, checkVerificationChanges } from './verification.mjs';
import { appendTrace, diagnostic, errorTrace } from './batch-trace.mjs';
import { batchReader } from './hierarchical-context.mjs';
import { draftPreview } from './draft-preview.mjs';
export { contextFor } from './context.mjs';

const failureLabels = {
  'model-output-limit': '模型达到输出上限，未能完成提交。',
  'model-context-limit': '模型上下文窗口不足，未能完成提交。',
  'model-step-limit': '模型达到处理步数上限，未能完成提交。',
  'model-timeout': '模型处理超时，未收到有效提交。',
  'model-request': '模型请求未完成，请检查 DSH 模型配置或稍后重试。',
  'model-tool-json': '模型返回的工具参数不是有效 JSON，未进入改动校验。',
  'model-submit-json': '模型未返回完整的文本变更单。',
  'model-no-submit': '模型未提交改动，也未明确确认无需更新。',
  'draft-rejected': '模型生成的改动未通过校验。',
  'source-changed': '会话记录在处理过程中发生变化，需重新核对。',
  'index-corrupt': '本地会话索引完整性校验失败。',
  'too-large': '有记录超出本地读取限制。',
  unsupported: '当前会话格式无法读取。',
  cancelled: '会话内容授权已撤回。',
};
const counters = ['steps', 'evidenceReads', 'cognitionReads', 'submitAttempts', 'rejectedSubmissions'];
const MAX_SUBMISSION_ATTEMPTS = 3;
const serviceShutdown = Symbol('service shutdown');
function describeError(error, phase) {
  const code = Object.hasOwn(failureLabels, error.code) ? error.code
    : phase === 'validating' && ['invalid', 'invalid-output', 'forbidden', 'missing', 'cycle'].includes(error.code) ? 'draft-rejected'
    : phase === 'modeling' ? 'model-request' : 'batch-failed';
  return { code, message: failureLabels[code] ?? '批次处理失败，可重试。' };
}

export class SecretaryRunner {
  constructor(store, sources, generate, resolveModel = settings => settings) { this.store = store; this.sources = sources; this.generate = generate; this.resolveModel = resolveModel; this.running = new Map(); this.stopped = false; }
  status() { return [...this.running.keys()]; }
  // Called once on host startup, before any work is scheduled. The store
  // reconciles a lost acknowledgement against the committed transaction.
  recoverInterrupted() {
    const state = this.store.read();
    for (const source of Object.values(state.sources)) {
      if (this.running.has(source.id) || ['error', 'review', 'paused'].includes(source.status)) continue;
      const job = this.store.readHistoryJob(source.id);
      const full = job?.status === 'running';
      const run = this.store.readBatchRun(source.id);
      if (!full && !['reading', 'modeling'].includes(source.status) && run?.outcome !== 'running') continue;
      if (run?.outcome === 'running') {
        run.outcome = 'interrupted';
        run.finishedAt = new Date().toISOString();
        appendTrace(run, run.trace?.at(-1)?.stage ?? 'source-read', 'interrupted', { cursor: source.cursor });
        this.store.writeBatchRun(source.id, run);
      }
      const crashes = this.store.recentBatches(source.id).filter(r => r.outcome === 'interrupted' &&
        r.trace?.some(t => t.outcome === 'interrupted' && t.cursor === source.cursor)).length;
      const eligible = state.settings.consent && (full || (state.settings.automatic && source.tracking));
      const exhausted = eligible && crashes >= 2;
      if (full) this.store.writeHistoryJob(source.id, { ...job, status: source.cursor >= job.target.cursor ? 'completed'
        : exhausted ? 'failed' : eligible ? 'queued' : 'paused' });
      this.update(source.id, { status: exhausted ? 'error' : eligible ? 'idle' : 'paused',
        error: exhausted ? '同一检查点连续两次被服务中断；已保留进度并停止自动恢复。' : null });
    }
  }
  historyJob(source) {
    const job = this.store.readHistoryJob(source.id);
    if (!job) return null;
    const status = job.status === 'abandoned' ? 'abandoned'
      : source.cursor >= job.target.cursor ? 'completed'
      : source.status === 'review' ? 'review'
      : source.status === 'paused' ? 'paused'
      : job.status === 'review' && source.status === 'idle' ? 'queued'
      : job.status === 'running' && !this.running.has(source.id) ? 'interrupted'
      : job.status;
    return { ...job, status };
  }
  admit(source, state) {
    if (source.kind === 'archive') fail('read-only', '历史快照不是待处理转录');
    if (Object.values(state.proposals).some(p => p.sourceId === source.id && p.status === 'pending')) fail('pending', '先处理待审阅改动');
    if (!state.settings.consent) fail('configuration', '先授权发送所选会话内容');
    const selection = this.resolveModel(state.settings);
    if (!selection.provider || !selection.model) fail('configuration', '选择模型后才能处理');
    return selection;
  }
  recordDenied(id, run, stage, error) {
    const detail = errorTrace(error);
    appendTrace(run, stage, 'failed', detail);
    this.store.writeBatchRun(id, { ...run, outcome: 'failed', failure: {
      code: detail.code, stage, message: stage === 'admission' ? '批次未通过运行准入，请检查授权、模型或待审阅状态。' : '无法固定历史处理范围，请核对本地会话。',
    }, finishedAt: new Date().toISOString() }, { historical: this.running.has(id) });
  }
  async startHistory(id) {
    const state = this.store.read(), source = Object.hasOwn(state.sources, id) ? state.sources[id] : null;
    if (!source) fail('missing', '找不到可处理的主会话');
    const run = { batchId: randomUUID(), startedAt: new Date().toISOString(), attempts: [], phase: 'reading' };
    let stage = 'admission';
    try {
      appendTrace(run, stage, 'started', { cursor: source.cursor, revision: state.revision });
      this.admit(source, state);
      if (this.stopped || this.running.has(id)) fail('conflict', '已有批次在运行');
      const existing = this.historyJob(source);
      if (existing && !['completed', 'abandoned'].includes(existing.status)) return existing;
      appendTrace(run, stage, 'passed');
      stage = 'source-read';
      appendTrace(run, stage, 'started', { cursor: source.cursor });
      this.store.writeBatchRun(id, { ...run, outcome: 'running' });
      const target = await this.sources.tail(source);
      const current = this.store.read();
      if (this.stopped || this.running.has(id) || current.revision !== state.revision ||
        this.store.readHistoryJob(id)?.id !== existing?.id) fail('conflict', '处理状态已变化，请重试');
      const job = { id: randomUUID(), startedAt: run.startedAt, start: source.cursor + 1, target,
        status: source.cursor >= target.cursor ? 'completed' : 'queued' };
      appendTrace(run, stage, 'passed', { from: job.start, to: target.cursor, digest: target.fingerprint });
      this.store.writeBatchRun(id, { ...run, outcome: job.status === 'completed' ? 'caught-up' : 'planned',
        jobId: job.id, finishedAt: new Date().toISOString() });
      this.store.writeHistoryJob(id, job);
      return job;
    } catch (error) { this.recordDenied(id, run, stage, error); throw error; }
  }
  abandonHistory(id) {
    const state = this.store.read(), source = Object.hasOwn(state.sources, id) ? state.sources[id] : null;
    if (!source) fail('missing', '找不到主会话');
    if (this.running.has(id) || Object.values(state.proposals).some(p => p.sourceId === id && p.status === 'pending'))
      fail('pending', '请先暂停处理或解决待审阅改动');
    const job = this.historyJob(source);
    if (!job || ['completed', 'abandoned'].includes(job.status)) fail('missing', '没有未结束的历史作业');
    if (source.status !== 'paused') this.update(id, { status: 'paused', error: null });
    this.store.writeHistoryJob(id, { ...job, status: 'abandoned' });
  }
  coverage(state=this.store.read()) {
    return Object.fromEntries(Object.values(state.sources).map(s => {
      const info = this.sources.coverage(s), run = this.running.get(s.id)?.run;
      let batchRun = run ?? this.store.readBatchRun(s.id);
      if (!run && batchRun?.outcome === 'running') batchRun = { ...batchRun, outcome: 'interrupted' };
      const job = this.historyJob(s);
      const historyJob = job && { id: job.id, status: job.status, from: job.start, to: job.target.cursor, startedAt: job.startedAt };
      return [s.id, { ...info, historyJob, batchRun: batchRun?.outcome ? batchRun : null }];
    }));
  }
  activity(info = this.coverage(), state = this.store.read()) {
    const source = state.sources[state.primarySourceId] ?? Object.values(state.sources).find(s => !s.parentSourceId && s.kind !== 'archive');
    if (!source) return { sourceId: null, running: false, phase: 'idle', status: 'idle', checkpoint: -1, target: -1,
      progress: { done: 0, total: null, percent: null }, batch: null, job: null };
    const entry = source ? info[source.id] : null;
    const run = entry?.batchRun ?? null;
    const job = entry?.historyJob ?? null;
    const fixed = job && !['completed', 'abandoned'].includes(job.status);
    const total = fixed ? job.to + 1 : entry?.totalEvents ?? null;
    const target = total === null ? null : total - 1;
    const done = Math.max(0, (source?.cursor ?? -1) + 1);
    const attempts = run?.attempts ?? [];
    const failures = (run?.trace ?? []).filter(row => row.outcome === 'failed');
    return {
      sourceId: source?.id ?? null, running: this.running.has(source?.id),
      phase: run?.outcome === 'running' ? run.phase : run?.outcome ?? source?.status ?? 'idle',
      status: source?.status ?? 'idle', checkpoint: source?.cursor ?? -1, target,
      progress: { done, total, percent: total === null ? null : total === 0 ? 100 : Math.min(100, Math.round(done / total * 100)) },
      batch: run && { batchId: run.batchId, outcome: run.outcome, phase: run.phase,
        from: attempts[0]?.from ?? null, to: attempts.at(-1)?.to ?? null,
        attempts: attempts.length, currentAttempt: attempts.at(-1) ?? null,
        steps: attempts.reduce((n, a) => n + a.steps, 0),
        rejections: attempts.reduce((n, a) => n + a.rejectedSubmissions, 0),
        failure: run.failure ?? null, lastFailure: failures.at(-1) ?? null },
      job, liveDraft:this.running.get(source.id)?.liveDraft??null,
    };
  }
  async plan(id) {
    const state = this.store.read(), source = Object.hasOwn(state.sources, id) ? state.sources[id] : null;
    if (!source) return { mode: 'dynamic', batches: [], sourceId: id };
    const job = this.historyJob(source);
    if (!job || ['completed', 'abandoned'].includes(job.status)) return { mode: 'dynamic', batches: [], sourceId: id };
    // Only the next range is meaningful: retries may shorten it. Never invent a checkpoint.
    const batch = await this.sources.batch(source, state.settings.batchSize, { target: job.target });
    return { mode: 'planned', checkpoint: source.cursor, target: job.target.cursor, batches: batch ? [{
      from: batch.from, to: batch.to, userMessages: batch.userMessages, evidenceEntries: batch.evidenceIndex.length,
    }] : [] };
  }
  async start(id, { mode } = {}) {
    const state = this.store.read(), source = state.sources[id];
    if (!Object.hasOwn(state.sources, id)) fail('missing', '找不到主会话');
    mode ??= state.settings.startMode ?? 'incremental';
    if (!['full', 'incremental'].includes(mode)) fail('invalid', '无效的处理方式');
    if (this.running.has(id) || this.stopped) fail('conflict', '已有批次在运行或服务正在停止');
    try { this.admit(source, { ...state, settings: { ...state.settings, consent: true } }); }
    catch (error) {
      this.recordDenied(id, { batchId: randomUUID(), startedAt: new Date().toISOString(), phase: 'reading', attempts: [] }, 'admission', error);
      throw error;
    }
    const job = this.historyJob(source);
    if (mode === 'incremental' && job && !['completed', 'abandoned'].includes(job.status))
      fail('conflict', '请先结束当前全量作业，再切换为单批增量');
    const stopFollowing = mode === 'incremental' && state.settings.automatic;
    if (!state.settings.consent || state.settings.startMode !== mode || stopFollowing) this.store.commit({
      expectedRevision: state.revision, actor: 'user', summary: '启动关联会话处理',
      operations: [{ type: 'settings.update', patch: { consent: true, startMode: mode, ...(stopFollowing ? { automatic: false } : {}) } }],
    });
    if (mode === 'full' && (await this.startHistory(id)).status === 'completed') return { accepted: false };
    const task = this.process(id);
    if (!this.running.has(id)) await task;
    else void task.catch(() => {}); // work() persists the failure and leaves the checkpoint intact.
    return { accepted: true };
  }
  update(id, patch) { const s = this.store.read(); if (Object.entries(patch).every(([key, value]) => s.sources[id]?.[key] === value)) return; return this.store.commit({ expectedRevision: s.revision, actor: 'system', summary: '秘书处理进度', operations: [{ type: 'source.update', id, patch }] }); }
  async process(id, { quiet = false, submission = 'tool' } = {}) {
    if (this.stopped) fail('stopped', 'secretary is stopped');
    if (this.running.has(id)) return { status: 'running' };
    const state = this.store.read(), source = Object.hasOwn(state.sources, id) ? state.sources[id] : null;
    if (!source) fail('missing', 'associate this source first');
    const run = { batchId: randomUUID(), outcome: 'running', phase: 'reading', startedAt: new Date().toISOString(), attempts: [] };
    appendTrace(run, 'admission', 'started', { cursor: source.cursor, revision: state.revision });
    let selection;
    try { selection = this.admit(source, state); }
    catch (error) { if (!quiet) this.recordDenied(id, run, 'admission', error); throw error; }
    const controller = new AbortController();
    Object.assign(run, { provider: selection.provider, model: selection.model });
    appendTrace(run, 'admission', 'passed', { cursor: source.cursor, revision: state.revision });
    const history = this.historyJob(source);
    const activeHistory = history && !['completed', 'abandoned'].includes(history.status) ? history : null;
    if (activeHistory) {
      run.jobId = activeHistory.id;
      this.store.writeHistoryJob(id, { ...activeHistory, status: 'running' });
    }
    const job = { controller, promise: null, run };
    this.running.set(id, job);
    job.promise = this.work(id, controller.signal, selection, run, activeHistory?.target, quiet && !activeHistory, submission).finally(() => {
      try {
        if (activeHistory) {
          const cursor = this.store.read().sources[id]?.cursor;
          const status = cursor >= activeHistory.target.cursor ? 'completed'
            : run.outcome === 'committed' ? 'queued' : run.outcome === 'review' ? 'review'
            : run.outcome === 'interrupted' ? 'running' : run.outcome === 'paused' ? 'paused' : 'failed';
          this.store.writeHistoryJob(id, { ...activeHistory, status });
        }
      } finally { this.running.delete(id); }
    });
    return job.promise;
  }
  async work(id, signal, selection, run, target, quiet, submission) {
    let persistRun = true;
    let stage = 'source-read';
    const trace = (name, outcome, details, save = true) => {
      appendTrace(run, name, outcome, details);
      if (save) this.store.writeBatchRun(id, run);
    };
    try {
      const start = this.store.read();
      trace(stage, 'started', { cursor: start.sources[id].cursor, to: target?.cursor }, !quiet);
      let batch = await this.sources.batch(start.sources[id], start.settings.batchSize, { signal, target });
      signal.throwIfAborted();
      if (!batch) {
        this.update(id, { status: 'caught-up', error: null });
        run.outcome = 'caught-up'; persistRun = !quiet;
        trace(stage, 'skipped', { cursor: start.sources[id].cursor }, false);
        return { status: 'caught-up' };
      }
      const range = () => ({ from: batch.from, to: batch.to, digest: batch.fingerprint, entries: batch.evidenceIndex.length });
      trace(stage, 'passed', range());
      this.update(id, { status: 'modeling', error: null });
      const base = this.store.read();
      const ensureRetryAuthorized = () => {
        signal.throwIfAborted();
        if (!this.store.read().settings.consent) fail('cancelled', failureLabels.cancelled);
      };
      const verifyRetry = async batch => {
        stage = 'retry';
        trace(stage, 'started', { ...range(), attempt: run.attempts.length });
        ensureRetryAuthorized();
        await this.sources.validate(base.sources[id], batch.to, batch.fingerprint, { signal, target });
        ensureRetryAuthorized();
        trace(stage, 'passed', { ...range(), attempt: run.attempts.length });
      };
      let draft, shortened = false, limitRetries = 0, submissionRetries = 0, noSubmitRetried = false, textEnvelopeRetried = false, recovery;
      const shorten = async () => {
        run.phase = 'retry-reading';
        stage = 'retry';
        trace(stage, 'started', { ...range(), attempt: run.attempts.length, code: recovery });
        ensureRetryAuthorized();
        const short = await this.sources.batch(base.sources[id], base.settings.batchSize, { signal,
          maxEvents: Math.floor((batch.to - batch.from + 1) / 2), ...(recovery === 'model-context-limit' ? { maxChars: 10000 } : {}),
          checkpoint: { cursor: batch.to, fingerprint: batch.fingerprint }, target });
        if (!short || short.from !== batch.from || short.to >= batch.to) fail('source-changed', failureLabels['source-changed']);
        ensureRetryAuthorized();
        batch = short;
        trace(stage, 'passed', { ...range(), attempt: run.attempts.length });
      };
      for (;;) {
        stage = 'admission';
        ensureRetryAuthorized();
        run.phase = 'modeling';
        const requireChanges = run.attempts.some(a => a.from === batch.from && a.to >= batch.to && a.rejectedSubmissions > 0);
        const retryRule = requireChanges ? run.trace.findLast(row => row.stage === 'stage' && row.outcome === 'failed')?.code : undefined;
        const attempt = { from: batch.from, to: batch.to, userMessages: batch.userMessages, evidenceEntries: batch.evidenceIndex.length, code: null, submission,
          ...Object.fromEntries(counters.map(key => [key, 0])) };
        run.attempts.push(attempt);
        const attemptTrace = (name, outcome, details) => trace(name, outcome, { ...details, attempt: run.attempts.length });
        stage = 'context';
        attemptTrace(stage, 'started', { ...range(), revision: base.revision });
        try {
          const empty = !batch.events.length && !batch.evidenceIndex.length;
          const context = empty ? null : contextFor(base, id, batch);
          attemptTrace(stage, empty ? 'skipped' : 'passed', { revision: base.revision, entries: context?.objects.total });
          stage = 'agent';
          attemptTrace(stage, empty ? 'skipped' : 'started');
          const reader = empty ? null : batchReader(batch);
          draft = empty ? { summary: '略过无可建模内容的日志片段', operations: [] } : await this.generate({
            context, settings: { ...base.settings, reasoningEffort: '', ...selection }, batch: reader.projection, signal, recovery, submission, requireChanges, retryRule,
            report: values => { for (const key of counters) if (Number.isSafeInteger(values[key]) && values[key] >= 0) attempt[key] = values[key]; },
            trace: attemptTrace,
            observeDraft: operations => {
              const active=this.running.get(id);
              if(active?.run===run && run.attempts.at(-1)===attempt && !signal.aborted){
                const preview=draftPreview(operations);
                active.liveDraft={batchId:run.batchId,attempt:run.attempts.length,preview};
                // Keep topology for replay, not model-generated display text.
                run.draftShape={attempt:run.attempts.length,total:preview.total,rows:preview.rows.map(({title,...row})=>row)};
              }
            },
            readEvidence: seq => {
              if (!Number.isSafeInteger(seq) || seq < 0 || seq > batch.to) fail('invalid', 'evidence outside observed batch');
              return this.sources.evidence(base.sources[id], seq, { signal, target, checkpoint: { cursor: batch.to, fingerprint: batch.fingerprint } });
            },
            readCognition: args => args.kind === 'batch_evidence' ? reader.list(args)
              : readContext(base, id, args, (objectId, offset) => this.store.understandingHistory(objectId, offset, base.revision), { fieldChars: 2200 }),
            validateDraft: draft => this.checkDraft({ sourceId: id, cursor: batch.to, summary: draft.summary, operations: draft.operations }, base),
          });
          if (requireChanges && Array.isArray(draft?.operations) && !draft.operations.length)
            fail('draft-rejected', failureLabels['draft-rejected'], diagnostic('empty-after-rejection'));
          if (!empty) attemptTrace(stage, 'passed', { operations: draft?.operations?.length });
          break;
        } catch (error) {
          if (!signal.aborted) attempt.code = describeError(error, run.phase).code;
          attemptTrace(stage, signal.aborted ? 'interrupted' : 'failed', errorTrace(error));
          if (signal.aborted || stage !== 'agent') throw error;
          if (error.code === 'model-timeout') {
            if (run.attempts.some(a => a !== attempt && a.code === 'model-timeout')) throw error;
            recovery = error.code;
            run.phase = 'retry-modeling';
            await verifyRetry(batch);
            continue;
          }
          const retrySubmission = (['model-tool-json', 'model-submit-json'].includes(error.code) ||
            (submission === 'tool' && ['draft-rejected', 'model-step-limit'].includes(error.code) && attempt.rejectedSubmissions > 0) ||
            (submission !== 'tool' && ['model-no-submit', 'draft-rejected'].includes(error.code))) &&
            submissionRetries < MAX_SUBMISSION_ATTEMPTS - 1;
          const retryNoSubmit = submission === 'tool' && error.code === 'model-no-submit' && !noSubmitRetried;
          // A final text envelope can still fail after the channel retries are
          // spent; give that same verified range one fresh generation.
          const extraTextRetry = submission === 'text' && error.code === 'model-submit-json' &&
            !textEnvelopeRetried && submissionRetries >= MAX_SUBMISSION_ATTEMPTS - 1;
          if (extraTextRetry) {
            textEnvelopeRetried = true;
            run.phase = 'retry-modeling';
            this.store.writeBatchRun(id, run);
            await verifyRetry(batch);
            recovery = error.code;
            continue;
          }
          if (retrySubmission || retryNoSubmit) {
            if (retrySubmission) { submissionRetries++; if (submission !== 'operations') submission = 'text'; }
            if (retryNoSubmit) noSubmitRetried = true;
            // An empty prefix must not be halved into a fake success.
            if (retrySubmission && submissionRetries === MAX_SUBMISSION_ATTEMPTS - 1 && !shortened && batch.to > batch.from &&
                (batch.events.length > 1 || batch.evidenceIndex.length > 0)) {
              recovery = error.code;
              await shorten();
              shortened = true;
            } else {
              run.phase = 'retry-modeling';
              this.store.writeBatchRun(id, run);
              await verifyRetry(batch);
            }
            if (!shortened) recovery = error.code;
            continue;
          }
          if (!['model-output-limit', 'model-context-limit'].includes(error.code)) throw error;
          // Halving raw events once can still leave almost all the user messages
          // in the prefix. Allow two further strictly smaller prefixes, never
          // another budget retry on a single event that has already failed.
          if (limitRetries >= 3 || (shortened && batch.to === batch.from)) throw error;
          limitRetries++;
          shortened = true;
          recovery = error.code;
          // A single record cannot be split without changing evidence identity.
          // It can still be retried with tighter tool responses and draft guidance.
          if (batch.to === batch.from) {
            run.phase = 'retry-modeling';
            this.store.writeBatchRun(id, run);
            await verifyRetry(batch);
            continue;
          }
          await shorten();
        }
      }
      signal.throwIfAborted();
      run.phase = 'validating';
      stage = 'draft-check';
      trace(stage, 'started', { revision: base.revision, operations: draft?.operations?.length });
      if (!draft || typeof draft.summary !== 'string' || !Array.isArray(draft.operations)) fail('invalid-output', 'model did not submit a valid Kit change set', diagnostic('decode-shape'));
      const input = { sourceId: id, cursor: batch.to, fingerprint: batch.fingerprint, expectedRevision: base.revision, requestId: run.batchId, summary: draft.summary, operations: draft.operations };
      this.checkDraft(input, base);
      run.operations = draft.operations.length;
      trace(stage, 'passed', { operations: run.operations });
      stage = 'source-check';
      trace(stage, 'started', range());
      await this.sources.validate(base.sources[id], batch.to, batch.fingerprint, { signal, target });
      signal.throwIfAborted();
      trace(stage, 'passed', range());
      run.phase = 'committing';
      stage = 'commit';
      trace(stage, 'started', { to: batch.to, cursor: base.sources[id].cursor, revision: input.expectedRevision });
      try {
        const current = this.store.read();
        if (!current.settings.consent) fail('cancelled', 'content authorization was withdrawn');
        if (current.revision !== base.revision && onlyPresentationChanged(base, current)) {
          input.expectedRevision = current.revision;
          input.operations = reviewOperations(base, current, input.operations).operations;
        }
        run.revision = this.store.applyBatch(input).revision;
      } catch (error) {
        if (!['conflict', 'protected', 'approval'].includes(error.code)) throw error;
        trace(stage, 'failed', errorTrace(error));
        stage = 'review';
        const proposalId = randomUUID();
        const current = this.store.read();
        trace(stage, 'started', { proposalId, cursor: current.sources[id].cursor });
        const review = this.store.commit({ expectedRevision: current.revision, requestId: `review-${run.batchId}`, actor: 'system', summary: '保留待审阅改动', operations: [{ type: 'proposal.put', proposal: { id: proposalId, sourceId: id, baseRevision: base.revision, summary: draft.summary, operations: draft.operations, cursor: batch.to, fingerprint: batch.fingerprint, reason: error.message } }, { type: 'source.update', id, patch: { status: 'review', error: null } }] });
        run.outcome = 'review';
        trace(stage, 'passed', { proposalId, revision: review.revision, cursor: current.sources[id].cursor }, false);
        return { status: 'review' };
      }
      run.outcome = 'committed';
      trace(stage, 'passed', { cursor: batch.to, revision: run.revision, operations: run.operations }, false);
      return { status: 'committed', more: batch.more };
    } catch (error) {
      if (signal.aborted && signal.reason === serviceShutdown) {
        run.outcome = 'interrupted';
        trace(stage, 'interrupted', { cursor: this.store.read().sources[id].cursor }, false);
        return { status: 'interrupted' };
      }
      const paused = signal.aborted || error.code === 'cancelled';
      run.outcome = paused ? 'paused' : 'failed';
      if (!paused) run.failure = { ...describeError(error, run.phase), stage };
      const last = run.trace.at(-1);
      if (last?.stage !== stage || !['failed', 'interrupted'].includes(last.outcome))
        trace(stage, paused ? 'interrupted' : 'failed', errorTrace(error), false);
      this.update(id, { status: paused ? 'paused' : 'error', error: run.failure?.message ?? null });
      if (paused) return { status: 'paused' };
      throw error;
    } finally {
      if (persistRun) {
        run.finishedAt = new Date().toISOString();
        this.store.writeBatchRun(id, run);
      }
    }
  }
  checkDraft(input, base) {
    if (typeof input.summary !== 'string' || !input.summary.trim() || input.summary.length > 3000)
      fail('invalid-output', 'summary must contain 1..3000 characters', diagnostic('summary-shape'));
    if (!Array.isArray(input.operations))
      fail('invalid-output', 'invalid batch size', diagnostic('kit-size'));
    const visible = new Set(scopeFor(base, input.sourceId).objects.map(o => o.id));
    for (const [index, op] of input.operations.entries()) {
      const rule = name => diagnostic(name, index + 1);
      if (!op || typeof op !== 'object' || Array.isArray(op)) fail('invalid-output', '每条操作必须是 JSON 对象', rule('operation-shape'));
      if (op.type === 'object.create') visible.add(op.object?.id);
      if (op.type === 'object.update' && !visible.has(op.id)) fail('forbidden', 'secretary may only update objects linked to this source', rule('object-scope'));
      if (op.type === 'placement.put' && op.placement?.sourceId !== input.sourceId) fail('forbidden', 'secretary cannot reorganize another session', rule('placement-source'));
      if (op.type === 'placement.put' && op.placement.objectId && !visible.has(op.placement.objectId)) fail('forbidden', 'cross-session reference needs explicit human basis', rule('placement-object'));
      if (op.type === 'relation.put' && (!visible.has(op.relation?.from) || !visible.has(op.relation?.to))) fail('forbidden', 'relation endpoints outside source context', rule('relation-endpoints'));
      const refs = op.object?.evidence ?? op.patch?.evidence ?? op.relation?.evidence ?? [];
      if (!Array.isArray(refs)) fail('invalid-output', 'evidence must be an array', rule('evidence-shape'));
      for (const ref of refs) {
        if (!ref || ref.sourceId !== input.sourceId || !Number.isSafeInteger(ref.seq) || ref.seq > input.cursor || ref.seq < 0)
          fail('invalid-output', 'evidence lies outside observed source', rule('evidence-scope'));
      }
    }
    this.store.validateBatch(input, base);
    checkModelRelations(input.operations,base);
    checkVerificationChanges(input.operations, base, input);
  }
  async tick() {
    if (this.stopped) return;
    const state = this.store.read();
    if (!state.settings.consent) return;
    for (const s of Object.values(state.sources)) {
      const history = this.historyJob(s);
      const eligible = history && !['completed', 'abandoned'].includes(history.status) ? history.status === 'queued' : state.settings.automatic && s.tracking;
      if (!eligible || s.kind === 'archive' || this.running.has(s.id) || ['error', 'review', 'paused'].includes(s.status)) continue;
      try { await this.process(s.id, { quiet: true }); } catch { /* Per-source error is retained for explicit retry. */ }
    }
  }
  async pause(id) { const job = this.running.get(id); if (job) { job.controller.abort(); await job.promise.catch(() => {}); } }
  async dispose() { this.stopped = true; for (const j of this.running.values()) j.controller.abort(serviceShutdown); await Promise.allSettled([...this.running.values()].map(j => j.promise)); }
  async accept(id, expectedRevision) {
    const s = this.store.read(), p = Object.hasOwn(s.proposals, id) ? s.proposals[id] : null;
    if (!p || p.status !== 'pending') fail('missing', 'pending proposal not found');
    const trace = this.reviewTrace(p);
    try {
      if (s.revision !== expectedRevision) fail('conflict', 'reload before approving');
      const review = this.review(id);
      if (review.conflicts.length) fail('conflict', '提案生成后，相关内容已改变。保留当前修改，请拒绝此提案后重新分析。', { conflicts: review.conflicts });
      const source = s.sources[p.sourceId];
      const job = this.historyJob(source);
      await this.sources.validate(source, p.cursor, p.fingerprint, { target: job?.status === 'review' ? job.target : undefined });
      const result = this.store.applyBatch({ sourceId: p.sourceId, cursor: p.cursor, fingerprint: p.fingerprint, expectedRevision, requestId: `approval-${id}`, summary: p.summary, operations: review.operations, proposalId: id });
      trace('passed', { code: 'accepted', cursor: p.cursor, revision: result.revision });
      if (job?.status === 'review') this.store.writeHistoryJob(p.sourceId, { ...job, status: p.cursor >= job.target.cursor ? 'completed' : 'queued' });
      return result;
    } catch (error) { trace('failed', errorTrace(error)); throw error; }
  }
  reject(id, expectedRevision) {
    const state = this.store.read();
    const proposal = Object.hasOwn(state.proposals, id) ? state.proposals[id] : null;
    if (!proposal || proposal.status !== 'pending') fail('missing', 'pending proposal not found');
    const trace = this.reviewTrace(proposal);
    try {
      const result = this.store.commit({ expectedRevision, summary: '拒绝秘书改动，保留原进度供重新分析', actor: 'user', operations: [
        { type: 'proposal.resolve', id, status: 'rejected' },
      ] });
      trace('passed', { code: 'rejected', cursor: state.sources[proposal.sourceId].cursor, revision: result.revision });
      return result;
    } catch (error) { trace('failed', errorTrace(error)); throw error; }
  }
  reviewTrace(proposal) {
    const trace = (outcome, detail) => {
      const run = this.store.recentBatches(proposal.sourceId).find(batch => batch.trace?.some(entry => entry.proposalId === proposal.id));
      if (!run) return;
      appendTrace(run, 'review', outcome, { ...detail, proposalId: proposal.id });
      this.store.writeBatchRun(proposal.sourceId, run, { historical: true });
    };
    trace('started');
    return trace;
  }
  review(id) {
    const current = this.store.read(), p = current.proposals[id];
    if (!p || p.status !== 'pending') fail('missing', 'pending proposal not found');
    const base = this.store.snapshot(p.baseRevision);
    return { revision: current.revision, baseRevision: p.baseRevision, ...reviewOperations(base, current, p.operations) };
  }
}
