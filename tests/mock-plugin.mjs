import { LlmAdapter, createUserMessage, createToolResultMessage, createAssistantMessage } from '@deepseek-ai/dsh-llm';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { mkdir } from 'node:fs/promises';
import { SecretaryCatalog } from '../src/catalog.mjs';
import { Sources } from '../src/sources.mjs';

export const inject = ['llm', 'agents', 'sessions', 'sessionPersistence', 'connection', 'agentDefaultModel', 'workspaceRegistry'];
export const name = 'secretary-synthetic-test-provider';
class SyntheticAdapter extends LlmAdapter {
  providerInfo(provider) { return { id: provider, name: 'Synthetic local test (no network)' }; }
  async listModels(provider) { return ['synthetic-kit', 'synthetic-limit', 'synthetic-repeat-limit', 'synthetic-reminder', 'synthetic-context', 'synthetic-tool-json'].map(id => ({ provider, id, name: id })); }
  async *stream(options) {
    const names = options.tools?.map(t => t.name) ?? [];
    const textSubmission = !names.includes('cognitive_submit');
    if (names.slice().sort().join('/') !== (textSubmission ? 'cognitive_evidence/cognitive_read' : 'cognitive_evidence/cognitive_read/cognitive_repair/cognitive_submit') ||
        (textSubmission && options.model !== 'synthetic-tool-json')) throw new Error('Secretarial agent has unexpected tools');
    for (const tool of options.tools) if (tool.parameters?.type !== 'object' || !tool.parameters.properties || !Array.isArray(tool.parameters.required)) throw new Error('Expected actual JSON Schema tool parameters');
    let payload;
    for (const message of options.messages) for (const part of message.content ?? []) {
      if (part.type !== 'text') continue;
      try { const value = JSON.parse(part.text); if (value.batch) payload = value; } catch { /* Not the batch envelope. */ }
    }
    if (!payload) throw new Error('Missing batch envelope');
    const { batch } = payload;
    if (options.model === 'synthetic-tool-json') {
      if (!textSubmission) {
        yield { type: 'finish', reason: { kind: 'error', failure: { code: 'MALFORMED_RESPONSE', message: 'DeepSeek Messages stream: tool input is invalid JSON' } } };
        return;
      }
      const id = `recovered-${batch.from}`, sourceId = batch.sourceId;
      const changes = { summary: 'Recovered without a submit tool', operations: [
        { type: 'object.create', object: { id, type: 'event', title: 'Recovered from malformed tool arguments',
          evidence: [{ sourceId, seq: batch.skeleton.users[0]?.seq ?? batch.evidence.candidates[0].seq }] } },
        { type: 'placement.put', placement: { id: `entry-${id}`, sourceId, objectId: id } },
      ] };
      const correction = options.messages.some(m => m.role === 'user' && m.content?.some(p =>
        p.type === 'text' && p.text.includes('"code":"evidence-scope"')));
      if (!correction) changes.operations[0].object.evidence[0].seq = batch.to + 1;
      yield { type: 'text-delta', index: 0, text: `BEGIN_COGNITIVE_CHANGESET\n${JSON.stringify(changes)}\nEND_COGNITIVE_CHANGESET` };
      yield { type: 'finish', reason: { kind: 'stop' } };
      return;
    }
    if (options.model !== 'synthetic-kit') {
      if (options.model === 'synthetic-context' && !batch.more) {
        yield { type: 'finish', reason: { kind: 'error', failure: { code: 'CONTEXT_WINDOW_EXCEEDED', message: 'Synthetic input window' } } };
        return;
      }
      if (options.model === 'synthetic-repeat-limit' || (options.model === 'synthetic-limit' && !batch.more)) {
        yield { type: 'reasoning-delta', index: 0, text: 'Synthetic output ceiling.' };
        yield { type: 'finish', reason: { kind: 'max-tokens' } }; return;
      }
      if (options.model === 'synthetic-reminder' && !options.messages.some(m => m.content?.some(p => p.type === 'text' && p.text.startsWith('请停止补读')))) {
        yield { type: 'text-delta', index: 0, text: 'Synthetic text-only first response.' };
        yield { type: 'finish', reason: { kind: 'stop' } }; return;
      }
      yield { type: 'tool-call-delta', index: 0, id: `call-${randomUUID()}`, name: 'cognitive_submit', argumentsDelta: JSON.stringify({ changes: { summary: 'Synthetic explicit no-op', operations: [] } }) };
      yield { type: 'finish', reason: { kind: 'tool-calls' } }; return;
    }
    if (!batch.evidence.candidates.some(e => e.type === 'tool-call')) throw new Error('Native tool call not discoverable');
    const resultCount = options.messages.filter(m => m.role === 'tool').length;
    if (resultCount < 2) {
      yield { type: 'tool-call-delta', index: 0, id: `call-${randomUUID()}`, name: resultCount === 0 ? 'cognitive_read' : 'cognitive_evidence', argumentsDelta: JSON.stringify(resultCount === 0 ? { kind: 'objects', query: '合成', limit: 10 } : { seq: batch.evidence.candidates.find(e => e.type === 'tool-call').seq }) };
      yield { type: 'finish', reason: { kind: 'tool-calls' } }; return;
    }
    if (resultCount > 2) { yield { type: 'text-delta', index: 0, text: 'Synthetic batch staged.' }; yield { type: 'finish', reason: { kind: 'stop' } }; return; }
    const sourceId = batch.sourceId, id = `synthetic-task-${sourceId}-${batch.from}`;
    const changes = { summary: '合成模型：建立任务与入口', operations: [
      { type: 'object.create', object: { id, type: 'task', title: `合成任务 ${batch.from}`, status: '待核实', fields: { note: '由确定性测试提供方生成，不是模型质量证明' }, evidence: [{ sourceId, seq: batch.skeleton.users[0]?.seq ?? batch.evidence.candidates.find(e => e.type === 'tool-call').seq }], certainty: 'requirement' } },
      { type: 'placement.put', placement: { id: `entry-${id}`, sourceId, objectId: id, parentId: null } },
    ] };
    yield { type: 'tool-call-delta', index: 0, id: `call-${randomUUID()}`, name: 'cognitive_submit', argumentsDelta: JSON.stringify({ changes: JSON.stringify(changes) }) };
    yield { type: 'finish', reason: { kind: 'tool-calls' } };
  }
}
export function apply(ctx) {
  ctx.llm.registerAdapter(['secretary-test'], new SyntheticAdapter());
  ctx.connection.fetch.register({ path: '/api/secretary-test/default', methods: ['POST'], requestBody: 'buffered', async fetch() {
    await ctx.agentDefaultModel.saveSelection({ provider: 'secretary-test', model: 'synthetic-kit' });
    return Response.json({ saved: true });
  } });
  ctx.connection.fetch.register({ path: '/api/secretary-test/seed', methods: ['POST'], requestBody: 'buffered', async fetch() {
    try {
    const key = randomUUID(), id = `imported-synthetic-source-${key}`;
    const path = join(process.env.DSH_HOME, 'fixtures', key), title = `合成 DSH 会话 ${key.slice(0,8)}`, workspace = `合成工作区 ${key.slice(0,8)}`;
    await mkdir(path, { recursive: true });
    const target = await ctx.workspaceRegistry.create(path, workspace);
    const handle = await ctx.agents.create({ sessionId: id, meta: { cwd: target.path } });
    try {
      handle.agent.session.append('user/message', createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '合成测试：保持旧长稳运行，准备新实例。' }] }), { surfaceOp: 'append' });
      handle.agent.session.append('session/title', { title, source: { kind: 'user' }, messageSeqs: [] });
      appendToolEvidence(handle.agent.session);
      await ctx.sessions.flush(handle.agent.session);
    } finally { await handle.dispose(); }
    await target.attachSession(id);
    return Response.json({ id, title, workspace: target.title });
    } catch (error) { return Response.json({ error: error.message, stack: error.stack }, { status: 500 }); }
  } });
  ctx.connection.fetch.register({ path: '/api/secretary-test/append', methods: ['POST'], requestBody: 'buffered', async fetch(request) {
    try {
    const { id } = await request.json();
    if (!id?.startsWith('imported-synthetic-source-')) return new Response('fixture only', { status: 403 });
    const handle = await ctx.agents.resume({ resumeSessionId: id });
    try { handle.agent.session.append('user/message', createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '追加合成证据：目标消息大小改为1k，不意味着实际机器已更新。' }] }), { surfaceOp: 'append' }); appendToolEvidence(handle.agent.session); await ctx.sessions.flush(handle.agent.session); }
    finally { await handle.dispose(); }
    return Response.json({ id });
    } catch (error) { return Response.json({ error: error.message, stack: error.stack }, { status: 500 }); }
  } });
  ctx.connection.fetch.register({ path: '/api/secretary-test/proposal', methods: ['POST'], requestBody: 'buffered', async fetch(request) {
    const { secretaryId } = await request.json();
    const catalog = new SecretaryCatalog(join(process.env.DSH_HOME, 'cognitive-secretary'));
    try {
      const store = catalog.get(secretaryId).store, base = store.read();
      const sourceId = base.primarySourceId, source = base.sources[sourceId];
      if (!source?.locator.startsWith('imported-synthetic-source-') || !base.objects['demo-config']) throw new Error('Synthetic workspace required');
      const batch = await new Sources(ctx).batch(source);
      const id = randomUUID();
      store.commit({ expectedRevision: base.revision, actor: 'system', operations: [{ type: 'proposal.put', proposal: { id, sourceId, baseRevision: base.revision, summary: '合成提案：核对实例规格', reason: '受保护对象需要审阅', operations: [{ type: 'object.update', id: 'demo-config', patch: { fields: { capacity: '拟议规格' }, evidence: [{ sourceId, seq: 0 }] } }], cursor: batch.to, fingerprint: batch.fingerprint } }] });
      return Response.json({ id, cursor: batch.to });
    } finally { catalog.close(); }
  } });
}

function appendToolEvidence(session) {
  const callId = `fixture-call-${randomUUID()}`;
  const turn = session.snapshotEvents().filter(e => e.type === 'turn/start').length + 1;
  session.append('turn/start', { turn });
  session.append('step/start', { turn, step: 1 });
  const args = JSON.stringify({ command: 'record --threads 2 --password "NOT_A_REAL_SECRET"' });
  session.append('assistant/message', { turn, step: 1, stream: [], message: createAssistantMessage({ source: { provider: 'secretary-test', model: 'synthetic-kit' }, content: [{ type: 'tool-call', id: callId, name: 'synthetic_record', arguments: args }] }) }, { surfaceOp: 'append' });
  const call = session.append('tool/call', { turn, step: 1, callId, name: 'synthetic_record', arguments: args });
  session.append('tool/result', { turn, step: 1, message: createToolResultMessage({ callId, isError: false, content: [{ type: 'text', text: 'Synthetic result: throughput=100; not a remote execution' }] }) }, { surfaceOp: 'append', sourceEventSeqs: [call.seq] });
  session.append('step/end', { turn, step: 1 });
  session.append('turn/end', { turn, reason: { kind: 'completed' } });
}
