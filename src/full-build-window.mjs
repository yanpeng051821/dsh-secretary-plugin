// Move multi-turn full-build dispatches out of the outgoing request only.
// The native agent log and the Kit timeline stay intact for lookup. This was
// previously a research driver hook; it now lives with the engine.
export function timelineStart(messages, review = false) {
  const turns = messages.flatMap(({ role, content }, i) => {
    if (role !== 'user') return [];
    const text = typeof content === 'string' ? content : content?.find(c => c.type === 'text')?.text;
    try {
      const value = JSON.parse(text);
      return value?.framework && value?.stage && value?.instruction ? [{ i, kind: value.stage }] : [];
    } catch { return []; }
  });
  if (review) return turns.find(t => t.kind === 'skeleton')?.i ?? -1;
  const at = turns.findIndex(t => t.kind === 'timeline');
  return at >= 0 && turns.slice(at).every(t => t.kind === 'timeline') ? turns[at].i : -1;
}

// Called at a new dispatch boundary only. The DSH log is append-only.
export function compactPages(session, createUserMessage, checkpoint, stage) {
  const messages = session.deriveMessages(), nodes = session.surface.nodes;
  if (messages.length !== nodes.length) throw Error('会话投影和序号不一致');
  const review = stage === 'reconcile';
  if (review && (!checkpoint.finalGraph || !checkpoint.operations?.length || checkpoint.stage !== 'reconcile')) return false;
  const start = timelineStart(messages, review);
  if (start < 0 || stage === 'timeline' && Buffer.byteLength(JSON.stringify(messages.slice(start))) < 96000) return false;
  const seqs = nodes.slice(start);
  const text = review ? '复核草稿已保存，尚未提交。后续按本批输入核对，以下是草稿对象及引用。\n' +
    JSON.stringify([...checkpoint.finalGraph.tasks, ...checkpoint.finalGraph.facts].map(o => [o.id, o.title, o.refs])) :
    '时间线检查点，已保存 ' + checkpoint.userMessages + ' 条，下一页从 ' + JSON.stringify(checkpoint.position) + ' 继续。条目通过 full_lookup 查阅，以下是最近的已保存标题和引用。\n' +
    JSON.stringify(checkpoint.timeline.slice(-12).map(({ title, refs }) => [title, refs]));
  const note = createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] });
  session.append('user/message', note, { surfaceOp: { op: 'replace', startSeq: seqs[0], endSeq: seqs.at(-1) }, sourceEventSeqs: seqs });
  return true;
}
