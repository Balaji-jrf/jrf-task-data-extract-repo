import React, { useMemo, useState } from 'react';
import Icon, { IconButton } from '../Icon';
import Panel from '../Panel';
import PdfViewer from '../PdfViewer';
import { StatusPill } from '../sections';
import { itemsOnPage, pageDensity } from '../../lib/format';

/**
 * Reader: the original PDF at full size with a linked "On this page" panel
 * listing every extracted item that cites the page currently shown.
 */
export default function ReaderView({ doc, result, page, onPage }) {
  const [panelMode, setPanelMode] = useState('docked');
  const [panelOpen, setPanelOpen] = useState(true);
  const [highlight, setHighlight] = useState('');
  const density = useMemo(() => (result ? pageDensity(result) : null), [result]);
  const linked = useMemo(() => itemsOnPage(result, page), [result, page]);
  const pagesWithItems = useMemo(() => Object.keys(density || {}).map(Number).sort((a, b) => a - b), [density]);

  const nextLinked = dir => {
    const list = dir > 0 ? pagesWithItems.filter(p => p > page) : pagesWithItems.filter(p => p < page).reverse();
    if (list.length) onPage(list[0]);
  };

  return (
    <div className={`reader-view${panelOpen && panelMode === 'docked' ? ' has-panel' : ''}`}>
      <div className="reader-main">
        <PdfViewer
          documentId={doc.document_id}
          fileName={doc.filename} totalPages={doc.total_pages}
          page={page}
          onPageChange={p => { onPage(p); setHighlight(''); }}
          density={density}
          highlight={highlight}
          chrome={!panelOpen && result && (
            <button type="button" className="btn-quiet" onClick={() => setPanelOpen(true)}>
              <Icon name="sparkle" size={14} /> {linked.total} linked
            </button>
          )}
        />
      </div>

      {panelOpen && (
        <Panel
          className="linked-panel"
          title="On this page"
          subtitle={result ? `${linked.total} extracted item${linked.total === 1 ? '' : 's'} cite page ${page}` : 'No extraction run selected'}
          mode={panelMode}
          onModeChange={setPanelMode}
          onClose={() => setPanelOpen(false)}
          actions={result && pagesWithItems.length > 0 && (
            <>
              <IconButton icon="chevLeft" label="Previous page with results" onClick={() => nextLinked(-1)} />
              <IconButton icon="chevRight" label="Next page with results" onClick={() => nextLinked(1)} />
            </>
          )}
        >
          {!result && <p className="panel-note">Run an extraction on this document to link results to its pages.</p>}
          {result && linked.total === 0 && (
            <div className="panel-note">
              Nothing was extracted from page {page}.
              {pagesWithItems.length > 0 && (
                <button type="button" className="ghost-link" onClick={() => nextLinked(1)}>Jump to the next page with results →</button>
              )}
            </div>
          )}
          {result && linked.total > 0 && (
            <div className="linked-list">
              <Group title="Themes" items={linked.themes} render={t => (
                <><div className="linked-row"><b>{t.theme_id}</b> {t.theme_name} <StatusPill status={t.status} /></div>
                  {t.summary && <p>{t.summary}</p>}</>
              )} onPick={t => setHighlight(t.summary)} />
              <Group title="Evidence" items={linked.evidence} render={e => (
                <><p className="strong">{e.statement}</p>{e.quotation && <blockquote className="quote">“{e.quotation}”</blockquote>}</>
              )} onPick={e => setHighlight(e.quotation || e.statement)} />
              <Group title="Events" items={linked.events} render={e => (
                <><div className="linked-row"><b>{e.date && !/not specified/i.test(e.date) ? e.date : 'Undated'}</b></div><p>{e.description}</p></>
              )} onPick={e => setHighlight(e.quotation || e.description)} />
              <Group title="Relationships" items={linked.relationships} render={r => (
                <p><b>{r.subject}</b> <span className="rel-action">{r.action}</span> {r.object}</p>
              )} onPick={r => setHighlight(r.quotation)} />
              <Group title="Governance" items={linked.governance} render={g => (
                <><div className="linked-row"><span className="pill tone-ink">{g.resource}</span> {g.actor}</div><p>{g.arrangement}</p></>
              )} onPick={g => setHighlight(g.arrangement)} />
              <Group title="Entities" items={linked.entities} chips render={e => (
                <span>{e.name}</span>
              )} onPick={e => setHighlight(e.name)} />
            </div>
          )}
        </Panel>
      )}
    </div>
  );
}

function Group({ title, items, render, onPick, chips }) {
  const [open, setOpen] = useState(true);
  if (!items?.length) return null;
  return (
    <section className="linked-group">
      <button type="button" className="linked-group-head" onClick={() => setOpen(o => !o)} aria-expanded={open}>
        <Icon name="chevDown" size={13} className={`chev${open ? ' is-open' : ''}`} />
        {title}<em>{items.length}</em>
      </button>
      {open && (
        <div className={chips ? 'chip-row wrap' : 'stack tight'}>
          {items.map((it, i) => (
            <button key={i} type="button" className={chips ? 'filter-chip' : 'linked-item'} onClick={() => onPick(it)} title="Highlight matching words on the page">
              {render(it)}
            </button>
          ))}
        </div>
      )}
    </section>
  );
}

