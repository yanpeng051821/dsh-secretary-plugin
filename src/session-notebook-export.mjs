import { hash } from 'node:crypto';
import JSZip from 'jszip';
import MarkdownIt from 'markdown-it';

// Both encoders consume the same public outline. Never copy model inputs,
// original references, source locations or the private revision ledger.
function check(ok, message) {
  if (!ok) throw Object.assign(new Error(message), { code: 'invalid' });
}

function visible(text) {
  check(typeof text === 'string','笔记内容须为文本');
  return text
    .replace(/!?\[([^\]\n]{1,250})\]\([^)\n]{1,2000}\)/gu,'$1')
    .replace(/〔本地文件〕/gu,'相关文稿')
    .replace(/〔(?:地址|外部链接)〕/gu,'已隐去的地址')
    .replace(/\[(?:REDACTED(?: PRIVATE KEY)?|已隐藏)\]/giu,'已隐藏的信息')
    .trim();
}
function heading(text) {
  const s = visible(text).replace(/\s+/gu,' ');
  check(s, '笔记标题为空');
  return s;
}
function date(day) {
  const s = /^(\d{4})-(\d\d)-(\d\d)$/u.exec(day);
  return s ? s[2] + '/' + s[3] : '';
}
export function notebookOutline(doc) {
  check(doc?.items && doc.main?.length,'没有可导出的笔记');
  const root = { title:heading(doc.title), body:visible(doc.lead ?? ''), children:[] };
  const seen = new Set();
  for (const work of doc.main) {
    const branch = { title:heading(work.title), children:[] };
    check(work.parts?.length, '笔记缺少章节');
    root.children.push(branch);
    for (const part of work.parts) {
      check(part.ids?.length, '笔记章节为空');
      // Keep an explicitly renamed chapter even when an automatic single-chapter label would be redundant.
      let parent = branch;
      if ((work.parts.length > 1 || part.edited) && part.title?.trim()) {
        parent = { title:heading(part.title), children:[] };
        branch.children.push(parent);
      }
      for (const id of part.ids) {
        const x = doc.items[id];
        check(Number.isSafeInteger(id) && x?.id === id && !seen.has(id),'笔记小节重复或缺失');
        seen.add(id);
        const title = [date(x.day),heading(x.title)].filter(Boolean).join(' · ');
        const body = visible(x.body);
        check(body, '笔记小节正文为空');
        const facts = (x.facts ?? []).map(f=>[date(f.day),heading(f.body)].filter(Boolean).join('　'));
        parent.children.push({ title, body, facts, children:[] });
      }
    }
  }
  check(seen.size === Object.keys(doc.items).length, '有小节尚未归入笔记');
  return root;
}

// Export the reading view only. Never fall back to the full notebook when
// the requested synthesis is missing, or serialize its evidence and receipt.
function synthesisOutline(doc) {
  function list(items) {
    check(Array.isArray(items) && items.length, '没有可导出的跨章节归纳');
    return items;
  }
  const groups = list(doc?.synthesis?.groups);
  return {
    title:heading(doc.title),
    children:groups.map(group=>({
      title:heading(group?.title),
      children:list(group.topics).map(topic=>({
        title:heading(topic?.title),
        children:list(topic.questions).map(question=>{
          const body = visible(question?.answer);
          check(body, '归纳答案为空');
          return { title:heading(question.title), body, children:[] };
        }),
      })),
    })),
  };
}

// Exports and new canvases start from the same reading view. Older editions
// have neither a topic tree nor a short review and retain their saved outline.
export function finalOutline(doc) {
  if (doc?.synthesis != null) return synthesisOutline(doc);
  const root = notebookOutline(doc);
  if (doc.finalReview == null) return root;

  const answer = visible(doc.finalReview.answer);
  check(answer, '整理结论为空');
  const normalize = text => text.replace(/\s+/gu,'');
  const key = normalize(answer);
  const authored = doc.editedFields?.includes('lead');
  const sameLead = normalize(root.body) === key;
  const repeated = Object.values(doc.items).some(item=>normalize(visible(item.body)) === key);
  if (repeated) {
    if (!authored) root.body = '';
  } else if (!authored || !root.body) {
    root.body = answer;
  } else if (!sameLead) {
    root.body += '\n\n'+answer;
  }
  return root;
}

const html = s => s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
const markdownText = s => html(s).replace(/[\\[\]]/gu,'\\$&').replace(/^( *)#/gmu,'$1\\#');
const parser = new MarkdownIt({html:false,linkify:false});
// Only inspect syntax here. Never render untrusted HTML.
const inspect = new MarkdownIt({html:true,linkify:false});
const active = token => ['html_inline','html_block','link_open','image'].includes(token.type) || token.children?.some(active);
function markdownBody(text) {
  // Preserve formatting without allowing a body to redefine the notebook outline.
  // Parse the original blocks so code, headings and horizontal rules stay distinct.
  const source = text.replace(/\r\n?/gu,'\n');
  if (!/[`#~>\[\]]|^ {0,3}(?:=+|-+)[ \t]*$/mu.test(source)) return markdownText(source);
  const rows = source.split('\n');
  function formattedLine(line) {
    // Quote and task markers are syntax. Other brackets and HTML remain inert.
    const prefix = line.match(/^(?: {0,3}>[ \t]?)*(?: *(?:[-+*]|\d+[.)]) +\[[ xX]\] +)?/u)[0];
    return prefix + line.slice(prefix.length).split(/((?<![\\`])`[^`]+`(?!`))/u)
      .map((piece,i)=>i%2 ? piece : markdownText(piece
        .replace(/^ {0,3}\[[^\]\n]+\]:\s*\S+.*$/u,'')
        .replace(/!?\[\]\([^)]*\)/gu,''))).join('');
  }
  const output = rows.map(formattedLine);
  const tokens = parser.parse(source, {});
  for (const [i,token] of tokens.entries()) {
    if (token.type === 'heading_open') {
      const [start,end] = token.map;
      // Match reader-markdown.js. The first four levels belong to the book.
      const marks = token.tag==='h1'||token.tag==='h2' ? '#####' : '######';
      if (token.markup.startsWith('#')) {
        output[start] = output[start].replace(/\\?#+/u,marks);
      } else {
        // Setext underlines can turn several lines into a single heading.
        const prefix = rows[start].match(/^(?:[ >\t]|(?:[*+-]|\d+[.)]) )*/u)[0];
        output[start] = prefix+marks+' '+formattedLine(tokens[i+1].content.replace(/\n/gu,' '));
        output.fill(null,start+1,end);
      }
    } else if (token.type === 'fence') {
      // Always close a fence, including one left open at the end of an answer.
      const [start,end] = token.map;
      const marker = token.markup;
      const prefix = rows[start].slice(0,rows[start].indexOf(marker));
      const indent = prefix.replace(/[^ >\t]/gu,' ');
      const language = token.info.trim().match(/^[\w+.#-]+/u)?.[0] ?? '';
      const code = token.content ? token.content.replace(/\n?$/u,'\n') : '';
      output[start] = prefix+marker+language+'\n'+code.replace(/^/gmu,indent)+marker;
      output.fill(null,start+1,end);
    }
  }
  const result = output.filter(line=>line!==null).join('\n');
  // Mismatched backticks on adjacent lines can move literal code into prose.
  if (/[<\[]/u.test(result) && inspect.parse(result,{}).some(active)) {
    return result.replaceAll('<','&lt;').replaceAll('[','&#91;');
  }
  return result;
}
function markdown(root) {
  const lines = [];
  function append(node, depth) {
    lines.push('#'.repeat(depth)+' '+markdownText(node.title));
    if (node.body) lines.push(markdownBody(node.body));
    if (node.facts?.length) {
      lines.push('<details><summary>核对要点 · 当时记录</summary>',
        node.facts.map(s=>'- '+markdownText(s)).join('\n'),'</details>');
    }
    for (const child of node.children) append(child,depth+1);
  }
  append(root,1);
  return Buffer.from(lines.join('\n\n')+'\n');
}

function xmind(root) {
  // Use stable IDs, fixed ZIP dates and the three modern entries verified in
  // note18. A document export requires no desktop application or network.
  const id = text => hash('sha256',text).slice(0,24);
  let index=0;
  function topic(node) {
    const out = { id:id('topic/'+(++index)), structureClass:'org.xmind.ui.logic.right',
      title:node.title, children:{attached:node.children.map(topic)} };
    if (node.body) {
      let content = node.body;
      if (node.facts?.length) content += '\n\n核对要点（当时记录）\n'+node.facts.map(s=>'• '+s).join('\n');
      out.notes = {plain:{content}, realHTML:{content:html(content)}};
    }
    return out;
  }
  const rootTopic = {class:'topic', ...topic(root)};
  const activeSheetId = id(JSON.stringify(rootTopic));
  const archive = new JSZip();
  const put = (file, value) => archive.file(file,JSON.stringify(value),{date:new Date('2000-01-01T00:00:00Z')});
  put('content.json',[{id:activeSheetId,class:'sheet',title:root.title,extensions:[],topicPositioning:'fixed',
    topicOverlapping:'overlap',coreVersion:'2.100.0',rootTopic}]);
  put('metadata.json',{activeSheetId,modifier:'',dataStructureVersion:'2',layoutEngineVersion:'3',
    creator:{name:'DSH 秘书'}});
  put('manifest.json',{'file-entries':{'content.json':{},'metadata.json':{}}});
  return archive.generateAsync({type:'nodebuffer',compression:'DEFLATE'});
}

export async function exportNotebook(doc,format,scope='original') {
  check(format === 'md' || format === 'xmind','不支持的笔记导出格式');
  check(['original','synthesis','final'].includes(scope),'不支持的笔记导出范围');
  const tree = scope === 'synthesis' ? synthesisOutline(doc) : scope === 'final' ? finalOutline(doc) : notebookOutline(doc);
  return format === 'md' ? markdown(tree) : xmind(tree);
}
