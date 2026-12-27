import React, { useEffect, useMemo, useState } from 'react';
import { BookOpen, FileText, ChevronRight } from 'lucide-react';
import { Modal } from './ui.jsx';
import { draftGroups, jsonPreview } from './reading.mjs';

const errors = {
  forbidden: '尚未核实这份文稿的本地文件。可在「笔记」中关联已确认的副本。',
  unsupported: '这里可阅读 Markdown、TXT、JSON、CSV 和 TSV。其他格式请在「笔记」中查看。',
  unavailable: '文件已移走或暂时无法读取。',
  'too-large': '这份文稿超过 2 MB，暂不支持直接阅读。',
  encoding: '这份文稿无法按 UTF-8 文本读取。',
  invalid: '文稿格式不完整，或表格单行过长。',
  conflict: '文稿刚刚发生变化。请重新打开。'
};

function DraftBody({ row, api, sourceId }) {
  const [result, setResult] = useState(null);
  useEffect(() => {
    let active = true;
    const query = new URLSearchParams({ sourceId, id: row.id });
    api('document-reader?' + query).then(data => {
      if (active) setResult({ data });
    }, error => {
      if (active) setResult({ error: errors[error.code] || errors.unavailable });
    });
    return () => { active = false; };
  }, [api, sourceId, row.id]);
  if (!result) return <p role="status">正在读取文稿…</p>;
  if (result.error) return <p role="status">{result.error}</p>;
  const { extension, html, sheet, content } = result.data;
  if (!html && !sheet?.rows?.length && !content) return <p role="status">文稿为空</p>;
  if (sheet) return <div className="cs-sheet-preview">
    {sheet.truncated && <p role="status">仅显示前 1000 行、60 列以内的内容</p>}
    <table aria-label={row.title}><tbody>{sheet.rows.map((cells, i) =>
      <tr key={i}><th scope="row">{i + 1}</th>{cells.map((value, j) => <td key={j}>{value}</td>)}</tr>)}</tbody></table>
  </div>;
  if (html) return <article className="cs-document-body" dangerouslySetInnerHTML={{ __html: html }}/>;
  return <pre className={extension === 'json' ? 'cs-json' : 'cs-plain-text'}>{extension === 'json' ? jsonPreview(content) : content}</pre>;
}

export function DraftLinks({ api, state, sourceId, object }) {
  const { related, others } = useMemo(() => draftGroups(state, sourceId, object.id), [state, sourceId, object.id]);
  const [selected, select] = useState(null);
  const row = selected && [...related, ...others].find(r => r.id === selected);
  if (!related.length && !others.length) return null;
  const item = r => r.unavailable ? <div className="cs-draft-link" key={r.id}>
    <FileText size={17}/><span>{r.title}</span><small>{r.unavailable}</small>
  </div> : <button type="button" key={r.id} onClick={() => select(r.id)} className="cs-draft-link">
    {r.self ? <BookOpen size={17}/> : <FileText size={17}/>}
    <span>{r.self ? '阅读文稿' : r.title}</span>
    <small>{r.extension.toUpperCase()}</small><ChevronRight size={15}/>
  </button>;
  return <div className="cs-draft-links">
    {related.length > 0 && <>{!related[0].self && <h3>关联文稿</h3>}{related.slice(0, 3).map(item)}</>}
    {related.length > 3 && <details><summary>更多关联文稿 · {related.length - 3}</summary>{related.slice(3).map(item)}</details>}
    {others.length > 0 && <details><summary>会话文稿库 · {others.length}</summary>{others.map(item)}</details>}
    {row && <Modal title={row.title} close={() => select(null)} wide>
      <div className="cs-draft-body" tabIndex={0} role="region" aria-label="只读文稿">
        <div className="cs-draft-caption">只读 · 当前文件内容</div>
        <DraftBody key={row.id} row={row} api={api} sourceId={sourceId}/>
      </div>
    </Modal>}
  </div>;
}
