import { createRequire } from 'node:module';
import { realpathSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { fail } from './store.mjs';

// Load the host's installed codec, including standalone use from a linked DSH plugin.
const require = createRequire(import.meta.url);
let loaded;
export function historySdk() {
  if (loaded) return loaded;
  const load = r => ({
    ...r('@deepseek-ai/dsh-session-format-v3-to-v4'),
    ...r('@deepseek-ai/dsh-session-persistence'),
    ...r('@deepseek-ai/dsh-session'),
  });
  try { return loaded = load(require); } catch (error) { if (error.code !== 'MODULE_NOT_FOUND') throw error; }
  for (const dir of (process.env.PATH ?? '').split(delimiter)) {
    let executable;
    try { executable = realpathSync(join(dir, process.platform === 'win32' ? 'dsh.cmd' : 'dsh')); } catch { continue; }
    try { return loaded = load(createRequire(executable)); } catch (error) { if (error.code !== 'MODULE_NOT_FOUND') throw error; }
  }
  fail('configuration', 'installed DSH v4 session codec is required for history indexing');
}

const keys = new Set(['seq', 'type', 'time', 'data', 'ignorable', 'surfaceOp', 'sourceEventSeqs']);
export function decodeHeader(row, id) {
  if (row?.type !== 'session' || row.version !== 4 || row.id !== id) fail('source-changed', 'unexpected DSH generation or session identity');
  return historySdk().releasedV4SessionFormatCodec.decodeHeader(row);
}

// V4 encodes sourceEventSeqs as inclusive ranges. The public artifact decoder
// starts at seq zero; an independently indexed tail must resume at its real seq.
export function decodeEvent(row, seq, header) {
  if (!row || row.seq !== seq || typeof row.type !== 'string' || !Number.isSafeInteger(row.time)
    || !Object.hasOwn(row, 'data') || Object.keys(row).some(key => !keys.has(key))
    || (row.ignorable !== undefined && row.ignorable !== true)) fail('source-changed', `invalid DSH envelope at seq ${seq}`);
  const sdk = historySdk();
  sdk.assertV4RowAdmission(row, sdk.KNOWN_SESSION_EVENT_TYPES);
  if (row.sourceEventSeqs !== undefined) {
    const refs = [], seen = new Set();
    let ranged = false;
    if (!Array.isArray(row.sourceEventSeqs)) fail('source-changed', `bad sourceEventSeqs at ${seq}`);
    for (const item of row.sourceEventSeqs) {
      const range = Array.isArray(item);
      const [lo, hi] = range ? item : [item, item];
      if ((range && item.length !== 2) || !Number.isSafeInteger(lo) || !Number.isSafeInteger(hi)
        || lo < 0 || hi < lo || hi >= seq || hi - lo + 1 > seq - refs.length) fail('source-changed', `bad source range at ${seq}`);
      ranged ||= range;
      for (let n = lo; n <= hi; n++) {
        if (seen.has(n)) fail('source-changed', `duplicate source reference at ${seq}`);
        seen.add(n); refs.push(n);
      }
    }
    if (ranged && refs.some((v, i) => i && v <= refs[i - 1])) fail('source-changed', `unordered source range at ${seq}`);
    row.sourceEventSeqs = refs;
  }
  sdk.validateStoredEvents(header, [row]);
  return row;
}

// Coordinates in the import manifest are original one-based turn positions,
// not event seqs. Never infer original completeness from a DSH turn/end.
export function importCoverageOf(event) {
  if (event?.seq !== 0 || event.type !== 'plugin:session-importer/provenance' || event.ignorable !== true) return null;
  const d = event.data ?? {}, c = d.coverage;
  const count = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
  const unknown = {
    provenanceSeq: 0, mode: ['full-fidelity', 'resume-lite'].includes(d.mode) ? d.mode : null,
    sourceHash: typeof d.sourceHash === 'string' && /^[0-9a-f]{64}$/i.test(d.sourceHash) ? d.sourceHash : null,
    importedAt: count(d.importedAt) !== null && d.importedAt <= 8640000000000000 ? d.importedAt : null,
    observedTurns: null, retainedTurns: count(d.retainedTurns), droppedTurns: count(d.droppedTurns),
    retainedRanges: null, omittedRanges: null, rangesTruncated: false, importedSpan: 'unknown', originalCompleteness: 'unknown', status: 'unknown',
  };
  if (c?.version !== 1 || !unknown.mode || c.mode !== unknown.mode || count(c.observedTurns) === null) return unknown;
  if (!unknown.sourceHash || !c.source || c.source.hash !== unknown.sourceHash ||
    typeof d.sourceAgent !== 'string' || !d.sourceAgent || c.source.agent !== d.sourceAgent ||
    typeof d.sourceSessionId !== 'string' || !d.sourceSessionId || c.source.sessionId !== d.sourceSessionId ||
    c.originalCompleteness !== 'unknown' || c.status !== 'unknown') return unknown;
  const { retainedRanges: keep, omittedRanges: omit, observedTurns } = c;
  if (!Array.isArray(keep) || !Array.isArray(omit)) return unknown;
  // Merge the two ordered lists without copying them. A gap, overlap or
  // out-of-order entry anywhere invalidates even the first displayed range.
  let k = 0, o = 0, end = 0, retainedTurns = 0;
  while (k < keep.length || o < omit.length) {
    const kept = k < keep.length && keep[k]?.start === end + 1;
    const r = kept ? keep[k++] : omit[o++];
    if (r?.start !== end + 1 || count(r.end) === null || r.end < r.start || r.end > observedTurns) return unknown;
    if (kept) retainedTurns += r.end - end;
    end = r.end;
  }
  if (end !== observedTurns) return unknown;
  const droppedTurns = end - retainedTurns;
  const importedSpan = !observedTurns ? 'unknown' : droppedTurns ? 'partial' : 'all-observed';
  if (importedSpan !== c.importedSpan || (unknown.mode === 'full-fidelity' && droppedTurns > 0) ||
    retainedTurns !== unknown.retainedTurns || droppedTurns !== unknown.droppedTurns) return unknown;
  const sample = list => list.slice(0, 32).map(({ start, end }) => ({ start, end }));
  return { ...unknown, observedTurns, retainedTurns, droppedTurns, importedSpan, retainedRanges: sample(keep), omittedRanges: sample(omit), rangesTruncated: keep.length > 32 || omit.length > 32 };
}

export function importContextProjectionOf(event) {
  if (event?.seq !== 0 || event.type !== 'plugin:session-importer/provenance' || event.ignorable !== true) return null;
  const { contextProjection: p, activeContext, mode } = event.data ?? {};
  return mode === 'full-fidelity' && ['native-snapshot', 'native-resume', 'bounded-history'].includes(activeContext?.kind) && p?.version === 1
    && Number.isSafeInteger(p.startSeq) && p.startSeq > 0 && Number.isSafeInteger(p.endSeq) && p.endSeq > p.startSeq
    ? { startSeq: p.startSeq, endSeq: p.endSeq } : null;
}
