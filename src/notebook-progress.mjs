// Writing and checking alternate. Long parallel jobs reserve more wall time
// for the sequential directory. Keep the same weights until publication.
const milestones = { source: 0, lead: 98, done: 99, published: 100, unchanged: 100 };

function remainingTime(ms, en) {
  if (en && ms < 60_000) return 'Under 1 min left';
  if (ms < 60_000) return '预计剩余不到 1 分钟';
  const minutes = ms > 30 * 60_000 ? Math.ceil(ms / 300_000) * 5 : Math.ceil(ms / 60_000);
  const hours = Math.floor(minutes / 60);
  if (en) return [hours && hours + ' hr', minutes % 60 && minutes % 60 + ' min','left'].filter(Boolean).join(' ');
  return '预计剩余 ' + [hours && hours + ' 小时', minutes % 60 && minutes % 60 + ' 分钟'].filter(Boolean).join(' ');
}

export function notebookProgress(job, now = Date.now(), language = 'zh') {
  const en=language==='en';
  const estimating=en?'Estimating time left':'正在估算剩余时间';
  const stage = job.stage === 'review' ? 'read' : job.stage;
  const synthesis = { outline:[0,5,'份'], routing:[5,35,'节'], synthesis:[40,59,'条问答'] };
  const step = Object.hasOwn(synthesis,stage) && synthesis[stage];
  // Combined jobs reserve the last fifth for reviewing the completed book.
  // Legacy jobs and a standalone pass over an old edition keep their own scale.
  if (job.finalPass && job.mode !== 'synthesis' && !['done','published','unchanged'].includes(stage)) {
    const result = notebookProgress({...job,finalPass:false},now,language);
    if (result.percent != null) {
      result.percent = Math.round((step ? 80 + .19 * result.percent : .8 * result.percent)*10)/10;
    }
    return result;
  }
  if (!step && stage !== 'read' && stage !== 'directory') {
    const eta = job.running && stage === 'source' ? estimating : '';
    return { percent: milestones[stage] ?? null, count: '', eta };
  }

  const readWeight = job.readWeight === 55 ? 55 : 90;
  const [offset, weight, unit] = step || (stage === 'read' ? [0, readWeight, '段'] : [readWeight, 98 - readWeight, '节']);
  const total = Number.isSafeInteger(job.total) && job.total > 0 ? job.total : 0;
  const done = Number.isSafeInteger(job.done) ? Math.max(0, Math.min(job.done, total)) : 0;
  const progress = total ? weight * done / total : 0;
  const percent = Math.round((offset + progress) * 10) / 10;
  const count = !total ? '' : en ? done + ' / ' + total + ' complete' : '已完成 ' + done + ' / ' + total + ' ' + unit;

  // Measure completed units per wall-clock interval, not requests. Parallel
  // calls, retries and cached receipts have no 1:1 relationship to units.
  let eta = '';
  if (job.running && (!total || done < total)) {
    eta = estimating;
    const fresh = stage === 'read' && !job.reused;
    const started = job.phaseStarted ?? (fresh ? job.started : null);
    const base = job.phaseBase ?? (fresh ? 0 : null);
    const elapsed = now - started;
    if (Number.isFinite(started) && started > 0 && elapsed >= 5000 &&
        Number.isSafeInteger(base) && base >= 0 && done - base >= 3) {
      const measured = weight * (done - base) / total;
      // Lead and save cost roughly one call, not a quarter of a long directory.
      const remaining = stage === 'directory' ?
        (total - done + Math.min(27, total)) * elapsed / (done - base) :
        elapsed * (100 - offset - progress) / measured;
      eta = remainingTime(remaining,en);
    }
  }
  return { percent, count, eta };
}
