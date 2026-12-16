import React, { useEffect, useMemo, useState } from 'react';
import Icon from '../Icon';
import PdfViewer from '../PdfViewer';
import { SECTIONS, StatusPill } from '../sections';
import { useResult, useRuns } from '../../lib/useResult';
import { docTitle, modelName, runDuration, shortDate, STATUS_META } from '../../lib/format';

/**
 * Side-by-side comparison of two documents, or two runs of one document.
 * Each side can show its extraction summary or the original PDF; a theme
 * alignment strip highlights where the two sides agree or differ.
 */
export default function CompareView({ docs, initial }) {
  const [a, setA] = useState({ documentId: initial.documentId, jobId: initial.jobId, mode: 'results', page: 1 });
  const [b, setB] = useState({ documentId: '', jobId: '', mode: 'results', page: 1 });
  const [syncPages, setSyncPages] = useState(false);
  const runsA = useRuns(a.documentId);
  const runsB = useRuns(b.documentId);
  const ra = useResult(a.documentId, a.jobId).result;
  const rb = useResult(b.documentId, b.jobId).result;

  // Default side B: another run of the same document, else the next document.
  useEffect(() => {
    if (b.documentId || !a.documentId || runsA.loading) return;
    const other = runsA.runs.find(r => r.job_id !== a.jobId);
    if (other) setB(s => ({ ...s, documentId: a.documentId, jobId: other.job_id }));
    else {
      const next = docs.find(d => d.document_id !== a.documentId);
      if (next) setB(s => ({ ...s, documentId: next.document_id }));
    }
  }, [a.documentId, a.jobId, b.documentId, runsA, docs]);

  // Pick newest run when a side's document changes and no run is chosen.
  useEffect(() => { if (a.documentId && !a.jobId && runsA.runs[0]) setA(s => ({ ...s, jobId: runsA.runs[0].job_id })); }, [runsA.runs, a.documentId, a.jobId]);
  useEffect(() => { if (b.documentId && !b.jobId && runsB.runs[0]) setB(s => ({ ...s, jobId: runsB.runs[0].job_id })); }, [runsB.runs, b.documentId, b.jobId]);

  const setPage = (side, p) => {
    if (syncPages) { setA(s => ({ ...s, page: p })); setB(s => ({ ...s, page: p })); }
    else (side === 'a' ? setA : setB)(s => ({ ...s, page: p }));
  };

  const alignment = useMemo(() => {
    if (!ra || !rb) return [];
    const map = {};
    (ra.themes || []).forEach(t => { map[t.theme_id] = { id: t.theme_id, name: t.theme_name, a: t.status }; });
    (rb.themes || []).forEach(t => { map[t.theme_id] = { ...(map[t.theme_id] || { id: t.theme_id, name: t.theme_name }), b: t.status }; });
    return Object.values(map).sort((x, y) => x.id.localeCompare(y.id));
  }, [ra, rb]);
  const agree = alignment.filter(t => t.a === t.b).length;

  return (
    <div className="compare-view">
      <div className="compare-bar">
        <div className="compare-bar-title">
          <strong>Compare</strong>
          <span>{alignment.length ? `${agree} of ${alignment.length} themes agree` : 'Choose two documents or two runs'}</span>
        </div>
        <label className="toggle">
          <input type="checkbox" checked={syncPages} onChange={e => setSyncPages(e.target.checked)} />
          <span>Sync PDF pages</span>
        </label>
        <button type="button" className="btn-quiet" onClick={() => { setA(b); setB(a); }}>
          <Icon name="swap" size={14} /> Swap sides
        </button>
      </div>

      {alignment.length > 0 && (
        <div className="alignment-strip" aria-label="Theme alignment">
          {alignment.map(t => (
            <div key={t.id} className={`align-cell${t.a === t.b ? ' agree' : ' differ'}`} title={`${t.id} ${t.name}\nA: ${STATUS_META[t.a]?.label || '—'} · B: ${STATUS_META[t.b]?.label || '—'}`}>
              <span className={`half tone-bg-${STATUS_META[t.a]?.tone || 'grey'}`} />
              <span className={`half tone-bg-${STATUS_META[t.b]?.tone || 'grey'}`} />
              <em>{t.id}</em>
            </div>
          ))}
        </div>
      )}

      <div className="compare-panes">
        <ComparePane side="A" docs={docs} state={a} setState={setA} runs={runsA.runs} result={ra} other={rb} onPage={p => setPage('a', p)} />
        <ComparePane side="B" docs={docs} state={b} setState={setB} runs={runsB.runs} result={rb} other={ra} onPage={p => setPage('b', p)} />
      </div>
    </div>
  );
}

function ComparePane({ side, docs, state, setState, runs, result, other, onPage }) {
  const doc = docs.find(d => d.document_id === state.documentId);
  const otherThemes = useMemo(() => Object.fromEntries((other?.themes || []).map(t => [t.theme_id, t.status])), [other]);
  return (
    <section className="compare-pane">
      <header className="compare-pane-head">
        <span className="side-badge">{side}</span>
        <select
          className="mini-select grow"
          value={state.documentId}
          onChange={e => setState(s => ({ ...s, documentId: e.target.value, jobId: '', page: 1 }))}
          aria-label={`Document for side ${side}`}
        >
          <option value="">Choose a document…</option>
          {docs.map(d => <option key={d.document_id} value={d.document_id}>{docTitle(d)}</option>)}
        </select>
        <select
          className="mini-select"
          value={state.jobId}
          onChange={e => setState(s => ({ ...s, jobId: e.target.value }))}
          aria-label={`Run for side ${side}`}
          disabled={!runs.length}
        >
          {!runs.length && <option value="">No runs</option>}
          {runs.map(r => <option key={r.job_id} value={r.job_id}>{modelName(r.model_id)} · {shortDate(r.completed_at)}{runDuration(r) ? ` · ${runDuration(r)}` : ''} · {r.evidence_count ?? 0} ev.</option>)}
        </select>
        <div className="segmented small">
          <button type="button" className={state.mode === 'results' ? 'is-active' : ''} onClick={() => setState(s => ({ ...s, mode: 'results' }))}>Results</button>
          <button type="button" className={state.mode === 'pdf' ? 'is-active' : ''} onClick={() => setState(s => ({ ...s, mode: 'pdf' }))}>PDF</button>
        </div>
      </header>
      <div className="compare-pane-body">
        {!doc && <p className="panel-note">Choose a document to compare.</p>}
        {doc && state.mode === 'pdf' && (
          <PdfViewer documentId={doc.document_id} fileName={doc.filename} totalPages={doc.total_pages} page={state.page} onPageChange={onPage} compact />
        )}
        {doc && state.mode === 'results' && !result && <p className="panel-note">{runs.length ? 'Loading run…' : 'This document has no extraction runs yet.'}</p>}
        {doc && state.mode === 'results' && result && (
          <div className="compare-summary">
            <div className="mini-stats">
              {SECTIONS.filter(s => s.count).map(s => (
                <div key={s.id}><b>{s.count(result)}</b><span>{s.label}</span></div>
              ))}
            </div>
            <div className="stack tight">
              {(result.themes || []).filter(t => t.status !== 'NOT_FOUND' || (otherThemes[t.theme_id] && otherThemes[t.theme_id] !== 'NOT_FOUND')).map(t => {
                const differs = other && otherThemes[t.theme_id] !== t.status;
                return (
                  <article key={t.theme_id} className={`compare-theme${differs ? ' differs' : ''}`}>
                    <div className="linked-row"><b>{t.theme_id}</b><span className="grow">{t.theme_name}</span><StatusPill status={t.status} /></div>
                    {t.summary && <p>{t.summary}</p>}
                    {t.page_refs?.length > 0 && (
                      <div className="chip-row">
                        {t.page_refs.slice(0, 6).map(p => (
                          <button key={p} type="button" className="page-chip" onClick={() => { setState(s => ({ ...s, mode: 'pdf' })); onPage(p); }}>
                            <Icon name="file" size={12} /> p.{p}
                          </button>
                        ))}
                      </div>
                    )}
                  </article>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </section>
  );
}

