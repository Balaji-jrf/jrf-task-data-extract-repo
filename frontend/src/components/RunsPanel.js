import React, { useMemo, useState } from 'react';
import Icon from './Icon';
import { compact, modelKey, runDuration, shortDate, shortTime } from '../lib/format';

/**
 * Every extraction run of the open document, filterable by model.
 * Lives under the section rail so the run being read is always visible
 * next to the sections it drives.
 */
export default function RunsPanel({ runs, loading, jobId, onSelect, onNew }) {
  const [model, setModel] = useState('');
  const models = useMemo(() => {
    const m = {};
    runs.forEach(r => { const k = modelKey(r); m[k] = (m[k] || 0) + 1; });
    return Object.entries(m).sort((a, b) => b[1] - a[1]);
  }, [runs]);
  const list = runs.filter(r => !model || modelKey(r) === model);

  return (
    <section className="runs" aria-label="Extraction runs">
      <header className="runs-head">
        <span className="micro-label">Runs</span>
        <em className="muted-count">{runs.length}</em>
        <span className="spacer" />
        <button type="button" className="runs-new" onClick={onNew} title="Run a new extraction">
          <Icon name="play" size={10} /> New
        </button>
      </header>

      {models.length > 1 && (
        <div className="runs-filter" role="group" aria-label="Filter runs by model">
          <button type="button" className={!model ? 'is-active' : ''} onClick={() => setModel('')}>All</button>
          {models.map(([m, n]) => (
            <button key={m} type="button" className={model === m ? 'is-active' : ''} onClick={() => setModel(model === m ? '' : m)}>
              {m} <em>{n}</em>
            </button>
          ))}
        </div>
      )}

      {loading && !runs.length && <div className="skeleton-row" />}
      {!loading && !runs.length && <p className="runs-empty">No runs yet.</p>}

      <ul className="runs-list">
        {list.map(r => {
          const active = r.job_id === jobId;
          const time = runDuration(r);
          return (
            <li key={r.job_id}>
              <button type="button" className={`run-card${active ? ' is-active' : ''}`} onClick={() => onSelect(r.job_id)} aria-pressed={active}>
                <span className="run-model">
                  {modelKey(r)}
                  {r.run_status === 'unreliable' && <em className="run-flag" title={`Answers unreadable on ${r.chunks_failed} chunks: not a fair measure of this model`}>unreliable</em>}
                </span>
                <span className="run-date">{shortDate(r.completed_at)} · {shortTime(r.completed_at)}</span>
                <span className="run-stats">
                  <span title="Evidence items"><Icon name="quote" size={11} />{r.evidence_count ?? '—'}</span>
                  {r.themes_found !== undefined && <span title="Themes found"><Icon name="layers" size={11} />{r.themes_found}</span>}
                  {time && <span title="Run time"><Icon name="clock" size={11} />{time}</span>}
                  {r.input_tokens > 0 && <span title="Input / output tokens">{compact(r.input_tokens)}↑ {compact(r.output_tokens)}↓</span>}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
