import React, { useEffect, useMemo, useRef, useState } from 'react';
import Icon from '../Icon';
import PdfViewer from '../PdfViewer';
import { fetchReviews, saveReview } from '../../api';
import { useResult } from '../../lib/useResult';
import { docTitle, modelName, shortDate } from '../../lib/format';
import { ERROR_TYPES, RATINGS, pct } from '../../lib/metrics';

const SECTIONS = [
  { id: 'evidence', label: 'Evidence' },
  { id: 'events', label: 'Events' },
  { id: 'entities', label: 'Entities' },
  { id: 'relationships', label: 'Relationships' },
];
const VERDICTS = [
  { id: 'correct', label: 'Correct', tone: 'green' },
  { id: 'partial', label: 'Partly', tone: 'amber' },
  { id: 'wrong', label: 'Wrong', tone: 'red' },
];

/** Items of one section of a result, each with a stable review key. */
function itemsOf(result, section) {
  const list = result?.[section] || [];
  const names = Object.fromEntries((result?.theme_catalogue || []).map(t => [t.theme_id, t.theme_name]));
  return list.map((it, i) => {
    if (section === 'evidence') {
      return { key: `evidence:${it.evidence_id || i}`, page: it.page, title: it.statement, quote: it.quotation,
        tag: it.theme_id ? `${it.theme_id} ${names[it.theme_id] || ''}` : '' };
    }
    if (section === 'events') {
      return { key: `events:${it.event_id || i}`, page: it.page, title: it.date ? `${it.date}` : 'No date given',
        quote: it.description || it.quotation, tag: [it.location, ...(it.actors || [])].filter(Boolean).join(' · ') };
    }
    if (section === 'entities') {
      return { key: `entities:${i}`, page: it.page, title: it.name, quote: it.context, tag: it.type };
    }
    return { key: `relationships:${it.rel_id || i}`, page: it.page, title: `${it.subject} → ${it.action} → ${it.object}`,
      quote: it.quotation, tag: '' };
  });
}

/**
 * The historian's review screen: the PDF page on the left, the run's items on
 * the right. Each item is marked correct, partly correct or wrong; missed items
 * are added; four 1-5 ratings close the review. Model names stay hidden while
 * "Blind review" is on.
 */
export default function HumanReview({ docs, runs, target, onTarget, reviewer, onReviewer, onSaved }) {
  const [blind, setBlind] = useState(true);
  const [section, setSection] = useState('evidence');
  const [page, setPage] = useState(1);
  const [review, setReview] = useState({ items: {}, missing: [], ratings: {}, notes: '' });
  const [server, setServer] = useState({ loading: false, saved: null, error: '', others: [] });
  const [dirty, setDirty] = useState(false);
  const [onlyOpen, setOnlyOpen] = useState(false);
  const [draft, setDraft] = useState({ text: '', page: '' });
  const startedAt = useRef(Date.now());

  const docIds = useMemo(() => [...new Set(runs.map(r => r.document_id))], [runs]);
  const documentId = target?.documentId || docIds[0] || '';
  const docRuns = runs.filter(r => r.document_id === documentId);
  const jobId = target?.jobId && docRuns.some(r => r.job_id === target.jobId) ? target.jobId : docRuns[0]?.job_id || '';
  const run = docRuns.find(r => r.job_id === jobId);
  const doc = docs.find(d => d.document_id === documentId);
  const { result, loading } = useResult(documentId, jobId);

  // Load this reviewer's saved review for the run.
  useEffect(() => {
    if (!documentId || !jobId) return undefined;
    let live = true;
    setServer(s => ({ ...s, loading: true, error: '' }));
    fetchReviews(documentId, jobId, reviewer)
      .then(d => {
        if (!live) return;
        const mine = d.mine;
        setReview(mine ? { items: mine.items || {}, missing: mine.missing || [], ratings: mine.ratings || {}, notes: mine.notes || '' }
          : { items: {}, missing: [], ratings: {}, notes: '' });
        setServer({ loading: false, saved: mine?.metrics ? mine : null, error: '', others: (d.reviews || []).filter(r => r.reviewer !== mine?.reviewer) });
        setDirty(false);
        startedAt.current = Date.now();
      })
      .catch(e => live && setServer(s => ({ ...s, loading: false, error: e.message })));
    return () => { live = false; };
  }, [documentId, jobId, reviewer]);

  const items = useMemo(() => itemsOf(result, section), [result, section]);
  const shown = onlyOpen ? items.filter(it => !review.items[it.key]) : items;
  const counts = useMemo(() => Object.fromEntries(SECTIONS.map(s => {
    const all = itemsOf(result, s.id);
    return [s.id, { total: all.length, done: all.filter(it => review.items[it.key]).length }];
  })), [result, review.items]);
  const doneTotal = Object.values(counts).reduce((a, c) => a + c.done, 0);
  const allTotal = Object.values(counts).reduce((a, c) => a + c.total, 0);

  function mark(key, patch) {
    setReview(r => ({ ...r, items: { ...r.items, [key]: { verdict: 'correct', error: '', ...(r.items[key] || {}), ...patch } } }));
    setDirty(true);
  }
  function clear(key) {
    setReview(r => { const next = { ...r.items }; delete next[key]; return { ...r, items: next }; });
    setDirty(true);
  }
  function addMissing() {
    if (!draft.text.trim()) return;
    setReview(r => ({ ...r, missing: [...r.missing, { section, text: draft.text.trim(), page: Number(draft.page) || page }] }));
    setDraft({ text: '', page: '' });
    setDirty(true);
  }

  async function save() {
    if (!reviewer?.trim()) { setServer(s => ({ ...s, error: 'Enter your name before saving, so reviews from different people stay apart.' })); return; }
    setServer(s => ({ ...s, loading: true, error: '' }));
    try {
      const saved = await saveReview(documentId, jobId, {
        reviewer, blind, ...review, seconds_spent: Math.round((Date.now() - startedAt.current) / 1000),
      });
      setServer(s => ({ ...s, loading: false, saved }));
      setDirty(false);
      onSaved?.();
    } catch (e) { setServer(s => ({ ...s, loading: false, error: e.message })); }
  }

  if (!runs.length) {
    return <div className="eval-empty"><strong>No runs to review</strong><p>Run an extraction first, or turn off the 18-theme filter to see older runs.</p></div>;
  }

  const runName = r => (blind ? r.blind_label : `${r.model_label || modelName(r.model_id)} · ${shortDate(r.completed_at)}`);
  const m = server.saved?.metrics;

  return (
    <div className="review">
      <div className="review-bar">
        <label>Document
          <select value={documentId} onChange={e => onTarget({ documentId: e.target.value, jobId: '' })}>
            {docIds.map(id => {
              const d = docs.find(x => x.document_id === id);
              const name = d ? docTitle(d) : runs.find(r => r.document_id === id)?.doc_name || id;
              return <option key={id} value={id}>{name}</option>;
            })}
          </select>
        </label>
        <label>Run
          <select value={jobId} onChange={e => onTarget({ documentId, jobId: e.target.value })}>
            {docRuns.map(r => <option key={r.job_id} value={r.job_id}>{runName(r)}</option>)}
          </select>
        </label>
        <label>Your name
          <input value={reviewer || ''} onChange={e => onReviewer(e.target.value)} placeholder="e.g. Soumya" />
        </label>
        <label className="toggle" title="Hide which AI model made the run until you have reviewed it">
          <input type="checkbox" checked={blind} onChange={e => setBlind(e.target.checked)} />
          <span>Blind review</span>
        </label>
        <span className="grow" />
        <span className="muted small">{doneTotal} of {allTotal} items checked</span>
        <button type="button" className="btn-primary compact" onClick={save} disabled={server.loading || !jobId}>
          <Icon name="check" size={12} /> {dirty ? 'Save review' : 'Saved'}
        </button>
      </div>
      {server.error && <div className="eval-error">{server.error}</div>}

      <div className="review-body">
        <div className="review-pdf">
          {doc ? (
            <PdfViewer documentId={documentId} fileName={docTitle(doc)} totalPages={doc.total_pages} page={page} onPageChange={setPage} compact />
          ) : <div className="eval-empty"><p>The document is not in your library list, so its PDF can't be shown.</p></div>}
        </div>

        <div className="review-panel">
          <div className="segmented small review-sections">
            {SECTIONS.map(s => (
              <button key={s.id} type="button" className={section === s.id ? 'is-active' : ''} onClick={() => setSection(s.id)}>
                {s.label} <em>{counts[s.id]?.done || 0}/{counts[s.id]?.total || 0}</em>
              </button>
            ))}
          </div>
          <label className="toggle small-toggle">
            <input type="checkbox" checked={onlyOpen} onChange={e => setOnlyOpen(e.target.checked)} />
            <span>Show only items not yet checked</span>
          </label>

          {loading && <div className="eval-loading">Loading the run…</div>}
          {!loading && !shown.length && <p className="muted small">Nothing in this section{onlyOpen ? ' left to check' : ''}.</p>}
          <ol className="review-items">
            {shown.map(it => {
              const v = review.items[it.key];
              return (
                <li key={it.key} className={`review-item${v ? ` is-${v.verdict}` : ''}`}>
                  <div className="review-item-head">
                    <button type="button" className="page-jump" onClick={() => setPage(Number(it.page) || 1)} title="Show this page">p. {it.page || '?'}</button>
                    {it.tag && <span className="review-tag">{it.tag}</span>}
                  </div>
                  <p className="review-title">{it.title}</p>
                  {it.quote && <blockquote>{it.quote}</blockquote>}
                  <div className="verdicts">
                    {VERDICTS.map(x => (
                      <button key={x.id} type="button" className={`verdict tone-${x.tone}${v?.verdict === x.id ? ' is-on' : ''}`}
                        onClick={() => (v?.verdict === x.id ? clear(it.key) : mark(it.key, { verdict: x.id, error: x.id === 'correct' ? '' : v?.error || '' }))}>
                        {x.label}
                      </button>
                    ))}
                    {v && v.verdict !== 'correct' && (
                      <select value={v.error || ''} onChange={e => mark(it.key, { error: e.target.value })} aria-label="What is wrong">
                        <option value="">What is wrong?</option>
                        {ERROR_TYPES.map(e => <option key={e.id} value={e.id}>{e.label}</option>)}
                      </select>
                    )}
                  </div>
                </li>
              );
            })}
          </ol>

          <div className="review-missing">
            <h4>Missed by the model</h4>
            <p className="muted small">Add {SECTIONS.find(s => s.id === section).label.toLowerCase()} the model should have found. These count against recall.</p>
            {review.missing.filter(x => x.section === section).map((x, i) => (
              <div key={i} className="missing-row">
                <span>p. {x.page || '?'}</span><span className="grow">{x.text}</span>
                <button type="button" className="link" onClick={() => { setReview(r => ({ ...r, missing: r.missing.filter(y => y !== x) })); setDirty(true); }}>Remove</button>
              </div>
            ))}
            <div className="missing-add">
              <input value={draft.text} onChange={e => setDraft(d => ({ ...d, text: e.target.value }))} placeholder="What was missed, ideally with the quotation" />
              <input className="page-input" value={draft.page} onChange={e => setDraft(d => ({ ...d, page: e.target.value.replace(/\D/g, '') }))} placeholder={`p. ${page}`} />
              <button type="button" className="btn-quiet" onClick={addMissing}><Icon name="plus" size={12} /> Add</button>
            </div>
          </div>

          <div className="review-ratings">
            <h4>Overall ratings for this run</h4>
            {RATINGS.map(r => (
              <div key={r.id} className="rating-row">
                <span className="grow"><strong>{r.label}</strong><small>{r.hint}</small></span>
                <span className="stars">
                  {[1, 2, 3, 4, 5].map(n => (
                    <button key={n} type="button" className={review.ratings[r.id] === n ? 'is-on' : ''}
                      onClick={() => { setReview(x => ({ ...x, ratings: { ...x.ratings, [r.id]: n } })); setDirty(true); }}
                      aria-label={`${r.label} ${n} of 5`}>{n}</button>
                  ))}
                </span>
              </div>
            ))}
            <textarea value={review.notes} onChange={e => { setReview(x => ({ ...x, notes: e.target.value })); setDirty(true); }} placeholder="Notes for the research team (optional)" rows={3} />
          </div>

          {m && (
            <div className="review-score">
              <h4>Your scores for this run{blind && run ? '' : run ? ` (${run.model_label || modelName(run.model_id)})` : ''}</h4>
              <div className="score-grid">
                <div><span>Precision</span><strong>{pct(m.precision)}</strong></div>
                <div><span>Recall</span><strong>{pct(m.recall)}</strong></div>
                <div><span>F1</span><strong>{pct(m.f1)}</strong></div>
                <div><span>Chronology</span><strong>{pct(m.chronology_accuracy)}</strong></div>
                <div><span>Unsupported</span><strong>{pct(m.hallucination_rate)}</strong></div>
                <div><span>Checked</span><strong>{pct(m.coverage)}</strong></div>
              </div>
              {blind && run && <p className="muted small">This run was made by <button type="button" className="link" onClick={() => setBlind(false)}>reveal the model</button>.</p>}
            </div>
          )}
          {server.others.length > 0 && (
            <p className="muted small">Also reviewed by {server.others.map(o => o.reviewer).join(', ')}.</p>
          )}
        </div>
      </div>
    </div>
  );
}
