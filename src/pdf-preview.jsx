import React, { useState, useEffect, useRef } from 'react';
import { ChevronLeft, ChevronRight, Minus, Plus, Download } from 'lucide-react';
import { getDocument, PDFWorker } from 'pdfjs-dist';
import { IconButton, Button } from './ui.jsx';

export function PdfPreview({ url, download }) {
  const canvas = useRef(null), renderTask = useRef(null);
  const [pdf, setPdf] = useState(null), [page, setPage] = useState(1), [zoom, setZoom] = useState(1), [error, setError] = useState(''), [loading, setLoading] = useState(true);
  useEffect(() => {
    let disposed = false, loadingTask, bridge, worker, workerUrl;
    const controller = new AbortController();
    const load = async () => {
      try {
        const response = await fetch(url, { credentials: 'same-origin', signal: controller.signal });
        if (!response.ok) throw new Error('PDF 文件读取失败');
        const data = new Uint8Array(await response.arrayBuffer());
        if (disposed) return;
        workerUrl = URL.createObjectURL(new Blob([__CS_PDF_WORKER__], { type: 'text/javascript' }));
        worker = new Worker(workerUrl, { type: 'module', name: 'secretary-pdf' });
        bridge = PDFWorker.create({ port: worker });
        loadingTask = getDocument({ data, worker: bridge, useWorkerFetch: false, enableXfa: false, isEvalSupported: false });
        const document = await loadingTask.promise;
        if (!disposed) { setPdf(document); setLoading(false); }
      } catch (e) { if (!disposed) { setError(`PDF 预览失败：${e.message}`); setLoading(false); } }
    };
    void load();
    return () => {
      disposed = true; controller.abort(); renderTask.current?.cancel();
      Promise.resolve(loadingTask?.destroy()).catch(() => {}).finally(() => { bridge?.destroy(); worker?.terminate(); if (workerUrl) URL.revokeObjectURL(workerUrl); });
    };
  }, [url]);
  useEffect(() => {
    if (!pdf) return;
    let cancelled = false;
    const render = async () => {
      try {
        const documentPage = await pdf.getPage(page);
        if (cancelled) return;
        if (renderTask.current) { renderTask.current.cancel(); await renderTask.current.promise.catch(() => {}); }
        if (cancelled) return;
        const viewport = documentPage.getViewport({ scale: zoom }), ratio = window.devicePixelRatio || 1;
        const target = canvas.current, context = target.getContext('2d');
        delete target.dataset.rendered;
        target.width = Math.ceil(viewport.width * ratio); target.height = Math.ceil(viewport.height * ratio);
        target.style.width = `${viewport.width}px`; target.style.height = `${viewport.height}px`;
        const task = documentPage.render({ canvasContext: context, viewport, transform: ratio === 1 ? undefined : [ratio, 0, 0, ratio, 0, 0] });
        renderTask.current = task; await task.promise;
        if (!cancelled) target.dataset.rendered = `${page}`;
      } catch (e) { if (!cancelled && e.name !== 'RenderingCancelledException') setError(`PDF 渲染失败：${e.message}`); }
    };
    void render();
    return () => { cancelled = true; renderTask.current?.cancel(); };
  }, [pdf, page, zoom]);
  return <div className="cs-pdf-preview"><div className="cs-pdf-tools"><IconButton icon={ChevronLeft} title="上一页" disabled={!pdf || page === 1} onClick={() => setPage(p => p - 1)}/><input aria-label="PDF 页码" type="number" min={1} max={pdf?.numPages || 1} value={page} disabled={!pdf} onChange={e => setPage(Math.max(1, Math.min(pdf.numPages, Number(e.target.value) || 1)))}/><span>/ {pdf?.numPages || '—'}</span><IconButton icon={ChevronRight} title="下一页" disabled={!pdf || page >= pdf.numPages} onClick={() => setPage(p => p + 1)}/><IconButton icon={Minus} title="缩小 PDF" disabled={!pdf || zoom <= .5} onClick={() => setZoom(z => Math.max(.5, z - .25))}/><span>{Math.round(zoom * 100)}%</span><IconButton icon={Plus} title="放大 PDF" disabled={!pdf || zoom >= 2} onClick={() => setZoom(z => Math.min(2, z + .25))}/></div><div className="cs-pdf-scroll">{loading && <p role="status">正在读取 PDF…</p>}{error && <div className="cs-error" role="alert">{error}<Button icon={Download} onClick={download}>下载文档</Button></div>}<canvas ref={canvas} aria-label="PDF 页面" hidden={!pdf || !!error}/></div></div>;
}
