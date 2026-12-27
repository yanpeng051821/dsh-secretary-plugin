// https://api-docs.deepseek.com/zh-cn/quick_start/pricing/ (2026-12-26).
// Flash CNY per million tokens. DSH reports disjoint uncached / read / write / output.
// Holidays are conservatively priced as normal weekdays. The provider bill is authoritative.
export function peakTime(now = Date.now()) {
  const beijing = new Date(now + 8 * 3600000);
  const day = beijing.getUTCDay(), h = beijing.getUTCHours();
  return day > 0 && day < 6 && ((h >= 9 && h < 12) || (h >= 14 && h < 18));
}

export function newMeter(oldTokens = 0) {
  return { oldTokens, input: 0, cached: 0, output: 0, reported: 0, unreported: 0, estimated: 0, calls: 0 };
}
const count = n => Number.isSafeInteger(n) && n >= 0 ? n : 0;

export function addUsage(meter, usage, peak) {
  const input = count(usage.inputTokens) + count(usage.cacheWriteTokens);
  const cached = count(usage.cacheReadTokens);
  const output = count(usage.outputTokens);
  meter.input += input;
  meter.cached += cached;
  meter.output += output;
  meter.reported += (input + cached * 0.02 + output * 4) * (peak ? 2 : 1) / 1e6;
  meter.calls++;
  return input + cached + output;
}

export function costOf(meter, peak = peakTime()) {
  // Earlier releases saved totals only. Re-estimate these using measured mix
  // once enough new responses have arrived. Never present this as a statement.
  const tokens = meter.input + meter.cached + meter.output;
  const rate = meter.calls >= 8 && tokens ? meter.reported / tokens : (peak ? 3 : 1.5) / 1e6;
  const spent = meter.reported + meter.oldTokens * rate + meter.estimated;
  return { spent, approximate: !!(meter.oldTokens || meter.unreported) };
}


// Reserve the entire output allowance and a conservative UTF-8 input bound
// before starting a request. A small remaining balance serializes the queue.
export function requestAllowance(req, maxTokens, now = Date.now()) {
  const peak = peakTime(now) || peakTime(now + 180000);
  const input = Buffer.byteLength(req.system) + Buffer.byteLength(req.content) + 256;
  return (input + maxTokens * 4) * (peak ? 2 : 1) / 1e6;
}

export function budgetGuard(job, signal) {
  const pending = new Set();
  let reserved = 0;
  return async (allowance, send) => {
    if (job.budgetYuan == null) return send();
    while (true) {
      signal.throwIfAborted();
      const spent = job.cost.spent;
      if (spent + reserved + allowance <= job.budgetYuan) break;
      if (!pending.size) throw Object.assign(new Error('budget'), { code:'budget' });
      await Promise.race(pending);
    }
    const {promise, resolve} = Promise.withResolvers();
    pending.add(promise);
    reserved += allowance;
    try { return await send(); }
    finally {
      reserved -= allowance;
      pending.delete(promise);
      resolve();
    }
  };
}
