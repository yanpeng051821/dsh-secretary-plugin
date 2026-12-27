// Only this allow-list crosses from the local batch index to the model.
const candidateLimit = 12;
const priority = (row, from) => row.isError === true ? 5
  : (row.match === 'matched' && row.callSeq < from) || row.hint === 'config-readback' ? 4
  : row.type === 'source-summary' ? 3 : row.type === 'tool-result' ? 2 : 1;

export function batchReader(batch) {
  if (!batch) return null;
  const { sourceId, from, to, total, more, importCoverage } = batch;
  const users = [], assistant = [];
  let userSeq = null;
  for (const { seq, role, time, text, truncated } of batch.events) {
    if (role === 'user') {
      userSeq = seq;
      users.push({ seq, time, text, truncated });
    } else if (role === 'assistant') assistant.push({ seq, userSeq });
  }
  const index = batch.evidenceIndex;
  let pos = 0, owner = null;
  const catalogue = index.map(({ seq, type, tool, isError, match, callSeq, callTool, hint }) => {
    while (pos < users.length && users[pos].seq <= seq) owner = users[pos++].seq;
    const row = { seq, userSeq: owner, type, tool: tool ?? callTool, isError, match, callSeq,
      ...(['config-readback','sample','no-output'].includes(hint) ? {hint} : {}) };
    return { ...row, priority: priority(row, from) };
  });
  // Cover the chronological span within a tier; a long sampling loop should
  // not crowd the last measurement entirely out of the first directory page.
  const candidates = [];
  for (const tier of [5,4,3,2,1]) {
    const rows = catalogue.filter(r => r.priority === tier);
    const n = Math.min(rows.length, candidateLimit - candidates.length);
    for (let i = 0; i < n; i++) candidates.push(rows[n === 1 ? rows.length-1 : Math.round(i*(rows.length-1)/(n-1))]);
    if (candidates.length === candidateLimit) break;
  }
  const projection = { sourceId, from, to, total, more, importCoverage, skeleton: { users, assistant },
    ...(batch.priorUsers?.length ? { handoff: { users: batch.priorUsers, role: '上批边界前最近的用户原话节选，仅用于理解指代，不是本批新证据，不代表任务一定延续。' } } : {}),
    evidence: { candidates, total: index.length, omitted: index.length - candidates.length },
    reading: '先读用户骨架。userSeq 是最近的本批用户消息，不证明业务归属；null 表示本批没有前置用户消息。用 cognitive_read(kind:batch_evidence,userSeq,offset) 翻目录，再用 cognitive_evidence 补读。关注已匹配的结果，callSeq 已说明配对，不必例行再读调用；连续采样优先核对末次非空结果与关键变化，不按时间从头用完预算。' };
  return { projection, list({ userSeq, offset = 0, limit = 6 }) {
    if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isInteger(limit) || limit < 1 || limit > 50)
      throw new Error('Invalid batch evidence page');
    const rows = userSeq === undefined ? catalogue : catalogue.filter(row => row.userSeq === userSeq);
    return { items: rows.slice(offset, offset + limit), total: rows.length, nextOffset: offset + limit < rows.length ? offset + limit : null };
  } };
}

export const hierarchicalBatch = batch => batchReader(batch)?.projection ?? null;
