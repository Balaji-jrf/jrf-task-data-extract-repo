import React, { useMemo, useState } from 'react';
import Icon, { IconButton } from './Icon';
import { startExtraction, pollJobUntilDone } from '../api';
import { docTitle } from '../lib/format';

const MAX_BATCH = 4;
const MAX_RUNNING = 2;

/** Dialog: pick up to four documents + a model, then run and track the batch. */
export default function NewExtraction({ docs, models, preselect, onClose, onDone }) {
  const [selected, setSelected] = useState(preselect ? [preselect] : []);
  const [modelId, setModelId] = useState(models[0]?.model_id || '');
  const [search, setSearch] = useState('');
  const [statuses, setStatuses] = useState({});
  const [running, setRunning] = useState(false);
  const [error, setError] = useState('');

  const list = useMemo(() => docs.filter(d => docTitle(d).toLowerCase().includes(search.toLowerCase())), [docs, search]);
  const model = models.find(m => m.model_id === modelId);

  function toggle(id) {
    setError('');
    setSelected(s => s.includes(id) ? s.filter(x => x !== id) : s.length >= MAX_BATCH ? (setError(`Up to ${MAX_BATCH} documents per batch.`), s) : [...s, id]);
  }

  async function run() {
    setRunning(true); setError('');
    const set = (id, v) => setStatuses(s => ({ ...s, [id]: v }));
    // At most two documents run at once: each already sends several chunks to Bedrock in
    // parallel, and four at a time tripped the model's rate limit (ThrottlingException).
    selected.forEach(id => set(id, { label: 'Queued', tone: 'grey' }));
    const runOne = async id => {
      try {
        const job = await startExtraction(id, modelId);
        const final = await pollJobUntilDone(job.job_id, (st, secs, job) => set(id, { label: `${job?.stage || st} · ${secs}s`, tone: 'blue' }));
        if (final.status !== 'completed') throw new Error(final.error || 'Job failed');
        set(id, { label: 'Complete', tone: 'green' });
        return { documentId: id, jobId: job.job_id };
      } catch (e) {
        set(id, { label: e.message, tone: 'red' });
        return null;
      }
    };
    const done = new Array(selected.length).fill(null);
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(MAX_RUNNING, selected.length) }, async () => {
      while (next < selected.length) {
        const i = next++;
        done[i] = await runOne(selected[i]);
      }
    }));
    setRunning(false);
    const ok = done.filter(Boolean);
    if (ok.length) onDone(ok[0]);
    else setError('No extraction completed. See the status next to each document.');
  }

  return (
    <div className="dialog-backdrop" role="presentation" onMouseDown={e => { if (e.target === e.currentTarget && !running) onClose(); }}>
      <div className="dialog" role="dialog" aria-modal="true" aria-label="New extraction">
        <header className="dialog-head">
          <div>
            <h2>New extraction</h2>
            <p>Runs themes, evidence, entities, relationships, events and governance in one pass.</p>
          </div>
          <IconButton icon="close" label="Close" onClick={onClose} disabled={running} />
        </header>
        <div className="dialog-body">
          <div className="field">
            <span className="micro-label">Documents · {selected.length}/{MAX_BATCH}</span>
            <label className="search-field">
              <Icon name="search" size={14} />
              <input value={search} onChange={e => setSearch(e.target.value)} placeholder="Filter documents…" />
            </label>
            <div className="pick-list">
              {list.map(d => {
                const on = selected.includes(d.document_id);
                const st = statuses[d.document_id];
                return (
                  <label key={d.document_id} className={`pick-row${on ? ' is-on' : ''}`}>
                    <input type="checkbox" checked={on} onChange={() => toggle(d.document_id)} disabled={running} />
                    <span className="grow">{docTitle(d)}<small>{d.total_pages} pages{d.doc_tag ? ` · ${d.doc_tag}` : ''}</small></span>
                    {st && <span className={`pill tone-${st.tone}`}>{st.label}</span>}
                  </label>
                );
              })}
            </div>
          </div>
          <div className="field">
            <span className="micro-label">Model</span>
            <select className="mini-select full" value={modelId} onChange={e => setModelId(e.target.value)} disabled={running}>
              {models.map(m => <option key={m.model_id} value={m.model_id}>{m.label} · {m.region}</option>)}
            </select>
            {model?.availability_note && <p className="warn-note">{model.availability_note}</p>}
          </div>
          {error && <p className="warn-note">{error}</p>}
        </div>
        <footer className="dialog-foot">
          <button type="button" className="btn-quiet" onClick={onClose} disabled={running}>Cancel</button>
          <button type="button" className="btn-primary" onClick={run} disabled={!selected.length || !modelId || running}>
            {running ? <><span className="spinner light" /> Extracting…</> : <><Icon name="play" size={13} /> Extract {selected.length || ''} document{selected.length === 1 ? '' : 's'}</>}
          </button>
        </footer>
      </div>
    </div>
  );
}
