import { posix } from 'node:path';
import { digest, inlineMarkdown, redact } from './sources.mjs';

const maxLength = 500_000, maxBytes = 3_000_000, maxFiles = 120;
const extension = /\.(?:md|markdown)$/iu;
const str = value => typeof value === 'string' ? value : '';
function json(value) {
  if (typeof value !== 'string') return value;
  try { return JSON.parse(value); } catch { return null; }
}

// Markdown is always treated as text. No path in a recorded tool call,
// attachment, link, or command is opened, resolved against the host or run.
function clean(text) {
  return redact(text)
    .replace(/\b(?:sk-[\w-]{10,}|gh[pousr]_[\w-]{12,}|github_pat_[\w-]{12,})/gu,'[已隐藏]')
    .replace(/([?&](?:token|key|sig|auth|signature)=)[^\s&#]+/giu,'$1[已隐藏]')
    .replace(/((?:["']?(?:password|passwd|secret|api[_-]?key|(?:access[_-]?)?token|authorization)["']?)\s*[:=]\s*)(?:"[^"\n]*"|'[^'\n]*'|[^\s,;]+)/giu,'$1[已隐藏]')
    .replace(/(?:\/(?:Users|home)\/|[a-z]:[\\/]Users[\\/])[^\s，。、；）】`]+/giu,'〔本地文件〕');
}

function paper(path, body, kind) {
  path = str(path).trim();
  if (!extension.test(path) || path.length > 2048 || /[\x00-\x1f<>|?*]|:\/\//u.test(path)) return;
  if (!str(body).trim() || body.length > maxLength || body.includes('\0')) return;
  const key = posix.normalize(path.replaceAll('\\','/').normalize('NFC'));
  const name = posix.basename(key);
  if (name.length > 240 || /^\./u.test(name) || clean(name)!==name) return;
  return {id:digest(key),name,body:clean(body),kind};
}

const excluded = /(?:示例|样例|举例|例如|片段|摘录|节选|截取|部分内容|追加|补丁|补充|示意|伪代码|读取|搜索|检索|查看|原文件|原有内容|当前内容|已有内容|\b(?:example|snippet|excerpt|append|patch|partial|read|search|existing|sample)\b)/iu;
const mdName = /[`"“‘']([^`"”’'\n]+?\.(?:md|markdown))[`"”’']/giu;
function fencedDocument(before, info, body, marked) {
  // Require a local, unambiguous filename next to a closed fence. This keeps
  // shell transcripts, filenames elsewhere in a reply and code examples out.
  const context = (info || before).trim();
  if (context.length > 300 || excluded.test(context) || (info && excluded.test(before.slice(-160)))) return;
  const quoted = [...context.matchAll(mdName)].map(m=>m[1]);
  const names = [...new Set(quoted.length ? quoted : context.match(/[\p{L}\p{N}._/-]+\.(?:md|markdown)\b/giu) ?? [])];
  const h1 = /^#[ \t]+([^\r\n]{1,120})(?=\n|$)/u.exec(body.trim())?.[1]?.trim();
  const declared = /完整(?:内容|正文|文稿|文件)?|全文|保存为|写入|生成|新建|创建|(?:file(?:name)?|save as|create)\s*[:= ]/iu.test(context);
  if (names.length === 1) {
    const standalone = context.replace(/^[#\s*]+|[\s*：:]+$/gu,'').replace(/[`"“”]/gu,'') === names[0];
    if (standalone || (declared && (marked || h1)) || (h1 && /^#/u.test(context))) return paper(names[0],body,'assistant');
  } else if (declared && h1 && !/[\\/:*?"<>|]/u.test(h1)) {
    return paper(h1+'（会话摘录）.md',body,'excerpt');
  }
}

function* assistant(text) {
  if (!/```|~~~/u.test(text)) return;
  let fence, before = '';
  const lines = text.split(/\r?\n/u);
  for (let i=0; i<lines.length; i++) {
    const line = lines[i];
    if (!fence) {
      const open = /^ {0,3}(`{3,}|~{3,})(.*)$/u.exec(line);
      if (open) fence={marker:open[1],info:open[2].trim(),start:i+1};
      else if (line.trim()) before=line.trim();
      continue;
    }
    const end = /^ {0,3}(`{3,}|~{3,})[ \t]*$/u.exec(line);
    if (!end || !end[1].startsWith(fence.marker)) continue;
    const info = /^(?:md|markdown)(?:\s+(.+))?$/iu.exec(fence.info);
    if (info || !fence.info || extension.test(fence.info)) {
      yield fencedDocument(before,info ? info[1] : fence.info,lines.slice(fence.start,i).join('\n'),!!info);
    }
    fence=null;
    before='';
  }
}

function* writes(raw) {
  const call=json(raw)?.data;
  const name=str(call?.name).replace(/[_-]/gu,'').toLowerCase();
  const args=(name==='applypatch' && str(call?.arguments).startsWith('*** Begin Patch')) ? call.arguments : json(call?.arguments);
  if (!args) return;
  if (/^(?:write|writefile|writetofile|writetextfile|createfile|savefile|create)$/u.test(name)) {
    if (args.append || args.mode==='append' || args.mode==='a') return;
    yield paper(args.file_path ?? args.filePath ?? args.path ?? args.filename,
      args.content ?? args.text ?? args.contents ?? args.file_text,'write');
  } else if (name==='applypatch') {
    const patch=str(args.patchText ?? args.patch ?? args.input ?? args);
    if (!/^\*\*\* Begin Patch\r?\n/u.test(patch) || !/\n\*\*\* End Patch\s*$/u.test(patch)) return;
    const lines=patch.split(/\r?\n/u);
    for (let i=1;i<lines.length;i++) {
      const add=/^\*\*\* Add File: (.+)$/u.exec(lines[i]);
      if (!add) continue;
      const start=i+1;
      while (lines[i+1]?.startsWith('+')) i++;
      if (lines[i+1]?.startsWith('*** ')) yield paper(add[1],lines.slice(start,i+1).map(s=>s.slice(1)).join('\n'),'write');
    }
  } else if (/^(?:bash|shell|execcommand)$/u.test(name)) {
    // A single quoted here-document has a literal payload. No substitutions,
    // appends, pipelines, or other shell operations are interpreted.
    const cmd=str(args.command ?? args.cmd).replaceAll('\r\n','\n');
    const match=/^cat[ \t]+>[ \t]*(?:"([^"\n$`]+)"|'([^'\n]+)'|([\w./-]+))[ \t]+<<[ \t]*'(\w+)'[ \t]*\n/u.exec(cmd);
    if (!match) return;
    const lines=cmd.slice(match[0].length).trimEnd().split('\n');
    if (lines.pop()===match[4] && !lines.includes(match[4])) yield paper(match[1]||match[2]||match[3],lines.join('\n'),'write');
  }
}

function* candidates(row,view,seq) {
  const {message,tool,evidence}=row;
  if (message?.role==='assistant') {
    if (tool || !evidence) {
      if (!message.truncated) yield* assistant(str(message.text));
    } else if (!evidence.truncated) yield* assistant(str(evidence.text));
  }
  // Older indexes still carry complete structured evidence on attachment-only
  // messages. Never parse user-provided JSON text as a native file record.
  let attachments = row.markdownAttachments;
  if (!attachments && !message && !tool && !evidence?.truncated &&
    (row.user || evidence?.role==='assistant') && /\.(?:md|markdown)\b/iu.test(evidence?.text)) {
    const event=json(evidence.text);
    if (event?.type===(row.user?'user/message':'assistant/message')) {
      attachments=inlineMarkdown(row.user?event.data:event.data?.message);
    }
  }
  for (const file of attachments ?? []) yield paper(file.name,file.body,'attachment');
  if (tool?.type!=='tool-result' || !row.toolKey || tool.isError!==false || !view.priorCall) return;
  const receipt = str(evidence?.text);
  if (/\b(?:failed|failure|not saved|permission denied|exit[ _]code["']?\s*[:=]\s*[1-9])|失败|未写入/iu.test(receipt)) return;
  const pair=view.priorCall(row.toolKey,seq);
  if (pair.match!=='matched' || pair.callSeq>=seq || !Number.isSafeInteger(pair.callSeq) || pair.callSeq<0) return;
  const call=view.get(pair.callSeq);
  if (call.toolKey===row.toolKey && call.tool?.type==='tool-call' && !call.evidence?.truncated) {
    yield* writes(call.evidence?.text);
  }
}

// A successful write belongs to the recorded result, not an unconfirmed call.
// The caller verifies the edition fingerprint through HistoryIndex.withSource.
// Walk backwards to avoid retaining old revisions in memory.
export function notebookDocuments(view,{cursor=view.count-1}={}) {
  if (!Number.isSafeInteger(cursor) || cursor<0 || cursor>=view.count) return [];
  const files=[], seen=new Set();
  let bytes=0;
  for (let seq=cursor;seq>=0;seq--) {
    const row=view.get(seq);
    const local=[...candidates(row,view,seq)].filter(Boolean).reverse();
    for (const file of local) {
      if (seen.has(file.id)) continue;
      seen.add(file.id);
      const size=Buffer.byteLength(file.body);
      if (size+bytes>maxBytes) continue;
      bytes+=size;
      files.push({...file,n:seq+1});
      if (files.length===maxFiles) return files;
    }
  }
  return files;
}
