import React, { useCallback, useEffect, useMemo, useState } from 'react';
import Icon from '../Icon';
import HumanReview from './HumanReview';
import { fetchEvaluation, startJudge } from '../../api';
import { docTitle, modelName, shortDate } from '../../lib/format';
import { GROUPS, METRIC, METRICS, mean, pct, secs, usd } from '../../lib/metrics';
import './Evaluation.css';

const TABS = [
  { id: 'results', label: 'Automated results', icon: 'grid' },
  { id: 'human', label: 'Human review', icon: 'users' },
  { id: 'guide', label: 'What the metrics mean', icon: 'book' },
];

/**
 * Evaluation: automated metrics per model and per run, the historian's review
 * screen, and a plain-language guide to every number. With a documentId it is
 * scoped to that document; without one it covers every document.
 */
export default function EvaluationView({ docs, documentId, reviewer, onReviewer }) {
  const [tab, setTab] = useState('results');
  const [data, setData] = useState(null);
  const [state, setState] = useState({ loading: true, error: '' });
  const [scope, setScope] = useState(documentId || 'all');
  const [onlyFinal, setOnlyFinal] = useState(true);
  const [reviewTarget, setReviewTarget] = useState(null);

  useEffect(() => { setScope(documentId || 'all'); }, [documentId]);

  const load = useCallback(() => {
    setState(s => ({ ...s, loading: true, error: '' }));
    fetchEvaluation(scope === 'all' ? '' : scope)
      .then(d => { setData(d); setState({ loading: false, error: '' }); })
      .catch(e => setState({ loading: false, error: e.message }));
  }, [scope]);
  useEffect(load, [load]);

  // While an AI check is running, refresh every 8 s.
  const running = (data?.runs || []).some(r => r.judge?.status === 'running');
  useEffect(() => {
    if (!running) return undefined;
    const t = setTimeout(load, 8000);
    return () => clearTimeout(t);
  }, [running, data, load]);

  const runs = useMemo(() => (data?.runs || []).filter(r => !onlyFinal || r.theme_count === 18), [data, onlyFinal]);
  const hiddenOld = (data?.runs || []).length - runs.length;

  async function runJudge(run) {
    try {
      await startJudge(run.document_id, run.job_id);
      setData(d => ({ ...d, runs: d.runs.map(r => (r.job_id === run.job_id ? { ...r, judge: { status: 'running' } } : r)) }));
    } catch (e) { setState(s => ({ ...s, error: e.message })); }
  }

  function openReview(run) { setReviewTarget({ documentId: run.document_id, jobId: run.job_id }); setTab('human'); }

  return (
    <div className={`eval-view${tab === 'human' ? ' is-human' : ''}`}>
      <div className="eval-head">
        <div>
          <h1>Evaluation</h1>
          <p>How well each AI model extracts themes, evidence and events: measured automatically, checked by a second AI, and reviewed by the historian.</p>
        </div>
        <div className="eval-tabs segmented" role="tablist">
          {TABS.map(t => (
            <button key={t.id} type="button" role="tab" aria-selected={tab === t.id} className={tab === t.id ? 'is-active' : ''} onClick={() => setTab(t.id)}>
              <Icon name={t.icon} size={14} /> {t.label}
            </button>
          ))}
        </div>
      </div>

      {tab !== 'guide' && (
        <div className="eval-filters">
          <label>Document
            <select value={scope} onChange={e => { setScope(e.target.value); setReviewTarget(null); }}>
              <option value="all">All documents</option>
              {docs.map(d => <option key={d.document_id} value={d.document_id}>{docTitle(d)}</option>)}
            </select>
          </label>
          <label className="toggle">
            <input type="checkbox" checked={onlyFinal} onChange={e => setOnlyFinal(e.target.checked)} />
            <span>Only runs with the 18 research themes</span>
          </label>
          {hiddenOld > 0 && <span className="muted small">{hiddenOld} older run{hiddenOld > 1 ? 's' : ''} hidden</span>}
          <span className="grow" />
          <button type="button" className="btn-quiet" onClick={load} disabled={state.loading}><Icon name="rotate" size={13} /> Refresh</button>
        </div>
      )}

      {state.error && <div className="eval-error">{state.error}</div>}
      {tab === 'results' && (
        <p className="tab-intro"><strong>How to use:</strong> numbers in the first columns are measured on every run automatically. For faithfulness and theme relevance, press <strong>Run AI check</strong> on a run in “Every run” below. Precision, recall and F1 appear once the historian has reviewed a run in <strong>Human review</strong>. Hover any column name for its meaning.</p>
      )}
      {tab === 'human' && (
        <details className="tab-intro">
          <summary>How the two steps work</summary>
          <strong>Step 1, My reference:</strong> read the document and write down the correct facts yourself, before seeing any AI output. <strong>Step 2, Review a run:</strong> check one AI run item by item. With <strong>Blind review</strong> on, the model's name is hidden (shown as “Output 3F”), so you judge the work without knowing which AI made it.
        </details>
      )}

      {tab === 'results' && (
        state.loading && !data ? <div className="eval-loading">Loading evaluation results…</div> : (
          <Results runs={runs} onJudge={runJudge} onReview={openReview} />
        )
      )}
      {tab === 'human' && (
        <HumanReview
          docs={docs}
          runs={runs}
          target={reviewTarget}
          onTarget={setReviewTarget}
          onSaved={load}
        />
      )}
      {tab === 'guide' && <Guide />}
    </div>
  );
}

// ── Automated results ────────────────────────────────────────────────────────

function byModel(runs) {
  const groups = {};
  runs.filter(r => r.run_status === 'ok').forEach(r => { (groups[r.model_id] ||= []).push(r); });
  return Object.entries(groups).map(([modelId, rs]) => {
    const done = rs.filter(r => r.judge?.status === 'done');
    const human = rs.filter(r => r.human);
    return {
      modelId,
      label: rs[0].model_label || modelName(modelId),
      runs: rs.length,
      docs: new Set(rs.map(r => r.document_id)).size,
      evidence: mean(rs.map(r => r.counts?.evidence)),
      evidenceMin: Math.min(...rs.map(r => r.counts?.evidence ?? 0)),
      evidenceMax: Math.max(...rs.map(r => r.counts?.evidence ?? 0)),
      grounding_rate: mean(rs.map(r => r.grounding_rate)),
      theme_coverage: mean(rs.map(r => r.theme_coverage)),
      consistency: mean(rs.map(r => r.consistency?.evidence)),
      faithfulness: mean(done.map(r => r.judge.faithfulness)),
      theme_relevance: mean(done.map(r => r.judge.theme_relevance)),
      judged: done.length,
      seconds_per_page: mean(rs.map(r => r.seconds_per_page)),
      cost_usd: mean(rs.map(r => r.cost_usd)),
      cost_per_page_usd: mean(rs.map(r => r.cost_per_page_usd)),
      precision: mean(human.map(r => r.human.precision)),
      recall: mean(human.map(r => r.human.recall)),
      f1: mean(human.map(r => r.human.f1)),
      rating_mean: mean(human.map(r => r.human.rating_mean)),
      reviewed: human.length,
      unreliable: 0,
    };
  }).sort((a, b) => (b.grounding_rate ?? -1) - (a.grounding_rate ?? -1));
}

function Th({ id, children }) {
  const m = METRIC[id];
  return <th title={m ? `${m.label}: ${m.text}` : undefined}>{children || m?.label}{m && <span className="th-help">?</span>}</th>;
}

function Results({ runs, onJudge, onReview }) {
  const models = useMemo(() => byModel(runs), [runs]);
  const unreliable = runs.filter(r => r.run_status !== 'ok').length;
  if (!runs.length) {
    return (
      <div className="eval-empty">
        <strong>No runs to evaluate yet</strong>
        <p>Run an extraction on a document, then come back here. Runs made with the old 7 themes are hidden while the filter above is on.</p>
      </div>
    );
  }
  return (
    <div className="eval-results">
      <section className="eval-card">
        <header>
          <h2>Models at a glance</h2>
          <p>Averages over {runs.length - unreliable} run{runs.length - unreliable === 1 ? '' : 's'}{unreliable ? ` (${unreliable} unreliable or unchecked older run${unreliable > 1 ? 's' : ''} left out)` : ''}. Hover a column name to see what it means. Brackets show the lowest and highest of repeated runs: models vary from run to run, so compare averages over 3 runs.</p>
        </header>
        <div className="table-scroll">
          <table className="eval-table">
            <thead>
              <tr>
                <th>Model</th><th title="Number of runs and documents behind each average">Runs</th>
                <Th id="evidence" /><Th id="grounding_rate" /><Th id="theme_coverage" /><Th id="consistency" />
                <Th id="faithfulness" /><Th id="theme_relevance" />
                <Th id="precision" /><Th id="recall" /><Th id="f1" />
                <Th id="seconds_per_page" /><Th id="cost_usd" />
              </tr>
            </thead>
            <tbody>
              {models.map(m => (
                <tr key={m.modelId}>
                  <td className="strong">{m.label}</td>
                  <td>{m.runs} <span className="muted">/ {m.docs} doc{m.docs > 1 ? 's' : ''}</span></td>
                  <td title={m.runs > 1 ? 'Average, with the lowest and highest run in brackets' : undefined}>
                    {m.evidence === null ? '–' : Math.round(m.evidence)}
                    {m.runs > 1 && m.evidenceMin !== m.evidenceMax && <span className="muted small"> ({m.evidenceMin}–{m.evidenceMax})</span>}
                  </td>
                  <td><Score v={m.grounding_rate} /></td>
                  <td>{pct(m.theme_coverage)}</td>
                  <td>{pct(m.consistency)}</td>
                  <td><Score v={m.faithfulness} empty="AI check not run" /></td>
                  <td><Score v={m.theme_relevance} empty="AI check not run" /></td>
                  <td><Score v={m.precision} empty="no review yet" /></td>
                  <td><Score v={m.recall} empty="no review yet" /></td>
                  <td><Score v={m.f1} empty="no review yet" strong /></td>
                  <td>{secs(m.seconds_per_page)}</td>
                  <td>{usd(m.cost_usd)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="eval-foot">Checks passed and coverage come from every run. Faithfulness needs “Run AI check” on a run. Precision, recall and F1 need the historian's review. Cost is an estimate from AWS list prices.</p>
      </section>

      <div className="eval-charts">
        <BarCard title="Checks passed" metric="grounding_rate" models={models} format={pct} max={1} />
        <BarCard title="Faithfulness (AI check)" metric="faithfulness" models={models} format={pct} max={1} />
        <BarCard title="Time per page" metric="seconds_per_page" models={models} format={secs} lowerIsBetter />
        <BarCard title="Cost per page" metric="cost_per_page_usd" models={models} format={usd} lowerIsBetter help="cost_usd" />
      </div>

      <ThemeHeatmap runs={runs} models={models} />

      <section className="eval-card">
        <header>
          <h2>Every run</h2>
          <p>Each extraction you have run, newest first. Press “Run AI check” to measure faithfulness and theme relevance for that run (under a minute), and “Review” to open it in the historian's review screen. Grey rows are older or unreliable runs that are left out of the averages.</p>
        </header>
        <div className="table-scroll">
          <table className="eval-table runs">
            <thead>
              <tr>
                <th>Document</th><th>Model</th><th>Date</th><Th id="reliable">Status</Th>
                <Th id="evidence" /><Th id="grounding_rate" /><Th id="faithfulness" /><Th id="theme_relevance" /><Th id="f1" />
                <Th id="seconds_per_page">Time</Th><Th id="cost_usd">Cost</Th><th />
              </tr>
            </thead>
            <tbody>
              {runs.map(r => (
                <tr key={r.job_id} className={r.run_status !== 'ok' ? 'is-dim' : ''}>
                  <td className="doc-cell" title={r.doc_name}>{(r.doc_name || r.document_id || '').replace(/\.pdf$/i, '')}</td>
                  <td>{r.model_label || modelName(r.model_id)}</td>
                  <td className="muted">{shortDate(r.completed_at)}</td>
                  <td>{r.run_status === 'unreliable' ? <span className="pill tone-red">Unreliable</span>
                    : r.run_status === 'unknown' ? <span className="pill tone-grey" title="Made before answers were checked; left out of averages">Older run</span>
                      : <span className="pill tone-green">OK</span>}</td>
                  <td>{r.counts?.evidence ?? '–'}</td>
                  <td><Score v={r.grounding_rate} empty="older run" /></td>
                  <td>{r.judge?.status === 'running' ? <span className="muted">checking…</span>
                    : r.judge?.status === 'failed' ? <span className="muted" title={r.judge.error}>failed</span>
                      : <Score v={r.judge?.faithfulness} empty="not run" />}</td>
                  <td><Score v={r.judge?.theme_relevance} empty="–" /></td>
                  <td><Score v={r.human?.f1} empty="no review" /></td>
                  <td>{secs(r.duration_seconds)}</td>
                  <td>{usd(r.cost_usd)}</td>
                  <td className="actions">
                    <button type="button" className="btn-quiet" disabled={r.judge?.status === 'running'} onClick={() => onJudge(r)}
                      title={r.judge?.judge_label ? `Last checked by ${r.judge.judge_label}` : 'A different AI model checks 20 evidence items'}>
                      <Icon name="sparkle" size={12} /> {r.judge?.status === 'done' ? 'Re-check' : 'Run AI check'}
                    </button>
                    <button type="button" className="btn-quiet" onClick={() => onReview(r)}><Icon name="check" size={12} /> Review</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}

function Score({ v, empty = '–', strong }) {
  if (v === null || v === undefined) return <span className="muted small">{empty}</span>;
  const tone = v >= 0.8 ? 'good' : v >= 0.6 ? 'mid' : 'low';
  return <span className={`score score-${tone}${strong ? ' strong' : ''}`}>{pct(v)}</span>;
}

function BarCard({ title, metric, models, format, max, lowerIsBetter, help }) {
  const rows = models.filter(m => m[metric] !== null && m[metric] !== undefined);
  const top = max || Math.max(...rows.map(m => m[metric]), 0) || 1;
  const info = METRIC[help || metric];
  return (
    <section className="eval-card bar-card">
      <header>
        <h3>{title}</h3>
        <p>{lowerIsBetter ? 'Lower is better.' : 'Higher is better.'} {info?.text}</p>
      </header>
      {rows.length === 0 && <p className="muted small">No data yet.</p>}
      {rows.map(m => (
        <div key={m.modelId} className="bar-row">
          <span className="bar-label" title={m.label}>{m.label}</span>
          <span className="bar-track"><span className="bar-fill" style={{ width: `${Math.max(2, (m[metric] / top) * 100)}%` }} /></span>
          <span className="bar-value">{format(m[metric])}</span>
        </div>
      ))}
    </section>
  );
}

function ThemeHeatmap({ runs, models }) {
  const { themes, cells, peak } = useMemo(() => {
    const names = {};
    const sums = {};
    runs.filter(r => r.run_status === 'ok').forEach(r => {
      Object.assign(names, r.theme_names || {});
      Object.entries(r.theme_evidence || {}).forEach(([tid, n]) => {
        const key = `${r.model_id}|${tid}`;
        (sums[key] ||= []).push(n);
      });
    });
    const ids = Object.keys(names).sort();
    const c = {};
    let p = 0;
    Object.entries(sums).forEach(([k, xs]) => { c[k] = mean(xs); p = Math.max(p, c[k]); });
    return { themes: ids.map(id => ({ id, name: names[id] })), cells: c, peak: p || 1 };
  }, [runs]);
  if (!themes.length) return null;
  return (
    <section className="eval-card">
      <header>
        <h2>Evidence per theme</h2>
        <p>Average number of evidence items each model found for each research theme. A blank cell means nothing was found: either a miss, or the documents don't cover that theme. The historian's review tells which.</p>
      </header>
      <div className="table-scroll">
        <table className="heatmap">
          <thead>
            <tr><th>Theme</th>{models.map(m => <th key={m.modelId} title={m.label}>{m.label.replace(/^(Amazon|Mistral|Claude) /, '').replace(/ \(US\)$/, '')}</th>)}</tr>
          </thead>
          <tbody>
            {themes.map(t => (
              <tr key={t.id}>
                <td className="theme-cell" title={t.name}><b>{t.id}</b> {t.name}</td>
                {models.map(m => {
                  const v = cells[`${m.modelId}|${t.id}`];
                  return (
                    <td key={m.modelId} className="heat" style={{ '--heat': v ? 0.12 + 0.88 * (v / peak) : 0 }} title={v ? `${v.toFixed(1)} items` : 'none found'}>
                      {v ? (v < 10 ? v.toFixed(1).replace(/\.0$/, '') : Math.round(v)) : ''}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

// ── Metric guide ─────────────────────────────────────────────────────────────

function Guide() {
  return (
    <div className="eval-guide">
      <section className="eval-card">
        <header>
          <h2>How to read the evaluation</h2>
          <p>Each run is measured three ways. The automatic numbers are fast but only check the form of the output. The AI check samples whether statements are supported. The historian's review is the reference: it tells whether the extraction is right and complete.</p>
        </header>
      </section>
      {Object.entries(GROUPS).map(([gid, g]) => (
        <section key={gid} className="eval-card">
          <header><h2>{g.label}</h2><p>{g.note}</p></header>
          <dl className="metric-list">
            {METRICS.filter(m => m.group === gid).map(m => (
              <div key={m.id}>
                <dt>{m.label}</dt>
                <dd>{m.text}<span className="needs">Needs: {m.needs}</span></dd>
              </div>
            ))}
          </dl>
        </section>
      ))}
    </div>
  );
}
