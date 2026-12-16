import React, { useState } from 'react';
import Icon, { IconButton } from '../Icon';
import Panel from '../Panel';
import PdfViewer from '../PdfViewer';
import RunsPanel from '../RunsPanel';
import { SECTIONS, Overview, Themes, Evidence, Entities, Relationships, Timeline, Governance } from '../sections';
import { modelName, pageDensity, runDuration, shortDate } from '../../lib/format';

/**
 * Results workspace: section rail + runs · results content · source PDF panel.
 * Clicking any page reference opens (or moves) the PDF panel to that page.
 * The PDF panel can be docked beside the results, popped out, or maximised.
 */
export default function ResultsView({ doc, runs, runsLoading, run, jobId, onRun, onNewRun, result, loading, error, section, onSection, source, onSource }) {
  const [pdfMode, setPdfMode] = useState('docked');
  const [railOpen, setRailOpen] = useState(false);

  const open = sel => { onSource(sel); if (pdfMode === 'max') setPdfMode('docked'); };
  const props = { onOpen: open, activeLabel: source?.label, result };
  const content = result && {
    overview: <Overview result={result} run={run} onJump={onSection} />,
    themes: <Themes themes={result.themes} {...props} />,
    evidence: <Evidence evidence={result.evidence} themes={result.themes} {...props} />,
    entities: <Entities entities={result.entities} {...props} />,
    relations: <Relationships {...props} />,
    events: <Timeline events={result.events} {...props} />,
    governance: <Governance matrix={result.governance_matrix} {...props} />,
  }[section];

  const current = SECTIONS.find(s => s.id === section);
  const docked = source && pdfMode === 'docked';
  const pick = id => { onSection(id); setRailOpen(false); };

  return (
    <div className={`results-view${docked ? ' has-pdf' : ''}${railOpen ? ' rail-open' : ''}`}>
      <aside className="section-rail" aria-label="Result sections and runs">
        <nav className="rail-sections">
          {SECTIONS.map(s => (
            <button key={s.id} type="button" className={`rail-item${section === s.id ? ' is-active' : ''}`} onClick={() => pick(s.id)} disabled={!result}>
              <Icon name={s.icon} size={15} />
              <span>{s.label}</span>
              {s.count && result && <em>{s.count(result)}</em>}
            </button>
          ))}
        </nav>
        <RunsPanel runs={runs} loading={runsLoading} jobId={jobId} onSelect={id => { onRun(id); setRailOpen(false); }} onNew={onNewRun} />
      </aside>

      <div className="results-scroll">
        <div className="results-inner">
          <header className="section-head">
            <button type="button" className="rail-toggle btn-quiet" onClick={() => setRailOpen(o => !o)} aria-expanded={railOpen}>
              <Icon name="list" size={14} /> {current?.label}
            </button>
            <h2>{current?.label}</h2>
            {run && (
              <span className="run-badge" title={`Run ${run.job_id}`}>
                <Icon name="sparkle" size={12} /> {modelName(run.model_id)} · {shortDate(run.completed_at)}{runDuration(run) ? ` · ${runDuration(run)}` : ''}
              </span>
            )}
            <span className="spacer" />
            {!source && result && section !== 'overview' && (
              <button type="button" className="btn-quiet" onClick={() => open({ page: 1, label: '', text: '' })}>
                <Icon name="book" size={14} /> Show document
              </button>
            )}
          </header>
          {loading && <div className="center-state"><span className="spinner" /> Loading extraction…</div>}
          {error && <div className="center-state error">{error}</div>}
          {content}
        </div>
      </div>

      {source && (
        <Panel
          className="pdf-panel"
          title={`Page ${source.page}`}
          subtitle={source.label ? `Linked from ${source.label}` : 'Source document'}
          mode={pdfMode}
          onModeChange={setPdfMode}
          onClose={() => { onSource(null); setPdfMode('docked'); }}
        >
          {source.text && (
            <div className="source-context"><Icon name="quote" size={13} /><p>{source.text}</p></div>
          )}
          <PdfViewer
            documentId={doc.document_id}
            fileName={doc.filename} totalPages={doc.total_pages}
            page={source.page}
            onPageChange={p => onSource({ ...source, page: p })}
            density={pageDensity(result)}
            highlight={source.text}
            compact
          />
        </Panel>
      )}
      {source && pdfMode !== 'docked' && (
        <IconButton icon="popIn" label="Dock document panel" className="dock-hint" onClick={() => setPdfMode('docked')} />
      )}
    </div>
  );
}
