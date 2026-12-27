// Browser entry for the Markdown studio. No plug-ins, remote scripts, embedded HTML, or media.
import { Markmap } from 'markmap-view';
import { label as ui, locale, t } from './studio-locale.mjs';
import { Transformer } from 'markmap-lib/no-plugins';

const transformer = new Transformer();
transformer.md.set({ html:false, linkify:false });
transformer.md.disable(['link', 'autolink', 'image', 'html_block', 'html_inline', 'lheading']);
transformer.md.renderer.rules.heading_open = (tokens, i, opts, env, self) => {
  tokens[i].attrSet('data-line', String(tokens[i].map[0]));
  return self.renderToken(tokens, i, opts);
};

const escape = text => String(text).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const colors = [
  ['#17674f','#3e679f','#9d5932','#7e5493','#247786','#9c485f'],
  ['#3263ab','#258399','#6177b0','#42508c','#4f7d71'],
  ['#ae5439','#956828','#805058','#8e663c','#bf733e'],
  ['#52645e'],
  ['#4176e6','#7789a8','#4e77bb','#78849c'],
];
const nativePalette = colors.length - 1;
const surfaces = [
  ['var(--dsw-alias-bg-base,#fff)','var(--dsw-alias-label-primary,#0f1115)',
    'var(--dsw-alias-state-business-primary,#4176e6)','var(--dsw-alias-bg-skeleton,#0000000a)',
    'var(--dsw-alias-border-l2,#0000001a)','var(--dsw-alias-label-secondary,#61666b)'],
  ['#fbf8ef','#3a3228','#815a30','#f5ead4','#e6decd','#786c5d'],
  ['#192522','#eef4f2','#90d9b9','#263f36','#384b46','#b3c6be'],
];
const paths = {
  edit:'M13 6 18 11M4 20l5-1L21 7l-5-5L4 14Z',
  layers:'M2 7l10-5 10 5-10 5ZM2 12l10 5 10-5M2 17l10 5 10-5',
  find:'M18 18l4 4M19 11a8 8 0 1 1-16 0 8 8 0 1 1 16 0',
  theme:'M12 3a9 9 0 1 0 0 18c2 0 2-2 1-3-2-3 1-5 3-5h2c6 0 3-10-6-10ZM6 12h.7M9 8h.7M14 7h.7M17 10h.7',
  download:'M12 3v12m-5-5 5 5 5-5M3 15v5h18v-5',
  undo:'M9 4 3 10l6 6M3 10h11q7 0 7 8',
  redo:'m15 4 6 6-6 6M21 10H10q-7 0-7 8',
  more:'M4 12h1m6 0h1m6 0h1',
  close:'M5 5l14 14M19 5 5 19',
  back:'m15 5-7 7 7 7',
  next:'m9 5 7 7-7 7',
  plus:'M12 4v16M4 12h16',
  minus:'M4 12h16',
  fit:'M3 9V3h6m6 0h6v6M3 15v6h6m6 0h6v-6',
  arrow:'m6 9 6 6 6-6',
  home:'M3 11l9-8 9 8M6 10v10h12V10',
  focus:'M12 2v5m0 10v5M2 12h5m10 0h5m-3 0a7 7 0 1 1-14 0 7 7 0 1 1 14 0',
};
const icon = name => `<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${name==='more'?3:1.8}" stroke-linecap="round" stroke-linejoin="round"><path d="${paths[name]}"/></svg>`;
function btn(action, title, symbol, caption = '') {
  return `<button type="button" data-act="${action}" aria-label="${title}" title="${title}">${symbol ? icon(symbol) : ''}${caption ? '<span>'+caption+'</span>' : ''}</button>`;
}

// Register only freshly constructed, static controls. Do this before loading
// any user Markdown, heading values, breadcrumbs, or map labels.
function bindControls(root){
  for(const el of root.querySelectorAll('[aria-label],button,span,small,strong,p')){
    const fields={};
    for(const attr of ['aria-label','title','placeholder']){
      const key=el.getAttribute(attr);
      if(key)fields[attr]=key;
    }
    if(!el.childElementCount && el.textContent.trim() && el.textContent!=='100%')fields.text=el.textContent;
    if(Object.keys(fields).length)ui(el,fields);
  }
}

function validationError(reason,line){
  const display=()=>!line?t(reason):locale==='en'?'Line '+line+' · '+t(reason):'第 '+line+' 行'+reason;
  return Object.assign(new Error(display()),{display});
}

// Keep the note adjacent to its heading in the editable document. A quoted line in
// a source note (including a heading or fenced code) can never create another node.
export function withNotes(markdown, tree) {
  const notes = [];
  function collect(node) {
    if (!node) return;
    notes.push(typeof node.data?.note === 'string' ? node.data.note.trim() : '');
    node.children?.forEach(collect);
  }
  collect(tree);
  let n = 0;
  const lines = String(markdown ?? '').replace(/\r\n?/g,'\n').split('\n');
  if (lines.filter(l => /^#{1,6}\s+\S/.test(l)).length !== notes.length) return lines.join('\n');
  return lines.map(line => {
    if (!/^#{1,6}\s+\S/.test(line)) return line;
    const note = notes[n++];
    return note ? line + '\n\n' + note.split(/\r?\n/).map(s => '> ' + s).join('\n') + '\n' : line;
  }).join('\n').replace(/\n{3,}/g,'\n\n').trim();
}

// Only headings enter the real Markmap parser. Keep the original row offsets for
// map-to-editor navigation, and reject silent loss of a heading in a malformed tree.
export function parseStudio(text) {
  if (typeof text !== 'string' || text.length > 2000000) throw validationError('文稿过长，请减少到 200 万字以内。');
  const lines = text.split('\n'), heads = [], positions = [];
  let offset = 0, fence = '';
  const outline = lines.map((line, i) => {
    positions.push(offset);
    offset += line.length + 1;
    if (fence) {
      if (line.trim().startsWith(fence) && !line.trim().replaceAll(fence[0],'')) fence = '';
      return '';
    }
    const block = line.match(/^ {0,3}(\x60{3,}|~{3,})/);
    if (block) { fence = block[1]; return ''; }
    const m = line.match(/^( {0,3})(#{1,6})[ \t]+(.*)/);
    if (!m) return '';
    const level = m[2].length, title = m[3].trim();
    const issue = reason => { throw validationError(reason,i+1); };
    if (!title) issue('缺少标题。');
    if (title.length > 600) issue('标题太长，请将说明放在下一行。');
    if (heads.length && level === 1) issue('有重复的一级标题。请用 ## 开始新分支。');
    if (level > (heads.at(-1)?.level ?? 0) + 1) issue('跳过了上一级标题。');
    if (!heads.length && text.slice(0, positions[i]).trim()) issue('之前有正文，请先添加 # 总标题。');
    heads.push({ level, line:i, title, start:positions[i], at:positions[i] + line.indexOf(title, m[1].length + level) });
    return m[2] + ' ' + title;
  }).join('\n');
  if (!heads.length) throw validationError('请用 # 和空格写下总标题。');
  if (heads.length > 3000) throw validationError('标题过多，请减少到 3000 个以内。');
  const { root } = transformer.transform(outline, { selector: 'h1,h2,h3,h4,h5,h6' });
  let n = 0;
  function index(node, parent = -1, branch = 0) {
    const i = n++, h = heads[i];
    if (!h || node.payload?.line !== h.line) throw validationError('目录不完整，请检查标题层级。');
    const next = heads[i + 1]?.line ?? lines.length;
    const note = lines.slice(h.line + 1, next).map(s => s.replace(/^> ?/, '')).join('\n').trim();
    Object.assign(h, { i, parent, branch, note, children:[] });
    for (const [k, child] of node.children.entries()) {
      h.children.push(n);
      index(child, i, i === 0 ? k : branch);
    }
    h.end = n;
  }
  index(root);
  if (n !== heads.length) throw validationError('目录不完整，请检查标题层级。');
  return heads;
}

const style = `
.mmstudio{height:100%;width:100%;display:flex;flex-direction:column;min-height:0;font:14px/1.5 -apple-system,BlinkMacSystemFont,system-ui,"PingFang SC","Microsoft Yahei",sans-serif;background:var(--paper);color:var(--ink);position:relative;overflow:hidden;container-type:inline-size}
.mmstudio *{box-sizing:border-box}
.mmstudio [hidden]{display:none!important}
.mmstudio button,.mmstudio input,.mmstudio textarea{color:inherit;background:none;border:0;font:inherit;margin:0}
.mmstudio button{display:inline-flex;align-items:center;justify-content:center;gap:6px;min-width:32px;height:32px;cursor:pointer;border-radius:8px;padding:0 8px;font-weight:500;white-space:nowrap}
.mmstudio button>svg{width:16px;height:16px;flex-shrink:0}
.mmstudio button:hover:not(:disabled),.mmstudio button[aria-pressed=true]{background:var(--tint);color:var(--ink)}
.mmstudio button:disabled{opacity:.35;cursor:default}
.mmstudio button:focus-visible,.mmstudio input:focus-visible{outline:2px solid var(--accent);outline-offset:1px}
.mmbar,.mmeditbar,.mmfoot,.mmfinder,.mmzoom{display:flex;align-items:center;gap:4px}
.mmbar,.mmfloat{font-size:13px}
.mmbar{padding:7px 14px;border-bottom:1px solid var(--line);position:relative;z-index:4}
.mmbar .mmrule,.mmzoom .mmrule{height:16px;width:1px;background:var(--line);margin:0 6px}
.mmspace{flex:1}
.mmwork{display:flex;min-height:0;flex:1;position:relative}
.mmcanvas{min-width:0;flex:1;position:relative;overflow:hidden;outline:none}
.mmcanvas>svg{width:100%;height:100%;display:block}
.mmfloat{border:1px solid var(--line);border-radius:10px;background:var(--layer);box-shadow:0 4px 16px #0000000a,0 1px 3px #00000006}
.mmzoom{position:absolute;bottom:16px;right:16px;z-index:1;padding:4px;gap:0}
.mmzoom button[data-act=actual]{font-size:12px;min-width:52px;font-variant-numeric:tabular-nums}
.mmcrumb{display:flex;max-width:calc(100% - 248px);align-items:center;position:absolute;bottom:20px;left:14px;color:var(--sub);background:var(--paper);gap:1px;font-size:12px}
.mmcrumb button{flex:0 1 auto;display:block;max-width:180px;overflow:hidden;text-overflow:ellipsis;font-weight:400}
.mmcrumb button[data-act=home]{display:flex}
.mmcrumb button:last-child{color:var(--accent)}
.mmcrumb>svg{flex-shrink:0;width:12px;height:12px}
.mmpop{position:absolute;top:43px;padding:6px;z-index:7;width:212px;max-height:calc(100vh - 58px);overflow:auto}
.mmpop button{width:100%;justify-content:flex-start;min-height:34px;padding:0 11px;gap:9px}
.mmpop button[aria-pressed=true]:after{content:'✓';margin-left:auto}
.mmpop hr{border:0;border-top:1px solid var(--line);margin:6px 4px}
.mmpop small{display:block;color:var(--sub);font-size:12px;line-height:26px;margin:1px 10px}
.mmpop .mmswatch{display:flex;gap:3px}
.mmswatch i{width:10px;height:10px;border-radius:50%;display:block}
.mmfinder{position:absolute;top:12px;right:12px;z-index:3;padding:6px;max-width:calc(100% - 24px)}
.mmfinder input{width:180px;min-width:62px;font-size:14px;height:32px;padding:4px 10px;border-radius:6px;background:var(--tint)}
.mmfinder output{min-width:42px;text-align:center;font-size:12px;color:var(--sub)}
.mmpanel{width:clamp(330px,33%,490px);border-left:1px solid var(--line);display:flex;flex-direction:column;background:var(--paper);z-index:2}
.mmpanel[data-mode=edit]{width:clamp(350px,39%,660px)}
.mmpanel[data-mode=edit][data-compact=true]{width:clamp(332px,33%,530px)}
.mmoutline{padding:9px 12px 30px;flex:1;overflow-y:auto;scroll-padding:22px}
.mmrow{display:flex;align-items:center;gap:7px;padding:3px 4px 3px calc(var(--indent) * 10px + 6px);border-radius:8px;min-height:35px}
.mmrow[data-level="1"]{font-size:16px;font-weight:600;color:var(--ink);margin:3px 0 10px}
.mmrow[data-level="2"]{font-size:15px;font-weight:600;color:var(--ink);margin-top:9px}
.mmrow[data-level="3"]{font-weight:550}
.mmrow[aria-current=true],.mmrow:focus-within{background:var(--tint)}
.mmrow .mmprefix{font:12px/1 ui-monospace,monospace;color:var(--quiet);letter-spacing:-.5px;cursor:pointer}
.mmrow input{padding:3px 0;min-width:0;flex:1;text-overflow:ellipsis}
.mmrow input:focus-visible{outline:0}
.mmrow button{width:26px;min-width:26px;height:26px;padding:0;color:var(--sub);opacity:.55}
.mmrow button>svg{width:14px}
.mmrow button:hover,.mmrow[aria-current=true] button{opacity:1}
.mmeditbar [data-act=undo],.mmeditbar [data-act=redo]{display:none}
.mmeditbar,.mmfoot{padding:9px 13px;color:var(--sub);font-size:13px}
.mmeditbar{border-bottom:1px solid var(--line)}
.mmfoot{border-top:1px solid var(--line);flex-wrap:wrap}
.mmfoot button,.mmeditbar button{color:var(--ink)}
.mmeditbar strong{font-weight:600;color:var(--ink);margin-left:6px}
.mmstudio .mmsource{padding:20px;flex:1;border:0;outline:0;resize:none;line-height:1.8;font-family:ui-monospace,SFMono-Regular,monospace;tab-size:2}
.mmread{padding:20px 24px;overflow:auto;flex:1}
.mmread h2{font-size:21px;line-height:1.48;margin:6px 0 19px;overflow-wrap:anywhere}
.mmread .mmpath{font-size:12px;color:var(--sub);overflow-wrap:anywhere}
.mmread p{font-size:15px;line-height:1.92;white-space:pre-wrap;overflow-wrap:anywhere;margin:14px 0}
.mmread mark{background:#ffecab;color:#422e08;border-radius:3px}
.mmread .mmchildren{display:flex;flex-direction:column;margin-top:17px}
.mmread .mmchildren button{height:auto;white-space:normal;text-align:left;justify-content:space-between;padding:10px 6px;border-top:1px solid var(--line);border-radius:0;overflow-wrap:anywhere}
.mmerror{color:#c36340;line-height:1.6;font-size:13px;padding:10px 18px}
.mmstudio dialog{padding:20px;background:var(--paper);color:var(--ink);width:min(350px,90%);border:none;border-radius:14px}
.mmstudio dialog::backdrop{background:#0000004d}
.mmstudio dialog p{color:var(--sub);margin:8px 0 18px}
.mmstudio dialog div{display:flex;justify-content:flex-end;gap:8px}
.mmstudio button[data-act=confirm],.mmstudio button[data-act=confirm]:hover:not(:disabled){color:var(--dsw-alias-label-primary-foreground,#fff);background:var(--dsw-alias-label-primary,#0f1115);padding:0 14px}
.mmstudio:lang(en) .mmpop{width:min(236px,calc(100% - 12px))}
.mmstudio:lang(en) .mmpop button{white-space:normal;text-align:left;height:auto;padding-block:6px}
.mmstudio:lang(en) .mmeditbar strong{white-space:nowrap;min-width:0;overflow:hidden;text-overflow:ellipsis}
.mmstudio:lang(en) .mmeditbar button{flex-shrink:0}
@container (max-width:760px){.mmbar{padding:7px 8px}.mmbar button:not([data-act=edit])>span{display:none}.mmcrumb{display:none}.mmpanel{width:43%}.mmpanel[data-mode=edit]{width:47%}}
@container (max-width:590px){.mmpanel,.mmpanel[data-mode=edit],.mmpanel[data-mode=edit][data-compact=true]{position:absolute;inset:0 0 0 auto;width:min(100%,420px)}.mmbar{gap:2px}.mmbar .mmrule,.mmbar [data-act=undo],.mmbar [data-act=redo]{display:none}.mmfinder{left:8px;right:8px;max-width:none;gap:1px}.mmfinder input{flex:1}.mmzoom{right:9px;bottom:9px}.mmeditbar [data-act=undo],.mmeditbar [data-act=redo]{display:flex}}
@container (max-width:370px){
  .mmbar button>span{display:none}
  .mmstudio:lang(en) .mmeditbar{gap:0;padding-inline:7px}
  .mmstudio:lang(en) .mmfoot button{padding-inline:4px}
}
`;

const template = `<style>${style}</style>
<div class="mmbar" role="toolbar" aria-label="导图工具">
  ${btn('edit','编辑源文','edit','编辑源文')}
  <span class="mmrule"></span>
  ${btn('undo','撤销','undo')+btn('redo','重做','redo')}
  <span class="mmspace"></span>
  ${btn('find','查找','find')+btn('level','展开层级','layers','层级')+btn('style','样式','theme','样式')}
  <span class="mmrule"></span>
  ${btn('export','导出','download','导出')+btn('more','更多','more')}
</div>
<div class="mmpop mmfloat" hidden></div>
<div class="mmwork">
  <div class="mmcanvas" tabindex="0" aria-label="思维导图">
    <svg role="group" aria-label="Markmap 导图"></svg>
    <div class="mmfinder mmfloat" hidden>
      <input type="search" autocomplete="off" placeholder="查找标题或正文" aria-label="查找标题或正文">
      <output aria-live="polite"></output>${btn('prevHit','上一处','back')+btn('nextHit','下一处','next')+btn('clearFind','关闭查找','close')}
    </div>
    <nav class="mmcrumb" aria-label="当前位置"></nav>
    <div class="mmzoom mmfloat">${btn('minus','缩小','minus')+btn('actual','实际大小',null,'100%')+btn('plus','放大','plus')}<span class="mmrule"></span>${btn('fit','适合窗口','fit')}</div>
  </div>
  <aside class="mmpanel" hidden>
    <div class="mmeditbar"><strong></strong><span class="mmspace"></span>
    ${btn('sourceMode','含正文',null,'含正文')+btn('backIndex','返回目录','back','目录')+btn('editHere','编辑本节','edit')+btn('undo','撤销','undo')+btn('redo','重做','redo')+btn('close','关闭侧栏','close')}</div>
    <div class="mmoutline" aria-label="编辑标题"></div>
    <div class="mmread"></div>
    <textarea class="mmsource" aria-label="Markdown 源文" spellcheck="false" autocapitalize="off"></textarea>
    <div class="mmerror" role="alert" hidden></div>
    <footer class="mmfoot"></footer>
  </aside>
</div>
<dialog aria-label="恢复原稿"><strong>恢复秘书整理的原稿？</strong><p>当前编辑稿和样式设置将被清除。</p>
<div>${btn('cancel','取消',null,'取消')+btn('confirm','恢复原稿',null,'恢复原稿')}</div></dialog>`;

const displayTitle = title => transformer.md.parseInline(title,{})[0].children
  .filter(t=>t.type==='text'||t.type==='code_inline').map(t=>t.content).join('') || title;
const levelNames = ['只看主线','展开两层','展开三层','展开四层','展开五层'];
const option = (value, n, fallback = 0) => Number.isInteger(value) && value >= 0 && value < n ? value : fallback;
const cssForMap = (surface) => `
.markmap{--markmap-font:400 15px/1.55 -apple-system,BlinkMacSystemFont,system-ui,"PingFang SC","Microsoft Yahei",sans-serif;--markmap-text-color:${surface[1]};--markmap-circle-open-bg:${surface[0]};--markmap-highlight-node-bg:${surface[3]};background:${surface[0]}}
.markmap-node circle:hover{stroke-width:3.5}
.markmap-link{opacity:.72}
.markmap-highlight rect{rx:7px}
.markmap-foreign .mmlabel{cursor:pointer;display:inline-block;padding:4px 1px;vertical-align:top;overflow-wrap:anywhere}
.mmlabel:hover{color:${surface[2]}}
.markmap-node[data-depth="1"] .mmlabel{padding:12px 18px;font-weight:600;font-size:19px;line-height:1.42;color:var(--dsw-alias-label-primary-foreground,#fff);background:var(--dsw-alias-label-primary,#0f1115);border-radius:9px}
.markmap-node[data-depth="2"] .mmlabel{font-size:16px;font-weight:600}
.markmap-node[data-depth="3"] .mmlabel{font-weight:550}
.markmap-node[data-depth="1"]>line{opacity:0}
.markmap-node:not([data-depth="1"]) .mmlabel[data-note]:after{content:'';display:inline-block;margin-left:8px;width:8px;height:10px;border:1px solid currentColor;border-radius:2px;background:linear-gradient(currentColor,currentColor) center 3px/4px 1px no-repeat,linear-gradient(currentColor,currentColor) center 6px/4px 1px no-repeat;opacity:.53}
.mmnum{display:inline-block;vertical-align:middle;margin-left:9px;padding:0 5px;border-radius:6px;font-size:12px;line-height:19px;font-weight:500;color:${surface[5]};background:${surface[3]}}
.mmdate{color:${surface[5]};font-size:13px;font-weight:450;margin-right:8px;font-variant-numeric:tabular-nums}
`;

function downloadMarkdown(text) {
  // Keep source readable while neutralising active markup in unrelated Markdown readers.
  return text.split('\n').map(s => s.replaceAll('<','&lt;').replace(/(?<!\\)\[/g,'\\[')).join('\n');
}
function exportSvg(svg, mm) {
  const copy = svg.cloneNode(true), {x1,x2,y1,y2} = mm.state.rect;
  copy.querySelector('g').removeAttribute('transform');
  copy.querySelector('.markmap-highlight')?.remove();
  copy.querySelectorAll('g.markmap-node').forEach(n=>n.removeAttribute('tabindex'));
  const w = Math.ceil(x2 - x1 + 80), h = Math.ceil(y2 - y1 + 80);
  copy.setAttribute('viewBox',[x1 - 40,y1 - 40,w,h].join(' '));
  copy.setAttribute('width',w);
  copy.setAttribute('height',h);
  return new XMLSerializer().serializeToString(copy);
}
function offline(heads, svg, tone) {
  // Offline, no scripts. The map mirrors the current viewport's expanded branches;
  // the full outline and readable notes are available even under closed branches.
  function branch(h) {
    const note = h.note ? '<p>'+escape(h.note)+'</p>' : '';
    const title = escape(h.label);
    const body = note + h.children.map(i=>branch(heads[i])).join('');
    return body ? '<details'+(h.level<=2?' open':'')+'><summary>'+title+'</summary>'+body+'</details>'
      : '<div>'+title+'</div>';
  }
  return `<!doctype html><html lang="${locale==='en'?'en':'zh-CN'}"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none';style-src 'unsafe-inline';base-uri 'none';form-action 'none'">
<title>${escape(heads[0].label)}</title><style>
body{background:${tone[0]};color:${tone[1]};font:16px/1.8 system-ui,sans-serif;margin:0}
main{overflow:auto;border-bottom:1px solid ${tone[4]}}.markmap{display:block;margin:auto}
article{max-width:860px;padding:24px;margin:0 auto 4rem;overflow-wrap:anywhere}
details{margin:8px 0;padding-left:1em}summary{cursor:pointer;color:${tone[2]};font-weight:600}
p{white-space:pre-wrap;margin:8px 0 20px 1em}.markmap-foreign .mmlabel,.markmap-node>circle{cursor:default}
</style></head><body><main>${svg}</main><article>${branch(heads[0])}</article></body></html>`;
}

export async function mount({container, tree, markdown, draft, save, restore, download, onFlush}) {
  const el = document.createElement('div');
  el.className = 'mmstudio';
  el.innerHTML = template; // entirely static UI
  bindControls(el);
  container.replaceChildren(el);
  const q = selector => el.querySelector(selector);
  const button = action => q('[data-act="'+action+'"]');
  const canvas = q('.mmcanvas'), svg = q('.mmcanvas>svg'), panel = q('.mmpanel'), pop = q('.mmpop');
  const editor = q('textarea'), outline = q('.mmoutline'), reader = q('.mmread'), crumb = q('.mmcrumb'), finder = q('.mmfinder');
  const search = q('input'), error = q('.mmerror'), foot = q('.mmfoot');
  const original = withNotes(markdown,tree);
  const initialText = typeof draft?.markdown === 'string' ? draft.markdown : original;
  const settings = {
    palette: option(draft?.palette, colors.length, nativePalette),
    theme: option(draft?.theme, surfaces.length),
    spacing: option(draft?.spacing,3,1),
  };
  let heads = [], selected = 0, menu = '', dock = container.clientWidth>=840 ? 'edit' : '', matches = [], hit = -1;
  let compact = true;
  let pending, lastTyped = 0, lastText = initialText, cleanup = false, resizeTimer;
  let treeNodes = new Map(), rendered = Promise.resolve(), invalid = false;
  const undo = [], redo = [];
  const signals = new AbortController();
  const scale = () => svg.__zoom?.k ?? 1;
  const mm = new Markmap(svg,{
    id:'studio-map', duration:matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 140,
    initialExpandLevel:-1, fitRatio:0.86, maxInitialScale:1.14, paddingX:8, maxWidth:268,
    autoFit:false, zoom:true, pan:false, scrollForPan:false,
    lineWidth: d => [2,2.5,1.7][d.state.depth-1] ?? 1.2,
    color: d => d.payload.color,
  });
  mm.zoom.scaleExtent([0.04,5]).on('zoom.indicator', e => {
    button('actual').querySelector('span').textContent = Math.round(100*e.transform.k)+'%';
  });
  const depth = () => heads.reduce((n,x)=>Math.max(n,x.level-1),0);
  const stored = () => ({version:1,markdown:editor.value,...settings,folded:heads.filter(h=>h.closed).map(h=>h.i)});
  function persist() { save(stored()); }
  function appearance() {
    const skin = surfaces[settings.theme];
    el.style.setProperty('--layer', settings.theme ? skin[0] : 'var(--dsw-alias-bg-layer-1,#fff)');
    el.style.setProperty('--quiet', settings.theme ? skin[5] : 'var(--dsw-alias-label-tertiary,#81858c)');
    ['paper','ink','accent','tint','line','sub'].forEach((name,i)=>el.style.setProperty('--'+name,skin[i]));
    mm.setOptions({style:()=>cssForMap(skin), spacingVertical:[6,13,24][settings.spacing],
      spacingHorizontal:[48,68,96][settings.spacing]});
  }
  function color(h) {
    const palette = colors[settings.palette];
    const hex = h.i===0 ? '#0f1115' : palette[h.branch % palette.length];
    return settings.theme === 2 ? '#' + hex.slice(1).match(/../g).map(v=>Math.round(parseInt(v,16)*.55+114).toString(16)).join('') : hex;
  }
  function node(h) {
    const title = escape(h.label).replace(/^(\d\d\/\d\d) · /,'<span class="mmdate">$1</span>');
    const count = h.closed && h.children.length ? '<span class="mmnum">'+h.children.length+'</span>' : '';
    const tint = h.level===2 && settings.palette!==nativePalette ? ' style="color:'+color(h)+'"' : '';
    return {
      content:'<span class="mmlabel" data-index="'+h.i+'"'+tint+(h.note?' data-note=""':'')+'>'+title+count+'</span>',
      payload:{index:h.i,color:color(h),fold:h.closed?1:0}, children:h.children.map(i=>node(heads[i])),
    };
  }
  function locate(i) {
    const trail = [];
    for (let h = heads[i]; h; h = heads[h.parent]) trail.unshift(h);
    return trail;
  }
  function linked(h) {
    return '<button type="button" data-jump="'+h.i+'" title="'+escape(h.label)+'">'+escape(h.label)+'</button>';
  }
  function showOutline() {
    // Only the heading text is edited in this mode. Notes never leave the
    // canonical Markdown and cannot shift to a namesake on a different branch.
    if (outline.childElementCount!==heads.length) {
      outline.innerHTML=heads.map((h,i)=>
        '<div class="mmrow" data-head="'+i+'"><span class="mmprefix"></span><input spellcheck="false">'+
        '<button type="button">'+icon('next')+'</button></div>').join('');
      Array.from(outline.children).forEach((row,i)=>{
        ui(row.querySelector('input'),{'aria-label':()=>t('标题')+' '+(i+1)});
        ui(row.lastChild,{'aria-label':'阅读正文',title:'阅读正文'});
      });
    }
    for (const h of heads) {
      const row=outline.children[h.i];
      row.setAttribute('aria-current',String(h.i===selected));
      row.setAttribute('data-level',String(h.level));
      row.style.setProperty('--indent',h.level-1);
      row.firstChild.textContent='#'.repeat(h.level);
      const field=row.querySelector('input');
      field.title=h.label;
      if (field.value.trim()!==h.label || document.activeElement!==field && field.value!==h.label) field.value=h.label;
      row.lastChild.hidden=!h.note;
    }
  }
  function describe() {
    const h=heads[selected];
    if (!h) return;
    const ancestors = locate(h.i);
    crumb.innerHTML = (h.i?btn('home','回到总标题','home')+ancestors.slice(1).map(linked).join(icon('next')):'');
    if(h.i)ui(crumb.firstChild,{'aria-label':'回到总标题',title:'回到总标题'});
    button('edit').setAttribute('aria-pressed',String(dock==='edit'));
    panel.hidden = !dock;
    if (!dock) return;
    panel.dataset.mode = dock;
    const editing = dock==='edit';
    panel.dataset.compact=String(compact);
    editor.hidden = !editing || compact;
    outline.hidden = !editing || !compact;
    const sourceMode=button('sourceMode'), caption=compact?'含正文':'仅标题';
    sourceMode.hidden=!editing;
    sourceMode.disabled=invalid;
    ui(sourceMode,{title:caption,'aria-label':caption});
    ui(sourceMode.querySelector('span'),{text:caption});
    reader.hidden = editing;
    ui(q('.mmeditbar strong'),{text:editing ? (compact?'Markdown 目录':'Markdown 全文') : '笔记'});
    for (const action of ['undo','redo']) q('.mmeditbar [data-act='+action+']').hidden = !editing;
    button('editHere').hidden = editing;
    button('backIndex').hidden = editing;
    if (editing) {
      if (compact) showOutline();
      foot.innerHTML = btn('child','添加子主题','plus','子主题')+btn('sibling','添加同级主题',null,'同级主题')+
        '<span class="mmspace"></span><span></span>';
      bindControls(foot);
      ui(foot.lastChild,{text:()=>locale==='en'
        ?(compact?'':'Line '+(h.line+1)+' · ')+heads.length+(heads.length===1?' heading':' headings')
        :(compact?'':'第 '+(h.line+1)+' 行 · ')+heads.length+' 个标题'});
      button('child').disabled = invalid || h.level===6;
      button('sibling').disabled = invalid || !h.i;
    } else {
      const path = ancestors.slice(0,-1).map(x=>x.label).join(' / ');
      reader.innerHTML = '<div class="mmpath">'+escape(path)+'</div><h2>'+escape(h.label)+'</h2>' +
        h.note.split(/\n{2,}/).filter(Boolean).map(s=>'<p>'+escape(s)+'</p>').join('') +
        (h.children.length ? '<div class="mmchildren">'+h.children.map(i=>linked(heads[i])).join('')+'</div>' : '');
      reader.scrollTop = 0;
      foot.innerHTML = btn('before','上一节','back','上一节')+'<span class="mmspace"></span>' +
        (selected+1)+' / '+heads.length+'<span class="mmspace"></span>'+btn('after','下一节','next','下一节');
      bindControls(foot);
      button('before').disabled = !selected;
      button('after').disabled = selected===heads.length-1;
    }
  }
  function indexNodes(d) {
    treeNodes.set(d.payload.index,d);
    d.children.forEach(indexNodes);
  }
  function render({ fit=false, center=false, reset=true, refreshPanel=true, reveal }={}) {
    if (refreshPanel) describe();
    rendered = rendered.then(async()=>{
      if (cleanup) return;
      if (reset) {
        mm.state.highlight=undefined;
        await mm.setData(node(heads[0]));
        treeNodes = new Map();
        indexNodes(mm.state.data);
      }
      const target = treeNodes.get(selected);
      if (!target || cleanup) return;
      const highlight = selected || dock==='read' || !finder.hidden ? target : null;
      if ((mm.state.highlight ?? null) !== highlight) await mm.setHighlight(highlight);
      if (fit && svg.clientWidth && svg.clientHeight) await mm.fit();
      else if (center) {
        if (scale()<.8) await mm.rescale(.9/scale());
        await mm.centerNode(target);
      } else await mm.ensureVisible(treeNodes.get(reveal) ?? target,{left:24,top:finder.hidden?28:72,bottom:76,right:24});
    });
    return rendered;
  }
  function jump(i, { show=false, sync=true, center=false }={}) {
    if (!heads[i]) return;
    selected=i;
    if (show && (dock!=='edit'||compact)) dock='read';
    let reset=false;
    for (const h of locate(i).slice(0,-1)) {
      if (h.closed) {h.closed=false;reset=true;}
    }
    if (reset) persist();
    const result=render({center,reset});
    if (sync && dock==='edit') scrollEditor();
    return result;
  }
  function foldBranch(i,deep=false) {
    const h=heads[i];
    if (!h?.children.length) return;
    const closed=!h.closed;
    for (const member of heads.slice(i,deep?h.end:i+1)) member.closed=closed && !!member.children.length;
    selected=i;
    persist();
    return render({reveal:closed ? undefined : h.children[Math.floor(h.children.length/2)]});
  }
  mm.handleClick=(event,d)=>foldBranch(d.payload.index,event.metaKey||event.ctrlKey);
  function foldTo(level) {
    for (const h of heads) h.closed=!!h.children.length && h.level>level;
    while (heads[selected].level>level+1) selected=heads[selected].parent;
  }
  function scrollEditor() {
    const h = heads[selected];
    if (!h || invalid) return;
    if (compact) {
      const row=outline.children[h.i];
      row.scrollIntoView({block:'nearest'});
      row.querySelector('input').focus({preventScroll:true});
      row.querySelector('input').select();
      editor.setSelectionRange(h.at,h.at+h.title.length);
      return;
    }
    editor.focus({preventScroll:true});
    editor.setSelectionRange(h.at,h.at+h.title.length);
    const mirror=editor.cloneNode();
    mirror.style.cssText='position:absolute;visibility:hidden;width:'+editor.clientWidth+'px;height:1px;flex:none';
    mirror.value=editor.value.slice(0,h.at);
    panel.append(mirror);
    editor.scrollTop=Math.max(0,mirror.scrollHeight-80);
    mirror.remove();
  }
  function caret() {
    const index=heads.findLastIndex(h=>h.start<=editor.selectionStart);
    return Math.max(0,index);
  }

  function updateButtons() {
    for(const [action,list] of [['undo',undo],['redo',redo]]) {
      el.querySelectorAll('[data-act='+action+']').forEach(b=>b.disabled=!list.length);
    }
  }
  function updateSource(initial=false) {
    clearTimeout(pending);
    pending = undefined;
    let next;
    try {
      next=parseStudio(editor.value);
      error.hidden = true;
      invalid = false;
    } catch (e) {
      error.hidden = false;
      ui(error,{text:e.display??(()=>e.message)});
      invalid=true;
      compact=false;
      dock='edit';
      if (!heads.length) {
        next=parseStudio(original);
      } else {
        describe();
        return;
      }
    }
    const prior=heads, old=new Map();
    for (const h of prior) {
      const key=h.level+'\n'+h.title;
      if (!old.has(key)) old.set(key,[]);
      old.get(key).push(h.closed);
    }
    heads=next;
    for (const h of heads) {
      h.label=displayTitle(h.title);
      const previous=prior.length===next.length ? prior[h.i]?.closed : old.get(h.level+'\n'+h.title)?.shift();
      h.closed=!!h.children.length && !!previous;
    }
    if (initial) {
      if (Array.isArray(draft?.folded)) {
        for (const i of draft.folded) if (Number.isSafeInteger(i) && heads[i]?.children.length) heads[i].closed=true;
      } else foldTo(container.clientWidth<590 && heads.length>6 ? 1 : heads.length<14 ? 6 : heads.filter(h=>h.level<=3).length<=16 ? 2 : 1);
    }
    selected = initial ? 0 : caret();
    for (const h of locate(selected).slice(0,-1)) h.closed=false;
    if (!finder.hidden) findMatches(false);
    return render({fit:initial});
  }
  function flush() {
    if (pending!==undefined) updateSource();
  }
  function record(group=false) {
    if (lastText===editor.value) return;
    const now=Date.now();
    if (!group || now-lastTyped>750) {
      undo.push({text:lastText,caret:editor.selectionStart});
      while (undo.length>50 || (undo.length>1 && undo.length*lastText.length>6000000)) undo.shift();
    }
    lastTyped=group ? now : 0;
    lastText=editor.value;
    redo.length=0;
    updateButtons();
    persist();
  }
  function history(direction) {
    const [from,to] = direction==='undo' ? [undo,redo] : [redo,undo];
    const next=from.pop();
    if (!next) return;
    to.push({text:editor.value,caret:editor.selectionStart});
    lastText=editor.value=next.text;
    editor.setSelectionRange(next.caret,next.caret);
    lastTyped=0;
    updateSource();
    updateButtons();
    persist();
  }
  function add(child) {
    flush();
    const h=heads[selected];
    if (invalid || (child ? h.level===6 : !h.i)) return;
    const at=heads[h.end]?.start ?? editor.value.length;
    const before = editor.value.slice(0,at).trimEnd();
    const line='\n\n'+'#'.repeat(h.level+Number(child))+' ';
    const title=t('新主题');
    editor.value=before+line+title+'\n\n'+editor.value.slice(at);
    editor.setSelectionRange(before.length+line.length,before.length+line.length+title.length);
    record();
    updateSource();
    scrollEditor();
  }
  function shift(subtract) {
    flush();
    const h=heads[caret()];
    if (invalid || !h.i) return;
    const moved=heads.slice(h.i,h.end);
    if (subtract ? h.level<=2 : heads[h.i-1].level<h.level || moved.some(x=>x.level>=6)) return;
    const lines=editor.value.split('\n');
    for (const x of moved) lines[x.line]=lines[x.line].replace(/^( *)#/,subtract?'$1':'$1##');
    const start=h.at+(subtract?-1:1);
    editor.value=lines.join('\n');
    editor.setSelectionRange(start,start);
    record();
    updateSource();
    scrollEditor();
  }
  function findMatches(navigate=true) {
    const term=search.value.trim().toLocaleLowerCase();
    matches=term ? heads.filter(h=>(h.label+'\n'+h.note).toLocaleLowerCase().includes(term)) : [];
    hit=matches.length ? 0 : -1;
    reportMatches();
    if (hit>=0 && navigate) revealHit();
  }
  function reportMatches() {
    q('output').textContent=search.value?(hit+1)+' / '+matches.length:'';
    button('prevHit').disabled=button('nextHit').disabled=matches.length<2;
  }
  function revealHit() {
    const h=matches[hit];
    if (!h) return;
    const noteOnly=!h.label.toLocaleLowerCase().includes(search.value.trim().toLocaleLowerCase());
    jump(h.i,{center:true,show:noteOnly,sync:false});
    if (dock==='edit') {scrollEditor();search.focus();}
    if (dock==='read') {
      const needle=search.value.trim().toLocaleLowerCase();
      for (const block of reader.querySelectorAll('p,h2')) {
        const text=block.textContent, at=text.toLocaleLowerCase().indexOf(needle);
        if (at<0) continue;
        const mark=document.createElement('mark');
        mark.textContent=text.slice(at,at+needle.length);
        block.replaceChildren(text.slice(0,at),mark,text.slice(at+needle.length));
        reader.scrollTop=block.offsetTop-reader.offsetTop-56;
        break;
      }
    }
    reportMatches();
  }
  function nextHit(delta) {
    if (!matches.length) return;
    hit=(hit+matches.length+delta)%matches.length;
    revealHit();
  }
  function popup(action) {
    if (menu===action) action='';
    if (menu) button(menu).setAttribute('aria-expanded','false');
    menu=action;
    pop.hidden=!menu;
    if (!menu) return;
    flush();
    const anchor=button(menu);
    anchor.setAttribute('aria-expanded','true');
    const row=(act,title,chosen=false,prefix='')=>'<button type="button" data-act="'+act+'"'+
      (chosen?' aria-pressed="true"':'')+'>'+prefix+'<span>'+title+'</span></button>';
    if (menu==='level') {
      const levels=levelNames.slice(0,Math.max(1,depth()-1));
      pop.innerHTML=levels.map((s,i)=>row('depth-'+(i+1),s)).join('')+row('depth-6','展开全部')+
        '<hr>'+row('toggle','折叠或展开当前分支')+row('root','回到总标题');
    }
    if (menu==='style') {
      pop.innerHTML='<small>纸面</small>'+['明亮','暖白','深色'].map((s,i)=>row('theme-'+i,s,settings.theme===i)).join('')+
        '<hr><small>分支配色</small>'+['自然','海蓝','陶土','单色','DSH'].map((s,i)=>row('palette-'+i,s,settings.palette===i,
          '<span class="mmswatch">'+colors[i].slice(0,3).map(c=>'<i style="background:'+c+'"></i>').join('')+'</span>')).join('')+
        '<hr><small>间距</small>'+['紧凑','标准','宽松'].map((s,i)=>row('spacing-'+i,s,settings.spacing===i)).join('');
    }
    if (menu==='export') {
      pop.innerHTML=row('md','Markdown 文稿')+row('svg','SVG · 当前展开范围')+row('html','离线网页 · 导图与全文');
      if (invalid) pop.querySelectorAll('button:not([data-act=md])').forEach(b=>b.disabled=true);
    }
    if (menu==='more') {
      pop.innerHTML=row('center','居中当前主题')+row('editHere','在文稿中定位')+
        '<hr><small>快捷键</small><small>⌘ / Ctrl + F　查找</small><small>↑ ↓　逐节阅读</small><small>← →　收起与展开</small><small>Tab　调整标题层级</small><hr>'+
        row('restore','恢复原稿…');
    }
    bindControls(pop);
    positionPopup();
  }
  function positionPopup(){
    if(!menu)return;
    const anchor=button(menu);
    pop.style.left=Math.max(6,Math.min(anchor.offsetLeft+anchor.offsetWidth-pop.offsetWidth,el.clientWidth-pop.offsetWidth-6))+'px';
  }
  document.addEventListener('studio-locale',positionPopup,{signal:signals.signal});
  async function output(format) {
    flush();
    if (invalid && format!=='md') return;
    const name=(heads[0].label || t('会话笔记')).slice(0,80);
    let text, mime;
    if (format==='md') {
      text=downloadMarkdown(editor.value);
      mime='text/markdown';
    } else {
      await rendered;
      await new Promise(done=>setTimeout(done,mm.options.duration+45));
      const snapshot=exportSvg(svg,mm);
      text=format==='svg'?snapshot:offline(heads,snapshot,surfaces[settings.theme]);
      mime=format==='svg'?'image/svg+xml':'text/html';
    }
    download(new Blob([text],{type:mime+';charset=utf-8'}),name+'.'+format);
  }
  async function act(action) {
    if (['level','style','export','more'].includes(action)) return popup(action);
    popup('');
    flush();
    if (/^(palette|theme|spacing)-\d$/.test(action)) {
      const [k,i]=action.split('-');
      settings[k]=Number(i);
      appearance();
      persist();
      return render({fit:true});
    }
    if (/^depth-\d$/.test(action)) {
      foldTo(Number(action.slice(-1)));
      persist();
      return render({fit:true});
    }
    switch(action) {
      case 'edit':
      case 'editHere':
      case 'backIndex':
        if (action==='backIndex' && !invalid) compact=true;
        if (action==='editHere') compact=false;
        dock=action==='edit' && dock==='edit' ? '' : 'edit';
        describe();
        if (dock) scrollEditor();
        else canvas.focus();
        break;
      case 'sourceMode':
        compact=!compact;describe();scrollEditor();break;
      case 'close':dock='';describe();canvas.focus();break;
      case 'undo':case 'redo':history(action);break;
      case 'child':case 'sibling':add(action==='child');break;
      case 'before':case 'after':jump(selected+(action==='before'?-1:1));break;
      case 'find':
        if (container.clientWidth<590 && dock) {dock='';describe();}
        finder.hidden=false;search.focus();search.select();break;
      case 'clearFind':finder.hidden=true;search.value='';findMatches(false);canvas.focus();break;
      case 'prevHit':case 'nextHit':nextHit(action==='prevHit'?-1:1);break;
      case 'toggle':foldBranch(selected);break;
      case 'actual':await mm.rescale(1/scale());break;
      case 'plus':case 'minus':await mm.rescale(action==='plus'?1.25:.8);break;
      case 'fit':await mm.fit();break;
      case 'home':case 'root':jump(0,{center:true});break;
      case 'center':jump(selected,{center:true});break;
      case 'md':case 'html':case 'svg':await output(action);break;
      case 'restore':q('dialog').showModal();break;
      case 'cancel':q('dialog').close();break;
      case 'confirm':
        q('dialog').close();
        clearTimeout(pending);
        restore();
        Object.assign(settings,{theme:0,palette:nativePalette,spacing:1});
        draft=null;
        editor.value=lastText=original;
        undo.length=redo.length=0;
        updateButtons();
        dock=container.clientWidth>=840?'edit':'';compact=true;finder.hidden=true;search.value='';
        appearance();
        await updateSource(true);
        break;
    }
  }
  el.addEventListener('click',event=>{
    const action=event.target.closest('[data-act]')?.dataset.act;
    if (action) return act(action);
    if (!pop.contains(event.target)) popup('');
    const address=event.target.closest('[data-jump]')?.dataset.jump;
    if (address!==undefined) return jump(Number(address),{center:true});
    const label=event.target.closest('.mmlabel');
    if (label) {
      const i=Number(label.dataset.index);
      if (dock!=='edit') canvas.focus({preventScroll:true});
      if ((dock!=='edit'||compact) && !heads[i].note && heads[i].children.length) {
        foldBranch(i);
        if (dock==='edit') scrollEditor();
        return;
      }
      jump(i,{show:true});
    }
  });
  function pointAtField(field) {
    const row=field.closest('[data-head]');
    const h=heads[Number(row?.dataset.head)];
    if (h) editor.setSelectionRange(h.at,h.at+h.title.length);
    return h;
  }
  outline.addEventListener('click',event=>{
    flush();
    const h=pointAtField(event.target);
    if (!h) return;
    const read=!!event.target.closest('button');
    jump(h.i,{show:read,sync:false});
    if (event.target.matches('.mmprefix')) {
      const input=event.target.nextElementSibling;
      input.focus();
      input.select();
    }
  });
  outline.addEventListener('focusin',event=>{
    if (!event.target.matches('input')) return;
    flush();
    const h=pointAtField(event.target);
    if (h && h.i!==selected) jump(h.i,{sync:false});
  });
  outline.addEventListener('input',event=>{
    const field=event.target, h=heads[Number(field.closest('[data-head]')?.dataset.head)];
    if (!h || !field.value.trim()) return;
    // Earlier lines and all note bytes are unchanged, even during IME composition.
    const end=editor.value.indexOf('\n',h.start);
    const plain=escape(field.value).replace(/[\\[\]*_\x60~]/gu,'\\$&');
    editor.setRangeText('#'.repeat(h.level)+' '+plain, h.start,end<0?editor.value.length:end,'start');
    record(event.inputType==='insertText' || event.inputType==='deleteContentBackward');
    clearTimeout(pending);
    pending=setTimeout(()=>updateSource(),220);
  });
  outline.addEventListener('focusout',event=>{
    if (!event.target.matches('input')) return;
    if (!event.target.value.trim()) event.target.value=heads[Number(event.target.parentElement.dataset.head)].label;
    lastTyped=0;
  });
  editor.addEventListener('input',event=>{
    record(event.inputType==='insertText' || event.inputType==='deleteContentBackward');
    clearTimeout(pending);
    pending=setTimeout(()=>updateSource(),220);
  });
  const syncCaret=()=>{
    if (pending!==undefined || invalid || dock!=='edit') return;
    const index=caret();
    if (selected!==index) jump(index,{sync:false});
  };
  editor.addEventListener('click',syncCaret);
  editor.addEventListener('keyup',syncCaret);
  search.addEventListener('input',()=>findMatches());
  document.addEventListener('keydown',event=>{
    if (event.isComposing || q('dialog').open) return;
    const cmd=event.metaKey||event.ctrlKey, key=event.key;
    const run=task=>{event.preventDefault();task();};
    if (cmd && key.toLowerCase()==='f') return run(()=>act('find'));
    if (key==='Escape') return run(()=>menu ? popup(''):act(!finder.hidden?'clearFind':'close'));
    if (event.target===search) {
      if (key==='Enter') run(()=>nextHit(event.shiftKey?-1:1));
      return;
    }
    if (cmd && key.toLowerCase()==='z') return run(()=>history(event.shiftKey?'redo':'undo'));
    if (cmd && key.toLowerCase()==='y') return run(()=>history('redo'));
    if (outline.contains(event.target) && event.target.matches('input')) {
      if (key==='Tab' || key==='Enter' || key==='ArrowDown' || key==='ArrowUp') {
        flush();
        const h=pointAtField(event.target);
        if (!h) return;
        if (key==='Tab') run(()=>shift(event.shiftKey));
        if (key==='Enter') run(()=>add(!selected || event.shiftKey));
        if (key==='ArrowDown' || key==='ArrowUp') run(()=>jump(h.i+(key==='ArrowDown'?1:-1)));
      }
      return;
    }
    if (event.target===editor) {
      if (key==='Tab') run(()=>shift(event.shiftKey));
      if (cmd && key==='Enter') run(()=>add(event.shiftKey));
      return;
    }
    if (menu || cmd || event.altKey || invalid) return;
    const h=heads[selected];
    if (key==='ArrowDown'||key==='ArrowUp') run(()=>jump(selected+(key==='ArrowDown'?1:-1)));
    if (key==='ArrowLeft') run(()=>h.children.length&&!h.closed ? foldBranch(selected):jump(h.parent));
    if (key==='ArrowRight') run(()=>h.closed ? foldBranch(selected):jump(h.children[0]));
    if (event.target.closest?.('button')) return;
    if (key==='Enter') run(()=>jump(selected,{show:true}));
    if (key===' ') run(()=>foldBranch(selected));
    if (key==='0') run(()=>act('fit'));
    if (key==='+'||key==='-') run(()=>act(key==='+'?'plus':'minus'));
  },{signal:signals.signal});
  const observer = new ResizeObserver(()=>{
    clearTimeout(resizeTimer);
    resizeTimer=setTimeout(()=>{
      if (svg.clientWidth && svg.clientHeight && !cleanup) render({reset:false,fit:!dock,refreshPanel:false});
    },120);
  });
  editor.value=initialText;
  updateButtons();
  appearance();
  await updateSource(true);
  observer.observe(canvas);
  onFlush?.(manual=>{
    const changed=pending!==undefined;
    flush();
    if(manual||changed)persist();
  });
  return () => {
    cleanup=true;
    signals.abort();
    observer.disconnect();
    clearTimeout(pending);
    clearTimeout(resizeTimer);
    mm.destroy();
    el.remove();
  };
}
