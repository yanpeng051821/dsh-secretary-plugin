import { documentTitle, displayText, jsonPreview } from './reading.mjs';
import React, { useState, useEffect, useRef, useCallback } from 'react';
import { NotebookPen, FileText, FileSpreadsheet, FileImage, File, Search, ArrowLeft, Pencil, Save, X, Download, Plus, Link2, RefreshCw, ExternalLink, Network } from 'lucide-react';
import { Button, IconButton, Modal } from './ui.jsx';
import { SourceSelector } from './source-panel.jsx';
import { PdfPreview } from './pdf-preview.jsx';

const availability = { receipt: '有写入记录', local: '本地文件', external: '外部资料', missing: '文件未找到', unavailable: '未取得正文' };
const kindLabels = { markdown: 'Markdown', pdf: 'PDF', image: '图片', docx: 'Word', spreadsheet: '表格', html: 'HTML', text: '文本', unsupported: '其他' };
const icons = { markdown: FileText, text: FileText, html: FileText, spreadsheet: FileSpreadsheet, image: FileImage, docx: FileText };
const sizeLabel = n => n == null ? '' : n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`;

function AddDocument({ state, sourceId, create, close, busy }) {
  const [mode, setMode] = useState('new'), [title, setTitle] = useState(''), [path, setPath] = useState(''), [parentId, setParentId] = useState(''), [error, setError] = useState('');
  const submit = async () => {
    try { await create({ sourceId, title, parentId: parentId || null, expectedRevision: state.revision, ...(mode === 'new' ? { content: `# ${title.trim()}\n\n` } : { path }) }); }
    catch (e) { setError(e.message); }
  };
  return <Modal title="添加文档" close={() => { if (!busy) close(); }}><div className="cs-modal-body">
    <div className="cs-note-modes" role="group" aria-label="添加文档方式"><button aria-pressed={mode === 'new'} onClick={() => setMode('new')} disabled={busy}><Plus size={14}/>新建 Markdown</button><button aria-pressed={mode === 'link'} onClick={() => setMode('link')} disabled={busy}><Link2 size={14}/>关联本地文件</button></div>
    <label>文档名称<input autoFocus aria-label="文档名称" value={title} maxLength={400} onChange={e => setTitle(e.target.value)} disabled={busy}/></label>
    {mode === 'link' && <label>本地文件绝对路径<input aria-label="文档路径" placeholder="/Users/.../document.pdf" value={path} onChange={e => setPath(e.target.value)} disabled={busy}/></label>}
    <label>导图位置<select aria-label="文档导图位置" value={parentId} onChange={e => setParentId(e.target.value)} disabled={busy}><option value="">会话根层级</option>{Object.values(state.placements).filter(p => p.sourceId === sourceId).map(p => <option key={p.id} value={p.id}>{p.label || state.objects[p.objectId]?.title}</option>)}</select></label>
    {error && <p role="alert" className="cs-error">{error}</p>}
    <div className="cs-actions"><Button onClick={close} disabled={busy}>取消</Button><Button icon={mode === 'new' ? Plus : Link2} className="primary" onClick={submit} disabled={busy || (mode === 'new' ? !title.trim() : !path.trim())}>{busy ? '保存中' : mode === 'new' ? '创建' : '关联'}</Button></div>
  </div></Modal>;
}

export function NotesView({ state, sourceId, setSourceId, api, refresh, secretaryId, openMap, visible }) {
  const [rows, setRows] = useState([]), [search, setSearch] = useState(''), [filter, setFilter] = useState('all');
  const [doc, setDoc] = useState(null), [draft, setDraft] = useState(''), [html, setHtml] = useState(''), [mode, setMode] = useState('preview'), [sheet, setSheet] = useState(0);
  const [error, setError] = useState(''), [loading, setLoading] = useState(false), [busy, setBusy] = useState(false), [adding, setAdding] = useState(false), [pending, setPending] = useState(null), [notice, setNotice] = useState('');
  const serial = useRef(0), currentSource = useRef(sourceId), dirty = Boolean(doc?.editable && draft !== doc.content);
  const draftKey = (id, source = sourceId) => `cognitive-secretary-note-${secretaryId}-${source}-${id}`;
  const clearDraft = () => { if (doc) { try { localStorage.removeItem(draftKey(doc.id)); } catch {} } };
  const editDraft = value => {
    setDraft(value); setNotice('');
    try { if (value === doc.content) localStorage.removeItem(draftKey(doc.id)); else localStorage.setItem(draftKey(doc.id), JSON.stringify({ content: value, baseContent: doc.content, version: doc.version, savedAt: Date.now() })); }
    catch { setError('浏览器无法保留草稿；关闭页面前请保存'); }
  };
  currentSource.current = sourceId;
  useEffect(() => { serial.current++; setRows([]); setDoc(null); setDraft(''); setError(''); setLoading(false); }, [sourceId]);
  const loadList = useCallback(async () => {
    if (!sourceId) { setRows([]); return; }
    const next = await api(`documents?sourceId=${encodeURIComponent(sourceId)}`);
    if (sourceId === currentSource.current) setRows(next.documents);
  }, [api, sourceId]);
  useEffect(() => { if (visible) void loadList().catch(e => setError(e.message)); }, [visible, sourceId, state.revision]);
  useEffect(() => { const leave = e => { if (dirty) { e.preventDefault(); e.returnValue = ''; } }; window.addEventListener('beforeunload', leave); return () => window.removeEventListener('beforeunload', leave); }, [dirty]);
  useEffect(() => {
    if (mode !== 'preview' || !doc?.editable || draft === doc.content) return;
    let cancelled = false;
    const timer = setTimeout(() => api('document-render', { content: draft }).then(r => { if (!cancelled) setHtml(r.html); }).catch(e => { if (!cancelled) setError(e.message); }), 250);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [draft, mode, doc?.id]);
  const open = async id => {
    const token = ++serial.current, selectedSource = sourceId;
    setLoading(true); setError(''); setNotice('');
    try {
      const record = rows.find(row => row.id === id && row.availability === 'receipt');
      const query = new URLSearchParams({ sourceId: selectedSource, id });
      let next;
      if (record) {
        const body = await api('document-reader?' + query);
        next = { ...record, ...body, ...(body.sheet ? { sheets: [{ ...body.sheet, name: documentTitle(record) }] } : {}) };
      } else next = await api('document?' + query);
      if (token !== serial.current || selectedSource !== currentSource.current) return;
      let restored;
      try { const saved = JSON.parse(localStorage.getItem(draftKey(id, selectedSource))); if (next.editable && saved && typeof saved.content === 'string' && typeof saved.baseContent === 'string' && typeof saved.version === 'string' && Date.now() - saved.savedAt < 7 * 86400000) restored = saved; else localStorage.removeItem(draftKey(id, selectedSource)); } catch {}
      setDoc(restored ? { ...next, content: restored.baseContent, version: restored.version } : next);
      setDraft(restored?.content ?? next.content ?? ''); setHtml(next.html || ''); setSheet(0); setMode(restored ? 'source' : 'preview');
      if (restored) setNotice('已恢复草稿');
      if (restored && restored.version !== next.version) setError('文件已被外部修改，恢复的草稿不可直接覆盖；请核对后重新载入');
    } catch (e) { if (token === serial.current) setError(e.message); }
    finally { if (token === serial.current) setLoading(false); }
  };
  const guard = action => { if (busy) return; if (dirty) setPending(() => action); else action(); };
  const close = () => { serial.current++; setLoading(false); setDoc(null); setError(''); setNotice(''); };
  const save = async () => {
    setBusy(true); setError('');
    try {
      const next = await api('document-save', { sourceId, id: doc.id, content: draft, version: doc.version, expectedRevision: state.revision });
      clearDraft();
      setDoc(next); setDraft(next.content); setHtml(next.html); setNotice('已保存');
      await refresh(); await loadList();
    } catch (e) { setError(e.message); }
    finally { setBusy(false); }
  };
  const create = async body => {
    setBusy(true);
    try { const row = await api('document-add', body); await refresh(); await loadList(); setAdding(false); await open(row.id); }
    finally { setBusy(false); }
  };
  const fileUrl = (row, download = false) => {
    const url = new URL('api/cognitive-secretary/document-file', document.baseURI);
    url.searchParams.set('secretaryId', secretaryId); url.searchParams.set('sourceId', sourceId); url.searchParams.set('id', row.id);
    if (download) url.searchParams.set('download', '1'); return url.toString();
  };
  const download = row => { const a = document.createElement('a'); a.href = fileUrl(row, true); a.download = row.path?.split('/').at(-1) || row.title; a.click(); };
  const filtered = rows.filter(row => (filter === 'all' || row.kind === filter || filter === 'external' && row.availability === 'external') && `${row.title} ${row.summary} ${row.path || row.locator || ''} ${row.tasks.join(' ')}`.toLowerCase().includes(search.toLowerCase()));
  const activeSheet = doc?.sheets?.[sheet];
  return <section className="cs-notes" style={{ display: visible ? 'flex' : 'none' }} aria-label="会话笔记">
    {!doc && <><header className="cs-note-heading"><div><h2>笔记</h2><span className="cs-muted">{rows.length} 份文档</span></div><div className="cs-actions"><IconButton icon={RefreshCw} title="刷新文档" onClick={() => loadList().catch(e => setError(e.message))}/><Button icon={Plus} disabled={!sourceId || loading} onClick={() => setAdding(true)}>添加文档</Button></div></header>
      <div className="cs-note-filters"><SourceSelector state={state} label="笔记会话" value={sourceId} onChange={id => { close(); setSourceId(id); }}/><label className="cs-search"><Search size={15}/><input aria-label="搜索文档" placeholder="搜索文档" value={search} onChange={e => setSearch(e.target.value)}/></label><select aria-label="文档格式" value={filter} onChange={e => setFilter(e.target.value)}><option value="all">全部格式</option>{Object.entries(kindLabels).filter(([kind]) => rows.some(r => r.kind === kind)).map(([kind, label]) => <option key={kind} value={kind}>{label}</option>)}{rows.some(r => r.availability === 'external') && <option value="external">外部资料</option>}</select></div>
      {error && <p className="cs-error" role="alert">{error}</p>}
      {loading && <div className="cs-muted cs-note-loading" role="status">正在读取文档…</div>}
      <div className="cs-note-scroll">{!filtered.length ? <div className="cs-empty"><NotebookPen size={34}/><h3>{search || filter !== 'all' ? '没有匹配的文档' : '当前会话暂无文档'}</h3></div> : <div className="cs-note-grid">{filtered.map(row => {
        const Icon = icons[row.kind] || File;
        return <button className="cs-note-card" key={row.id} aria-label={`打开文档 ${documentTitle(row)}`} onClick={() => open(row.id)}><div className="cs-note-card-top"><Icon size={23}/><span>{row.extension?.toUpperCase() || (row.availability === 'external' ? '外部' : '资料')}</span></div><h3 title={documentTitle(row)}>{documentTitle(row)}</h3><p>{displayText(row.summary || row.tasks.join(' · ') || row.locations[0] || '会话关联文档')}</p><div className="cs-note-location">{row.availability === 'receipt' ? '按写入记录查阅' : row.path?.split('/').at(-1) || '未关联本地文件'}</div><footer><span>{availability[row.availability]}</span><span>{row.availability === 'external' ? <ExternalLink size={13}/> : sizeLabel(row.size)}</span></footer></button>;
      })}</div>}</div>
    </>}
    {doc && <><header className="cs-reader-heading"><div className="cs-reader-title"><IconButton icon={ArrowLeft} title="返回文档列表" disabled={busy} onClick={() => guard(close)}/><div><h2 title={documentTitle(doc)}>{documentTitle(doc)}</h2><small>{[doc.extension?.toUpperCase(), doc.availability === 'receipt' ? '只读 · 当前文件内容' : availability[doc.availability], sizeLabel(doc.size)].filter(Boolean).join(' · ')}</small></div>{dirty && <span className="cs-note-dirty" title="未保存"/>}</div><div className="cs-actions">
      {notice && <span role="status" className="cs-muted">{notice}</span>}
      {doc.kind === 'markdown' && doc.content !== undefined && <div className="cs-note-modes" role="group" aria-label="Markdown 显示方式"><button aria-pressed={mode === 'preview'} onClick={() => setMode('preview')}>预览</button><button aria-pressed={mode === 'source'} onClick={() => setMode('source')}>Markdown</button></div>}
      {doc.editable && <><IconButton icon={Pencil} title="编辑 Markdown" disabled={busy} active={mode === 'source'} onClick={() => setMode('source')}/><IconButton icon={Save} title="保存 Markdown" disabled={!dirty || busy} onClick={save}/><IconButton icon={X} title="放弃修改" disabled={!dirty || busy} onClick={() => guard(() => { setDraft(doc.content); setHtml(doc.html); setError(''); })}/></>}
      <IconButton icon={RefreshCw} title="重新载入文档" disabled={busy || loading} onClick={() => guard(() => open(doc.id))}/><IconButton icon={Network} title="在导图中查看" onClick={() => openMap(doc.id)}/><IconButton icon={Download} title="下载文档" disabled={doc.availability !== 'local'} onClick={() => download(doc)}/>
    </div></header>
    {error && <p className="cs-error" role="alert">{error}</p>}
    {(dirty || busy) && <div className="cs-note-save-state" role="status">{busy ? '保存中…' : '未保存'}</div>}
    {!['local', 'receipt'].includes(doc.availability) ? <div className="cs-note-scroll"><div className="cs-document-unavailable"><File size={34}/><h3>{availability[doc.availability]}</h3>{doc.summary && <p>{displayText(doc.summary)}</p>}{doc.tasks.length > 0 && <dl><dt>关联任务</dt><dd>{displayText(doc.tasks.join(' · '))}</dd></dl>}</div></div>
      : doc.kind === 'markdown' && mode === 'source' ? <textarea className="cs-markdown-editor" aria-label="Markdown 正文" spellCheck={false} value={draft} disabled={busy || !doc.editable} onChange={e => editDraft(e.target.value)} onKeyDown={e => { if ((e.metaKey || e.ctrlKey) && e.key === 's') { e.preventDefault(); if (dirty && !busy) void save(); } }}/>
      : ['markdown', 'html', 'docx'].includes(doc.kind) ? <div className="cs-note-scroll"><article className="cs-document-body" dangerouslySetInnerHTML={{ __html: html }}/>{doc.warnings?.length > 0 && <details className="cs-doc-warnings"><summary>转换提示</summary>{doc.warnings.map((w, i) => <p key={i}>{w}</p>)}</details>}</div>
      : doc.kind === 'text' ? <div className="cs-note-scroll"><pre className={['txt', 'json'].includes(doc.extension) ? 'cs-document-text cs-document-wrap' : 'cs-document-text'}>{doc.extension === 'json' ? jsonPreview(doc.content) : doc.content}</pre></div>
      : doc.kind === 'image' ? <div className="cs-note-scroll cs-image-preview"><img src={fileUrl(doc)} alt={documentTitle(doc)}/></div>
      : doc.kind === 'pdf' ? <PdfPreview key={doc.id} url={fileUrl(doc)} download={() => download(doc)}/>
      : doc.kind === 'spreadsheet' ? <><div className="cs-sheet-bar"><select aria-label="文档工作表" value={sheet} onChange={e => setSheet(Number(e.target.value))}>{doc.sheets.map((s, i) => <option key={i} value={i}>{s.name}</option>)}</select>{(activeSheet?.truncated || doc.truncated) && <span className="cs-muted">部分内容 · 最多 12 张工作表、1000 行、60 列</span>}</div><div className="cs-note-scroll cs-sheet-preview"><table><tbody>{activeSheet?.rows.map((row, i) => <tr key={i}><th>{i + 1}</th>{row.map((cell, j) => <td key={j}>{cell}</td>)}</tr>)}</tbody></table></div></>
      : <div className="cs-empty"><File size={34}/><h3>该格式暂不支持在线预览</h3><Button icon={Download} onClick={() => download(doc)}>下载文档</Button></div>}
    </>}
    {adding && <AddDocument state={state} sourceId={sourceId} create={create} close={() => setAdding(false)} busy={busy}/>}
    {pending && <Modal title="保留当前修改？" close={() => setPending(null)}><div className="cs-modal-body"><p>当前 Markdown 有未保存的修改。</p><div className="cs-actions"><Button onClick={() => setPending(null)}>继续编辑</Button><Button onClick={() => { const action = pending; clearDraft(); setPending(null); action(); }}>放弃修改并继续</Button></div></div></Modal>}
  </section>;
}
