import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Document, Page, pdfjs } from 'react-pdf';
import 'react-pdf/dist/Page/TextLayer.css';
import 'react-pdf/dist/Page/AnnotationLayer.css';
import Icon, { IconButton } from './Icon';
import useSourceUrl from '../lib/useSourceUrl';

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
  documentId, fileName, totalPages, page, onPageChange, density, chrome, compact = false, highlight,
}) {
  const { url, loading, error } = useSourceUrl(documentId);
  const [loadedPages, setNumPages] = useState(0);
  const [zoom, setZoom] = useState(1);
  const [fit, setFit] = useState(true);
  const [rotation, setRotation] = useState(0);
  const [width, setWidth] = useState(600);
  const [pageInput, setPageInput] = useState(String(page || 1));
  const [loadError, setLoadError] = useState('');
  const scrollRef = useRef(null);
  const numPages = loadedPages || Number(totalPages) || 0;

  const current = Math.min(Math.max(1, Number(page) || 1), numPages || Number(page) || 1);

  useEffect(() => { setPageInput(String(current)); }, [current]);
  useEffect(() => { setNumPages(0); setLoadError(''); }, [documentId]);
  useEffect(() => { scrollRef.current?.scrollTo({ top: 0 }); }, [current]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return undefined;
    const ro = new ResizeObserver(([entry]) => setWidth(Math.max(240, entry.contentRect.width - 48)));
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

  const pageWidth = fit ? width : undefined;
  const scale = fit ? undefined : zoom;
  const zoomLabel = fit ? 'Fit' : `${Math.round(zoom * 100)}%`;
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
          <IconButton icon="fitWidth" label="Fit to width" active={fit} onClick={() => setFit(f => !f)} />
          {!compact && <IconButton icon="rotate" label="Rotate page" onClick={() => setRotation(r => (r + 90) % 360)} />}
          {url && !compact && (
            <a className="icon-btn" href={`${url}#page=${current}`} target="_blank" rel="noopener noreferrer" title="Open original in new tab" aria-label="Open original in new tab">
              <Icon name="external" />
            </a>
          )}
          {chrome}
        </div>
      </div>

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
            onLoadSuccess={({ numPages: n }) => setNumPages(n)}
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
                customTextRenderer={highlight ? makeHighlighter(highlight) : undefined}
                loading={<div className="pdf-page-skeleton" style={{ width: pageWidth || 600 * zoom }} />}
              />
            </div>
          </Document>
        )}
      </div>
    </div>
  );
}

// Highlight words from the selected quotation inside the PDF text layer.
const STOP = new Set('about above after again against because before being below between could during every their there these those through under until where which while would should other within without upon shall'.split(' '));
function makeHighlighter(text) {
  const words = new Set(
    String(text).toLowerCase().split(/[^a-z0-9]+/).filter(w => w.length > 4 && !STOP.has(w)).slice(0, 40)
  );
  return ({ str }) => str.replace(/[A-Za-z0-9]+/g, w => (words.has(w.toLowerCase()) ? `<mark>${w}</mark>` : w));
}
