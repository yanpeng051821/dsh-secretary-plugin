// Deterministic helpers the host can apply without model judgement:
//   1. version links for artifacts written to the same path (from write receipts),
//   2. evidence source labels (user quote / assistant reply / tool result),
//   3. image reference hints in user turns.
// None of these assert execution facts or invent ownership.
import { digest } from './sources.mjs';

const refsOf = row => Array.isArray(row?.refs) ? row.refs : Array.isArray(row?.evidence) ? row.evidence.map(e => e.seq).filter(Number.isSafeInteger) : [];
const rowsOf = graph => graph?.objects ? Object.values(graph.objects) : [...(graph?.tasks ?? []), ...(graph?.facts ?? [])];

export function deriveVersionLinks(graph, receipts = []) {
  const links = [];
  const seen = new Set((graph?.links ?? []).map(l => [l.from, l.kind, l.to].join('/')));
  const artifacts = rowsOf(graph).filter(o => o.type === 'artifact');
  const textOf = o => `${o.title ?? ''}\n${o.fields?.summary ?? o.summary ?? ''}`;
  const groups = new Map();
  for (const receipt of receipts) {
    const path = typeof receipt?.path === 'string' ? receipt.path.trim() : '';
    const file = typeof receipt?.file === 'string' && receipt.file.length <= 300
      ? receipt.file : path ? path.split('/').at(-1) : '';
    if ((!path && !file) || path.length > 300 || !Number.isInteger(receipt.seq) || receipt.seq < 0) continue;
    const byText = artifacts.filter(a => (path && textOf(a).includes(path)) || (file && textOf(a).includes(file)));
    const key = path || file;
    if (!byText.length) continue;
    // Prefer the artifact whose own evidence cites this receipt; otherwise any
    // artifact naming the same path (the receipt still fixes the version order).
    const byRef = byText.filter(a => refsOf(a).includes(receipt.seq));
    const matched = byRef.length ? byRef : byText;
    if (!groups.has(key)) groups.set(key, new Map());
    for (const artifact of matched) groups.get(key).set(artifact.id, Math.max(groups.get(key).get(artifact.id) ?? -1, receipt.seq));
  }
  for (const [path, byArtifact] of groups) {
    const ordered = [...byArtifact.entries()].sort((a, b) => a[1] - b[1] || String(a[0]).localeCompare(String(b[0])));
    for (let i = 1; i < ordered.length; i++) {
      const [newer, newerSeq] = ordered[i], [older, olderSeq] = ordered[i - 1];
      if (newer === older) continue;
      const key = [newer, 'revises', older].join('/');
      if (seen.has(key)) continue;
      seen.add(key);
      links.push({ from: newer, to: older, kind: 'revises', basis: `同一写入路径 ${path} 的后续版本`,
        refs: [...new Set([newerSeq, olderSeq])] });
    }
  }
  return links;
}

export function mergeDerivedLinks(graph, links) {
  const existing = new Set((graph.links ?? []).map(l => [l.from, l.kind, l.to].join('/')));
  const added = (links ?? []).filter(l => !existing.has([l.from, l.kind, l.to].join('/')));
  return added.length ? { ...graph, links: [...(graph.links ?? []), ...added] } : graph;
}

export function evidenceKinds(graph, { userSeqs = [], directory = [] } = {}) {
  const users = new Set(userSeqs);
  const types = new Map((directory ?? []).map(r => [r.seq, r.type]));
  const kindOf = seq => {
    if (users.has(seq)) return 'user-quote';
    const type = types.get(seq);
    if (type === 'assistant') return 'assistant-reply';
    if (type === 'tool-result') return 'tool-result';
    if (type === 'tool-call') return 'tool-call';
    return 'unknown';
  };
  const result = {};
  for (const row of rowsOf(graph)) {
    if (!row?.id) continue;
    result[row.id] = [...new Set(refsOf(row))].map(seq => ({ seq, kind: kindOf(seq) }));
  }
  return result;
}

const imagePattern = /@image#\d+|!\[[^\]]*\]\([^)]+\)|\b[\w./-]+\.(?:png|jpe?g|gif|webp|bmp|pdf)\b|Clipboard_Screenshot/giu;

export function imageMentions(rows) {
  const hits = [];
  for (const row of rows ?? []) {
    const text = typeof row?.text === 'string' ? row.text : '';
    const count = (text.match(imagePattern) ?? []).length;
    if (count) hits.push({ seq: row.seq, count });
  }
  return hits;
}

// Candidate Kit operations for the derived version links. The caller still runs
// the unchanged admission check on the whole draft; nothing is published unless
// it passes and every evidence address was issued.
export function versionRelationOps(graph, receipts, sourceId, issued, existing = new Set()) {
  const allowed = issued instanceof Set ? issued : new Set(issued ?? []);
  return deriveVersionLinks(graph, receipts)
    .filter(l => l.refs.every(n => allowed.has(n)))
    .map(l => ({ type: 'relation.put', relation: {
      id: 'edge-' + digest([l.from, l.kind, l.to]).slice(0, 24),
      from: l.from, to: l.to, kind: l.kind, basis: l.basis,
      evidence: l.refs.map(seq => ({ sourceId, seq })) } }))
    .filter(op => !existing.has(op.relation.id));
}

// Deterministic evidence strength: what a cited address can at most support.
// This does not judge semantics; a user statement stays a statement whether it
// is a requirement, a self-report or a claim about a machine.
const strengthOf = { 'user-quote': 'user-statement', 'assistant-reply': 'assistant-claim',
  'tool-call': 'call-attempt', 'tool-result': 'tool-result', unknown: 'unknown' };
export function evidenceStrength(graph, { userSeqs = [], directory = [] } = {}) {
  const kinds = evidenceKinds(graph, { userSeqs, directory });
  const result = {};
  for (const [id, rows] of Object.entries(kinds)) result[id] = rows.map(row => ({ seq: row.seq, strength: strengthOf[row.kind] ?? 'unknown' }));
  return result;
}
