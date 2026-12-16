import React, { useState } from 'react';
import Icon, { IconButton } from '../Icon';
import Panel from '../Panel';
import PdfViewer from '../PdfViewer';
import { SECTIONS, Overview, Themes, Evidence, Entities, Relationships, Timeline, Governance } from '../sections';
import { pageDensity } from '../../lib/format';

/**
 * Results workspace: section rail · results content · source PDF panel.
 * Clicking any page reference opens (or moves) the PDF panel to that page.
 * The PDF panel can be docked beside the results, popped out, or maximised.
 */
export default function ResultsView({ doc, result, section, onSection, source, onSource }) {
  const [textScale, setTextScale] = useState(1);
  const [pdfMode, setPdfMode] = useState('docked');

  const open = sel => { onSource(sel); if (pdfMode === 'max') setPdfMode('docked'); };
  const props = { onOpen: open, activeLabel: source?.label };
  const content = {
    overview: <Overview result={result} onJump={onSection} />,
    themes: <Themes themes={result.themes} {...props} />,
    evidence: <Evidence evidence={result.evidence} themes={result.themes} {...props} />,
    entities: <Entities entities={result.entities} {...props} />,
    relations: <Relationships result={result} {...props} />,
    events: <Timeline events={result.events} {...props} />,
    governance: <Governance matrix={result.governance_matrix} {...props} />,
  }[section];

  const current = SECTIONS.find(s => s.id === section);
  const docked = source && pdfMode === 'docked';

  return (
    <div className={`results-view${docked ? ' has-pdf' : ''}`}>
      <nav className="section-rail" aria-label="Result sections">
        {SECTIONS.map(s => (
          <button
            key={s.id}
            type="button"
            className={`rail-item${section === s.id ? ' is-active' : ''}`}
            onClick={() => onSection(s.id)}
          >
            <Icon name={s.icon} size={15} />
            <span>{s.label}</span>
            {s.count && <em>{s.count(result)}</em>}
          </button>
        ))}
        <div className="rail-foot">
          <span className="micro-label">Text size</span>
          <div className="segmented small">
            <button type="button" onClick={() => setTextScale(s => Math.max(0.85, +(s - 0.1).toFixed(2)))} aria-label="Smaller text">A−</button>
            <button type="button" onClick={() => setTextScale(1)} aria-label="Reset text size">{Math.round(textScale * 100)}%</button>
            <button type="button" onClick={() => setTextScale(s => Math.min(1.4, +(s + 0.1).toFixed(2)))} aria-label="Larger text">A+</button>
          </div>
        </div>
      </nav>

      <div className="results-scroll" style={{ '--text-scale': textScale }}>
        <div className="results-inner">
          <header className="section-head">
            <h2>{current?.label}</h2>
            {!source && section !== 'overview' && (
              <button type="button" className="btn-quiet" onClick={() => open({ page: 1, label: '', text: '' })}>
                <Icon name="book" size={14} /> Show document
              </button>
            )}
          </header>
          {content}
        </div>
      </div>

      {source && (
        <Panel
          className="pdf-panel"
          title={`Page ${source.page}`}
          subtitle={source.label ? `Linked from ${source.label}` : doc ? 'Source document' : ''}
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
