import { createReadStream } from 'node:fs';
import { stat, realpath, readFile } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fail } from './store.mjs';
import { HistoryIndex, readImportedTitle } from './history-index.mjs';

export const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
// Local catalogue hints only. Never copy matches, arguments, IDs or values into
// the initial prompt; a category neither issues a reference nor confirms success.
// The active scenario profile supplies the wording rules (generic by default).
import { scenarioProfile } from './scenario-extractors.mjs';
export const receiptHint = (text, profile = scenarioProfile()) => profile.receiptHint(text);
const contentText = content => typeof content === 'string' ? content : Array.isArray(content) ? content.filter(p => ['text', 'input_text', 'output_text'].includes(p.type)).map(p => p.text ?? '').join('\n') : '';
// Unlabelled text after a remote login can be a credential. Mask before
// truncating, including commands embedded in a pasted sentence.
const maskLogin = value => {
  if (!/@/.test(value)) return value;
  // A pasted credential can occupy its own line, including after a blank line.
  // Do not treat neighbouring prose as part of a login.
  return value
    .replace(/^.*?\b(?:ssh|sshpass|scp|sftp)\b[^;\r\n]*?[\w.-]+@[\w.-]+[^\r\n]*(?:(?:\r?\n[ \t]*)+[!-~]{6,}[ \t]*(?=\r?$))?/gimu, '[REDACTED]')
    .replace(/^.*?@[^\s@]*@[^\r\n]*$/gmu,'[REDACTED]');
};
export const redact = value => maskLogin(value)
  .replace(/-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?-----END [^-]*PRIVATE KEY-----/g, '[REDACTED PRIVATE KEY]')
  .replace(/\b(Bearer\s+)[A-Za-z0-9._~+\/-]+=*/gi, '$1[REDACTED]')
  .replace(/(\b[a-z][a-z0-9+.-]*:\/\/)[^\s/@]+:[^\s/@]+@/gi, '$1[REDACTED]@')
  .replace(/((?:SSHPASS|api[_-]?key|password|passwd|secret|access[_-]?token|authorization)\s*[=:]\s*)(?:'[^']*'|"[^"]*"|[^\s,;"'\n}]+)/gi, '$1[REDACTED]')
  .replace(/((?:--(?:password|passwd|secret|api-key|access-token|token)|sshpass\s+-p)\s+)(?:'[^']*'|"[^"]*"|[^\s;,"'}]+)/gi, '$1[REDACTED]')
  .replace(/(\bssh\b[^\n]*?\b[\w.-]+@[\w.-]+\s*[：:]\s*)[^\s\n]+/gi, '$1[REDACTED]');
export const visible = value => {
  if (typeof value === 'string') {
    try { const parsed = JSON.parse(value); if (parsed && typeof parsed === 'object') return visible(parsed); } catch {}
    return redact(value);
  }
  if (!value || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.filter(v => !/^(?:redacted[_-])?(?:thinking|reasoning)(?:[-_].*)?$/.test(v?.type)).map(visible);
  return Object.fromEntries(Object.entries(value).filter(([k]) => !/^(thinking|reasoning|reasoning_content|signature|credentials|headers|env)$/i.test(k)).map(([k,v]) => [k, /password|secret|api[_-]?key|token$/i.test(k) ? '[REDACTED]' : visible(v)]));
};
export function normalizeDsh(event) {
  const data = event.data ?? {};
  // Both the native writer and the session-importer put the user message in
  // data itself. Assistant and tool messages are nested in data.message.
  const human = event.type === 'user/message' && data.source?.kind === 'user' && (data.role === undefined || data.role === 'user');
  const content = human ? data.content : data.message?.content;
  const summary = event.type === 'plugin:session-importer/source-checkpoint' && typeof data.summary === 'string' ? data.summary : null;
  return { seq: event.seq, time: event.time ?? null, role: human ? 'user' : event.type === 'assistant/message' ? 'assistant' : 'evidence', type: event.type, text: summary ?? contentText(content), raw: event };
}

// File references aren't attachments. Keep only complete inline Markdown text
// in the opt-in local index; it is never added to dialogue or model input.
export function inlineMarkdown(data) {
  const attached = Array.isArray(data?.attachments) ? data.attachments : [];
  const parts = Array.isArray(data?.content) ? data.content : [];
  const files = [];
  let remaining = 3_000_000;
  for (const file of [...attached, ...parts.filter(p => ['file','attachment','document','generated_file','output_file'].includes(p?.type))]) {
    const name = file?.filename ?? file?.fileName ?? file?.name ?? file?.path;
    const body = file?.text ?? file?.content ?? file?.body;
    if (typeof name !== 'string' || !/\.(md|markdown)$/iu.test(name) || name.length > 2048 ||
      typeof body !== 'string' || body.length > 500_000 || !body.trim() || file.truncated ||
      file.encoding === 'base64' || Buffer.byteLength(body) > remaining) continue;
    files.push({name:redact(name.split(/[\\/]/u).at(-1)),body:redact(body)});
    remaining -= Buffer.byteLength(body);
    if (files.length >= 120) break;
  }
  return files;
}

export class Sources {
  static maskLogin = maskLogin;
  constructor(ctx, demoEvents = [], { indexDirectory = join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'cognitive-secretary', 'history-index') } = {}) {
    this.ctx = ctx; this.demoEvents = demoEvents;
    this.index = new HistoryIndex(ctx, indexDirectory, row => this.project({ kind: 'dsh' }, row, row.seq, true));
    // Opt-in cache: ordinary workspaces continue to store only their bounded projections.
    this.fullIndex = new HistoryIndex(ctx, join(indexDirectory,'full-user-v1'), row => this.project({ kind: 'dsh' }, row, row.seq, true, true));
  }
  coverage(source) {
    const p = source.kind === 'dsh' ? this.index.coverage(source) : {};
    const processedEvents = (source.cursor ?? -1) + 1, totalEvents = p.totalEvents ?? null;
    return { phase: p.phase ?? source.status, indexedBytes: p.indexedBytes ?? null, totalBytes: p.totalBytes ?? null,
      totalEvents, processedEvents, remainingEvents: totalEvents === null ? null : Math.max(0, totalEvents - processedEvents), importCoverage: p.importCoverage ?? null };
  }
  async list() {
    const workspaces = await this.ctx.workspaceRegistry.list();
    const membership = new Map(workspaces.flatMap(w => w.sessionIds.map(id => [id, { id: w.id, title: w.title, path: w.path }])));
    const { items } = await this.ctx.sessionController.list({}, new AbortController().signal);
    const eligible = items.filter(r => r.sessionId.startsWith('imported-') && membership.has(r.sessionId) && r.formatStatus !== 'migration-required');
    const choices = [];
    for (const r of eligible) {
      const id = r.sessionId, workspace = membership.get(id);
      // The importer writes the title near the start. The bounded fallback
      // avoids hydrating a large cold log when DSH lacks a title projection.
      const title = r.projections?.values?.title ?? await this.ctx.sessionPersistence.stat(id).then(readImportedTitle).catch(() => undefined);
      choices.push({ id, title: title?.trim().slice(0, 300) || `未命名会话 · ${id.slice(-8)}`, cwd: workspace.path, updatedAt: r.updatedAt, kind: 'dsh', locator: id, workspace });
    }
    return choices;
  }
  async check(source) {
    if (source.kind === 'codebuddy') {
      if (!source.locator.endsWith('.jsonl')) fail('invalid', 'CodeBuddy source must be JSONL');
      const absolute = await realpath(source.locator);
      if (!(await stat(absolute)).isFile()) fail('invalid', 'source must be a file');
      return { ...source, locator: absolute };
    }
    if (source.kind === 'dsh') {
      if (source.locator.startsWith('cognitive-secretary-')) fail('invalid', 'cannot observe secretary sessions');
      const workspaces = await this.ctx.workspaceRegistry.list();
      if (!source.locator.startsWith('imported-') || !workspaces.some(w => w.sessionIds.includes(source.locator))) fail('invalid', '请选择已导入到 DSH 工作区的会话');
      const snapshot = await this.ctx.sessionPersistence.stat(source.locator);
      if (!snapshot) fail('missing', '找不到已导入的 DSH 会话');
      if (snapshot.formatStatus === 'migration-required') fail('unsupported', '需先迁移会话格式');
    }
    return source;
  }
  async raw(source) {
    if (source.kind === 'demo') return this.demoEvents;
    if (source.kind === 'archive') {
      const snapshot = JSON.parse(await readFile(source.locator, 'utf8'));
      if (digest(snapshot) !== source.archiveHash) fail('source-changed', 'historical snapshot changed; original references need review');
      if (snapshot.format === 'reviewed-transcript-excerpts-v1') return snapshot.records.map((record, seq) => ({ seq, time: record.time, type: 'evidence/excerpt', data: { message: { content: [{ type: 'text', text: `原转录 L${record.line} · ${record.kind}\n${record.text}\n\n记录 ID: ${record.recordId}\n原始行 SHA256: ${record.lineHash}\n范围：精选、脱敏的历史记录；不是实时核验。` }] } } }));
      return Object.entries(snapshot.objects).map(([id, object], seq) => ({ seq, type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: JSON.stringify({ snapshotObject: id, historical: true, provenance: snapshot.source_scope, object }) }] } }));
    }
    if (source.kind === 'dsh') fail('unsupported', 'use the indexed DSH batch or evidence reader');
    const info = await stat(source.locator);
    if (info.size > 256 * 1024 * 1024) fail('too-large', 'JSONL exceeds 256 MiB; split or provide an indexed adapter');
    const input = createReadStream(source.locator, { encoding: 'utf8' });
    const lines = createInterface({ input, crlfDelay: Infinity });
    const rows = [];
    try {
      for await (const line of lines) {
        if (!line.trim()) continue;
        try { rows.push(JSON.parse(line)); } catch { fail('source-changed', `invalid JSONL at record ${rows.length}; wait for the writer to finish`); }
      }
    } finally { lines.close(); input.destroy(); }
    return rows;
  }
  normalize(source, row, seq) {
    if (source.kind !== 'codebuddy') return normalizeDsh(row);
    const message = row.message ?? {};
    const role = row.role ?? message.role ?? row.type;
    let text = contentText(message.content ?? row.content);
    if (row.type === 'function_call_result') text = contentText(row.output?.text ?? row.output);
    if (row.type === 'function_call') {
      try { text = JSON.stringify(visible(JSON.parse(row.arguments))); } catch { text = '[Unparseable tool arguments]'; }
    }
    return { seq, time: typeof row.timestamp === 'number' ? new Date(row.timestamp).toISOString() : row.timestamp ?? null, role: ['user', 'assistant'].includes(role) ? role : 'evidence', type: row.type ?? role ?? 'unknown', text, raw: row };
  }
  project(source, row, seq, includeEvidence = false, fullUsers = false) {
    const event = this.normalize(source, row, seq);
    const blocks = row.content ?? row.message?.content ?? row.data?.message?.content;
    const call = ['tool/call', 'function_call'].includes(event.type) || (Array.isArray(blocks) && blocks.some(p => ['tool_use', 'tool-call'].includes(p.type)));
    const result = ['tool/result', 'function_call_result'].includes(event.type) || (Array.isArray(blocks) && blocks.some(p => ['tool_result', 'tool-result'].includes(p.type)));
    const summary = source.kind === 'dsh' && event.type === 'plugin:session-importer/source-checkpoint' && !!event.text.trim();
    const user = event.role === 'user', limit = user ? 5000 : 2200;
    const safeText = event.text && (user || event.role === 'assistant') ? redact(event.text) : '';
    const text = safeText.slice(0, limit);
    const label = v => typeof v === 'string' ? redact(v).slice(0, 256) : null;
    const resultError = row.data?.message?.isError ?? row.isError ?? row.output?.isError;
    // Match only native records with full, agreeing IDs. Display IDs can be clipped or redacted.
    const ids = (event.type === 'tool/call' ? [row.data?.callId]
      : event.type === 'tool/result' ? [row.data?.message?.toolCallId, row.data?.message?.source?.callId] : [])
      .filter(value => value !== undefined);
    const nativeId = source.kind === 'dsh' && typeof ids[0] === 'string' && ids[0].length > 0 &&
      ids.every(value => value === ids[0]) ? ids[0] : null;
    const tool = summary ? { seq, type: 'source-summary', time: event.time }
      : call || result ? { seq, type: call ? 'tool-call' : 'tool-result', time: event.time,
      tool: label(row.name ?? row.data?.name ?? row.data?.toolName ?? blocks?.find?.(p => p.name)?.name),
      callId: label(row.callId ?? row.call_id ?? row.data?.callId ?? row.data?.message?.toolCallId ??
        row.data?.message?.callId ?? row.data?.message?.source?.callId ??
        blocks?.find?.(p => ['tool-call', 'tool_use', 'tool-result', 'tool_result'].includes(p.type))?.id),
      ...(result && typeof resultError === 'boolean' ? { isError: resultError } : {}) } : null;
    const item = { user, tool, message: text ? { seq, role: event.role, time: event.time, text, truncated: event.text.length > limit } : null };
    if (includeEvidence) {
      if (fullUsers && user && safeText.length > limit) item.fullUserText = safeText;
      if (nativeId) item.toolKey = digest(nativeId);
      item.evidence = this.excerpt(event, seq, blocks);
      if (fullUsers && (user || event.role === 'assistant')) {
        const files = inlineMarkdown(user ? row.data : row.data?.message);
        if (files.length) item.markdownAttachments = files;
      }
      if (result) item.tool.hint = receiptHint(item.evidence.text);
    }
    return item;
  }
  excerpt(event, seq, blocks) {
    const toolBlocks = Array.isArray(blocks) && blocks.some(p => ['tool_use', 'tool-call', 'tool_result', 'tool-result'].includes(p.type));
    const value = redact(/^(reasoning|thinking)$/.test(event.type) ? '[Internal reasoning omitted]' : toolBlocks ? JSON.stringify(visible(event.raw), null, 2) : event.text || JSON.stringify(visible(event.raw), null, 2));
    return { seq, time: event.time, role: event.role, text: value.slice(0, 16000), truncated: value.length > 16000 };
  }
  async tail(source, { signal } = {}) {
    const locate = view => ({ cursor: view.count - 1, fingerprint: view.count ? view.fingerprint(view.count - 1) : null });
    if (source.kind === 'dsh') return this.index.withSource(source, locate, { signal });
    const raw = await this.raw(source);
    signal?.throwIfAborted();
    const view = { count: raw.length, fingerprint: seq => digest(raw.slice(0, seq + 1)) };
    this.checkPrefix(view, source);
    return locate(view);
  }
  checkPrefix(view, checkpoint) {
    if (checkpoint.cursor >= view.count || (checkpoint.cursor >= 0 && view.fingerprint(checkpoint.cursor) !== checkpoint.fingerprint))
      fail('source-changed', 'observed source prefix changed; checkpoint retained');
  }
  async batch(source, size = 24, { maxEvents = 300, maxChars = 28000, checkpoint = source, target, signal } = {}) {
    const select = view => this.select(source, size, view, maxEvents, maxChars, target);
    if (source.kind === 'dsh') return this.index.withSource(source, select, { checkpoint, target, signal });
    const raw = await this.raw(source);
    signal?.throwIfAborted();
    const view = { count: raw.length, get: seq => this.project(source, raw[seq], seq), fingerprint: seq => digest(raw.slice(0, seq + 1)) };
    this.checkPrefix(view, checkpoint);
    if (target) this.checkPrefix(view, target);
    return select(view);
  }
  // The engine owns the cursor. No raw event fallback, including for image-only human messages.
  async fullUserPage(source, position, limit, {target,signal}) {
    if(source.kind!=='dsh' || !Number.isInteger(limit) || limit<1 || limit>32) fail('invalid','invalid user page');
    return this.fullIndex.withSource(source,view=>{
      let {seq,part}=position, chars=0;
      const items=[],directory=[], stop=Math.min(target.cursor+1,seq+300);
      while(seq<stop && items.length<limit) {
        const row=view.get(seq);
        if(!row.user) {
          if(row.message?.role==='assistant') directory.push({seq,type:'assistant'});
          if(row.tool) directory.push({seq,type:row.tool.type,...(row.tool.hint?{hint:row.tool.hint}:{})});
          seq++;continue;
        }
        const count=row.userParts?.length ?? 1;
        if(part<0 || part>=count) fail('invalid','invalid user text continuation');
        const text=row.userParts?view.userPart(seq,part,row.userParts[part]):row.message?.text ?? '';
        if(items.length && chars+text.length>24000) break;
        const complete=part+1===count;
        items.push({seq,part,text,complete}); chars+=text.length;
        if(complete) {seq++;part=0;} else {part++;break;}
      }
      return {items,directory,next:{seq,part},done:seq>target.cursor};
    },{target,signal});
  }
  async findUserParts(source,seqs,{query,offset=0,part=0,limit=8},{target,signal}){
    const integer=(v,min,max)=>Number.isSafeInteger(v)&&v>=min&&v<=max;
    const needle=typeof query==='string'?query.trim().toLowerCase():'';
    if(source.kind!=='dsh'||!target||!Array.isArray(seqs)||needle.length<2||needle.length>80||
      !integer(offset,0,seqs.length)||!integer(part,0,Number.MAX_SAFE_INTEGER)||!integer(limit,1,32))
      fail('invalid','无效的已读用户原话检索');
    return this.fullIndex.withSource(source,view=>{
      const items=[];
      // Cap scan work even when there are no matches or one message spans thousands of parts.
      for(let scanned=0;offset<seqs.length&&scanned<128&&items.length<limit;){
        const seq=seqs[offset];if(!integer(seq,0,target.cursor))fail('invalid','超出固定来源范围');
        const row=view.get(seq);if(!row.user)fail('invalid','只能检索用户原话');
        const count=row.userParts?.length??1;if(part>=count)fail('invalid','无效原话分片');
        while(part<count&&scanned<128&&items.length<limit){
          const text=row.userParts?view.userPart(seq,part,row.userParts[part]):row.message?.text??'';
          if(text.toLowerCase().includes(needle))items.push({seq,part});
          part++;scanned++;
        }
        if(part===count){offset++;part=0;}
      }
      return {items,next:offset<seqs.length?{offset,part}:null};
    },{target,signal});
  }
  select(source, size, view, maxEvents = 300, maxChars = 28000, target) {
    const start = (source.cursor ?? -1) + 1;
    const count = target ? Math.min(view.count, target.cursor + 1) : view.count;
    if (start >= count) return null;
    let end = start, users = 0, chars = 0;
    const events = [], evidenceIndex = [];
    // Keep continuity bounded even for a long stretch of tool-only records.
    const priorUsers = [];
    for (let i = start - 1; i >= Math.max(0, start - 48) && priorUsers.length < 4; i--) {
      const { message } = view.get(i);
      if (message?.role === 'user') priorUsers.unshift({ seq: i, text: message.text.slice(0, 320),
        truncated: message.truncated || message.text.length > 320 });
    }
    // Advance over low-value raw events while bounding the content sent to the model.
    while (end < count && end - start < Math.min(300, maxEvents)) {
      const { user, message, tool, toolKey } = view.get(end);
      // Keep the final user's response with its request when the physical cap allows.
      if (user && (users >= size || (users > 0 && chars + (message?.text.length ?? 0) > maxChars))) break;
      if (tool) {
        const link = tool.type === 'tool-result' && view.priorCall
          ? toolKey ? view.priorCall(toolKey, end) : { match: 'unverifiable-id' }
          : {};
        evidenceIndex.push({ ...tool, ...link });
      }
      if (user) users++;
      if (message) {
        events.push(message);
        if (user) chars += message.text.length;
      }
      end++;
    }
    return { sourceId: source.id, from: start, to: end - 1, total: count, userMessages: users, priorUsers, ...(view.importCoverage ? { importCoverage: view.importCoverage } : {}), events, evidenceIndex, evidenceIndexTruncated: false, fingerprint: view.fingerprint(end - 1), more: end < count };
  }
  async validate(source, cursor, fingerprint, options) {
    if (source.kind === 'dsh') return this.index.withSource(source, () => true, { ...options, checkpoint: { cursor, fingerprint } });
    const rows = await this.raw(source);
    const view = { count: rows.length, fingerprint: seq => digest(rows.slice(0, seq + 1)) };
    this.checkPrefix(view, { cursor, fingerprint });
    if (options?.target) this.checkPrefix(view, options.target);
  }
  async evidence(source, seq, options) {
    if (!Number.isInteger(seq) || seq < 0) fail('invalid', 'invalid evidence sequence');
    if (source.kind === 'dsh') return this.index.withSource(source, view => {
      if (seq >= view.count) fail('missing', 'evidence not found');
      return { sourceId: source.id, ...view.get(seq).evidence };
    }, options);
    const raw = await this.raw(source);
    if (!raw[seq]) fail('missing', 'evidence not found');
    const event = this.normalize(source, raw[seq], seq);
    const row = raw[seq], blocks = row.content ?? row.message?.content ?? row.data?.message?.content;
    return { sourceId: source.id, ...this.excerpt(event, seq, blocks) };
  }
  async replyExcerpt(source,seq,options) {
    return this.index.withSource(source,view=>{
      const m=view.get(seq).message;
      if(m?.role!=='assistant') fail('invalid','not an assistant reply');
      return m;
    },options);
  }
}
