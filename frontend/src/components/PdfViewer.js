import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Document, Page, pdfjs } from 'react-pdf';
import 'react-pdf/dist/Page/TextLayer.css';
import 'react-pdf/dist/Page/AnnotationLayer.css';
import Icon, { IconButton } from './Icon';
import useSourceUrl from '../lib/useSourceUrl';
import { fetchPageText } from '../api';

// Fetch only the byte ranges of the pages being viewed (needs S3 CORS to expose
// Accept-Ranges / Content-Range / Content-Length), instead of the whole file first.
const PDF_OPTIONS = { disableAutoFetch: true, disableStream: true, rangeChunkSize: 256 * 1024 };

// Worker is copied into /public at install time (see package.json "postinstall"),
// so it is served from the app's own origin with a JS MIME type.
pdfjs.GlobalWorkerOptions.workerSrc = `${process.env.PUBLIC_URL || ''}/pdf.worker.min.js`;

const ZOOM_STEPS = [0.5, 0.67, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3];

/**
 * Interactive PDF viewer: page navigation, zoom, fit-to-width, rotate.
 * Controlled page (page / onPageChange) so results can drive it.
 *
 * `chrome` slot renders extra buttons (pop-out etc.) on the right of the toolbar.
 */
export default function PdfViewer({
  documentId, fileName, totalPages, page, onPageChange, density, chrome, compact = false, highlight, fitDefault = 'width',
}) {
  const { url, loading, error } = useSourceUrl(documentId);
  const [loadedPages, setNumPages] = useState(0);
  const [zoom, setZoom] = useState(1);
  const [fit, setFit] = useState(true);          // fit the page to the panel
  const [fitMode, setFitMode] = useState(fitDefault); // 'width' or 'page' (whole page visible)
  const [box, setBox] = useState({ w: 600, h: 800 });
  const [aspect, setAspect] = useState(0.72);       // page width / height
  const [query, setQuery] = useState('');
  const [search, setSearch] = useState({ term: '', hits: [], busy: false, done: false });
  const pdfRef = useRef(null);
  const textCache = useRef({});
  const [rotation, setRotation] = useState(0);
  const [width, setWidth] = useState(600);
  const [pageInput, setPageInput] = useState(String(page || 1));
  const [loadError, setLoadError] = useState('');
  const scrollRef = useRef(null);
  const numPages = loadedPages || Number(totalPages) || 0;

  const current = Math.min(Math.max(1, Number(page) || 1), numPages || Number(page) || 1);

  useEffect(() => { setPageInput(String(current)); }, [current]);
  useEffect(() => {
    setNumPages(0); setLoadError(''); pdfRef.current = null; textCache.current = {};
    setQuery(''); setSearch({ term: '', hits: [], busy: false, done: false });
  }, [documentId]);

  // Search the OCR text of every page (scanned PDFs have no text layer of their own);
  // fall back to the PDF's own text when the OCR text cannot be loaded.
  async function pageTexts() {
    try {
      const pages = await fetchPageText(documentId);
      if (pages.length) return pages.map(p => ({ page: p.page, text: p.text || '' }));
    } catch { /* fall back below */ }
    const pdf = pdfRef.current;
    if (!pdf) return [];
    const out = [];
    for (let n = 1; n <= pdf.numPages; n++) {
      if (textCache.current[n] === undefined) {
        try {
          const content = await (await pdf.getPage(n)).getTextContent();
          textCache.current[n] = content.items.map(i => i.str).join(' ');
        } catch { textCache.current[n] = ''; }
      }
      out.push({ page: n, text: textCache.current[n] });
    }
    return out;
  }

  async function runSearch(e) {
    e?.preventDefault();
    const term = query.trim().toLowerCase();
    if (!term) { setSearch({ term: '', hits: [], busy: false, done: false }); return; }
    setSearch({ term, hits: [], busy: true, done: false });
    const hits = [];
    for (const { page, text } of await pageTexts()) {
      // Join words the OCR split at a line end ("Com- merce" -> "Commerce").
      const flat = text.replace(/(\p{L})-\s+(\p{Ll})/gu, '$1$2').replace(/\s+/g, ' ');
      const lower = flat.toLowerCase();
      let count = 0; let first = -1; let at = lower.indexOf(term);
      while (at >= 0) { if (first < 0) first = at; count++; at = lower.indexOf(term, at + term.length); }
      if (count) {
        const start = Math.max(0, first - 50);
        hits.push({ page, count, before: (start > 0 ? '…' : '') + flat.slice(start, first),
                    match: flat.slice(first, first + term.length),
                    after: flat.slice(first + term.length, first + term.length + 70) + '…' });
      }
    }
    hits.sort((x, y) => x.page - y.page);
    setSearch({ term, hits, busy: false, done: true, open: true });
    if (hits.length && !hits.some(h => h.page === current)) onPageChange?.(hits[0].page);
  }
  function stepHit(dir) {
    const { hits } = search;
    if (!hits.length) return;
    const i = hits.findIndex(h => h.page === current);
    const next = i < 0 ? (dir > 0 ? hits.find(h => h.page > current) || hits[0] : [...hits].reverse().find(h => h.page < current) || hits[hits.length - 1])
      : hits[(i + dir + hits.length) % hits.length];
    onPageChange?.(next.page);
  }
  useEffect(() => { scrollRef.current?.scrollTo({ top: 0 }); }, [current]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return undefined;
    const ro = new ResizeObserver(([entry]) => {
      // contentRect already excludes the scroll area's padding and its scroll bar gutter.
      const w = Math.max(240, Math.floor(entry.contentRect.width) - 2);
      setWidth(w);
      setBox({ w, h: Math.max(200, Math.floor(entry.contentRect.height) - 2) });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const go = useCallback(p => {
    const n = Math.min(Math.max(1, p), numPages || p);
    onPageChange?.(n);
  }, [numPages, onPageChange]);

  const zoomBy = dir => {
    setFit(false);
    setZoom(z => {
      const i = ZOOM_STEPS.findIndex(s => s >= z - 0.001);
      const next = ZOOM_STEPS[Math.min(ZOOM_STEPS.length - 1, Math.max(0, i + dir))];
      return next;
    });
  };

  // Keyboard: ← → page, + − zoom (only while the viewer has focus).
  function onKeyDown(e) {
    if (e.target.tagName === 'INPUT') return;
    if (e.key === 'ArrowRight' || e.key === 'PageDown') { e.preventDefault(); go(current + 1); }
    if (e.key === 'ArrowLeft' || e.key === 'PageUp') { e.preventDefault(); go(current - 1); }
    if (e.key === '+' || e.key === '=') { e.preventDefault(); zoomBy(1); }
    if (e.key === '-') { e.preventDefault(); zoomBy(-1); }
  }

  const fitPageWidth = Math.max(200, Math.min(box.w, box.h * (rotation % 180 ? 1 / aspect : aspect)));
  const pageWidth = fit ? (fitMode === 'page' ? fitPageWidth : width) : undefined;
  const scale = fit ? undefined : zoom;
  const zoomLabel = fit ? (fitMode === 'page' ? 'Page' : 'Width') : `${Math.round(zoom * 100)}%`;
  const hitIndex = search.hits.findIndex(h => h.page === current);
  const maxDensity = density ? Math.max(1, ...Object.values(density)) : 1;

  return (
    <div className={`pdf-viewer${compact ? ' is-compact' : ''}`} tabIndex={0} onKeyDown={onKeyDown} aria-label="PDF viewer">
      <div className="pdf-toolbar">
        <div className="pdf-toolbar-group">
          <IconButton icon="first" label="First page" onClick={() => go(1)} disabled={current <= 1} />
          <IconButton icon="chevLeft" label="Previous page" onClick={() => go(current - 1)} disabled={current <= 1} />
          <form
            className="pdf-page-form"
            onSubmit={e => { e.preventDefault(); const n = parseInt(pageInput, 10); if (n) go(n); }}
          >
            <input
              aria-label="Page number"
              value={pageInput}
              onChange={e => setPageInput(e.target.value.replace(/[^0-9]/g, ''))}
              onBlur={() => { const n = parseInt(pageInput, 10); if (n && n !== current) go(n); else setPageInput(String(current)); }}
            />
            <span>/ {numPages || '–'}</span>
          </form>
          <IconButton icon="chevRight" label="Next page" onClick={() => go(current + 1)} disabled={!!numPages && current >= numPages} />
          <IconButton icon="last" label="Last page" onClick={() => go(numPages)} disabled={!numPages || current >= numPages} />
        </div>
        <div className="pdf-toolbar-group">
          <IconButton icon="zoomOut" label="Zoom out" onClick={() => zoomBy(-1)} />
          <button type="button" className="zoom-readout" onClick={() => { setFit(false); setZoom(1); }} title="Reset to 100%">{zoomLabel}</button>
          <IconButton icon="zoomIn" label="Zoom in" onClick={() => zoomBy(1)} />
          <IconButton icon="fitWidth" label="Fit to width" active={fit && fitMode === 'width'} onClick={() => { setFit(true); setFitMode('width'); }} />
          <IconButton icon="fitPage" label="Show whole page" active={fit && fitMode === 'page'} onClick={() => { setFit(true); setFitMode('page'); }} />
          {!compact && <IconButton icon="rotate" label="Rotate page" onClick={() => setRotation(r => (r + 90) % 360)} />}
          {url && !compact && (
            <a className="icon-btn" href={`${url}#page=${current}`} target="_blank" rel="noopener noreferrer" title="Open original in new tab" aria-label="Open original in new tab">
              <Icon name="external" />
            </a>
          )}
          {chrome}
        </div>
      </div>

      {!loadError && url && (
        <form className="pdf-search" onSubmit={runSearch} role="search">
          <Icon name="search" size={13} />
          <input value={query} onChange={e => setQuery(e.target.value)} placeholder="Search in this document" aria-label="Search in this document" />
          {search.busy && <span className="pdf-search-note">Searching…</span>}
          {!search.busy && search.done && (
            <span className="pdf-search-note">
              {search.hits.length
                ? `${hitIndex >= 0 ? `${hitIndex + 1} of ` : ''}${search.hits.length} page${search.hits.length > 1 ? 's' : ''}${hitIndex >= 0 ? ` · ${search.hits[hitIndex].count} here` : ''}`
                : 'Not found'}
            </span>
          )}
          <IconButton icon="chevLeft" label="Previous match" size={14} onClick={() => stepHit(-1)} disabled={!search.hits.length} />
          <IconButton icon="chevRight" label="Next match" size={14} onClick={() => stepHit(1)} disabled={!search.hits.length} />
          {search.done && search.hits.length > 0 && <IconButton icon="list" label={search.open ? 'Hide matches' : 'Show matches'} size={14} active={search.open} onClick={() => setSearch(s => ({ ...s, open: !s.open }))} />}
          {(query || search.done) && <IconButton icon="close" label="Clear search" size={14} onClick={() => { setQuery(''); setSearch({ term: '', hits: [], busy: false, done: false }); }} />}
        </form>
      )}
      {search.open && search.hits.length > 0 && (
        <div className="pdf-search-hits">
          {search.hits.map(h => (
            <button key={h.page} type="button" className={`pdf-search-hit${h.page === current ? ' is-current' : ''}`}
              onClick={() => { onPageChange?.(h.page); setSearch(s => ({ ...s, open: false })); }}>
              <span className="pdf-search-page">p. {h.page}{h.count > 1 ? ` ·${h.count}` : ''}</span>
              <span className="pdf-search-snip">{h.before}<mark>{h.match}</mark>{h.after}</span>
            </button>
          ))}
        </div>
      )}

      {density && numPages > 0 && (
        <div className="page-strip" aria-label="Pages with extracted results">
          {Array.from({ length: numPages }, (_, i) => {
            const n = i + 1;
            const c = density[n] || 0;
            return (
              <button
                key={n}
                type="button"
                className={`page-strip-cell${n === current ? ' is-current' : ''}${c ? ' has-items' : ''}`}
                style={c ? { '--d': 0.25 + 0.75 * (c / maxDensity) } : undefined}
                onClick={() => go(n)}
                title={`Page ${n}${c ? ` · ${c} linked result${c === 1 ? '' : 's'}` : ''}`}
                aria-label={`Go to page ${n}`}
              />
            );
          })}
        </div>
      )}

      <div className="pdf-scroll" ref={scrollRef}>
        {loading && <div className="pdf-message"><span className="spinner" /> Fetching document…</div>}
        {error && <div className="pdf-message is-error">{error}</div>}
        {url && loadError && (
          // pdf.js needs S3 CORS for this origin; fall back to the browser's own viewer.
          <iframe
            key={`${current}-${fit ? 'fit' : zoom}`}
            className="pdf-native"
            title={`${fileName || 'Document'} page ${current}`}
            src={`${url}#page=${current}&zoom=${fit ? 'page-width' : Math.round(zoom * 100)}`}
          />
        )}
        {url && !loadError && (
          <Document
            key={url}
            file={url}
            options={PDF_OPTIONS}
            onLoadSuccess={pdf => { pdfRef.current = pdf; setNumPages(pdf.numPages); }}
            onLoadError={e => setLoadError(e.message || 'load failed')}
            loading={<div className="pdf-message"><span className="spinner" /> Loading {fileName || 'PDF'}…</div>}
            error={null}
          >
            <div className="pdf-page-frame">
              <Page
                pageNumber={current}
                width={pageWidth}
                scale={scale}
                rotate={rotation}
                renderAnnotationLayer={false}
                onLoadSuccess={pg => { if (pg.originalWidth && pg.originalHeight) setAspect(pg.originalWidth / pg.originalHeight); }}
                customTextRenderer={search.term ? makeTermHighlighter(search.term) : highlight ? makeHighlighter(highlight) : undefined}
                loading={<div className="pdf-page-skeleton" style={{ width: pageWidth || 600 * zoom }} />}
              />
            </div>
          </Document>
        )}
      </div>
    </div>
  );
}

// Highlight every occurrence of a search term inside the PDF text layer.
function makeTermHighlighter(term) {
  const safe = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`(${safe})`, 'gi');
  return ({ str }) => str.replace(re, '<mark class="is-search">$1</mark>');
}

// Highlight words from the selected quotation inside the PDF text layer.
const STOP = new Set('about above after again against because before being below between could during every their there these those through under until where which while would should other within without upon shall'.split(' '));
function makeHighlighter(text) {
  const words = new Set(
    String(text).toLowerCase().split(/[^a-z0-9]+/).filter(w => w.length > 4 && !STOP.has(w)).slice(0, 40)
  );
  return ({ str }) => str.replace(/[A-Za-z0-9]+/g, w => (words.has(w.toLowerCase()) ? `<mark>${w}</mark>` : w));
}
