import React, { useState, useEffect } from 'react';
import { fetchDocuments, fetchExtractionModels, startExtraction, pollJobUntilDone, fetchExtractionResults } from '../api';

const PRESET_TAGS = ['Historical Document', 'Policy Document', 'Grey Literature', 'Speech / Transcript', 'Archival Record'];

function getTagOptions(docs) {
  const saved = new Set(docs.map(d => d.doc_tag?.trim()).filter(Boolean));
  const custom = [...saved].filter(t => !PRESET_TAGS.includes(t)).sort();
  return [
    { value: 'all', label: 'All documents' },
    ...PRESET_TAGS.map(t => ({ value: t, label: t })),
    ...custom.map(t => ({ value: t, label: t })),
    { value: '__untagged__', label: 'Untagged' },
  ];
}

export default function ExtractTab({ onResultReady }) {
  const [allDocs, setAllDocs]       = useState([]);
  const [models, setModels]         = useState([]);
  const [tagFilter, setTagFilter]   = useState('Historical Document');
  const [docSearch, setDocSearch]   = useState('');
  const [selectedDoc, setSelectedDoc] = useState(null);
  const [selectedModel, setSelectedModel] = useState('');
  const [prevResults, setPrevResults] = useState([]);
  const [status, setStatus]         = useState('');
  const [error, setError]           = useState('');
  const [running, setRunning]       = useState(false);

  useEffect(() => {
    fetchDocuments().then(setAllDocs).catch(e => setError(e.message));
    fetchExtractionModels().then(ms => {
      setModels(ms);
      if (ms.length) setSelectedModel(ms[0].model_id);
    }).catch(e => setError(e.message));
  }, []);

  useEffect(() => {
    if (!selectedDoc) return;
    fetchExtractionResults(selectedDoc.document_id)
      .then(setPrevResults).catch(() => setPrevResults([]));
  }, [selectedDoc]);

  const tagOptions = getTagOptions(allDocs);

  const visibleDocs = allDocs.filter(d => {
    const tag = d.doc_tag?.trim() || '';
    const matchTag = tagFilter === 'all' || (tagFilter === '__untagged__' ? !tag : tag === tagFilter);
    const matchSearch = !docSearch || (d.doc_name || d.filename || '').toLowerCase().includes(docSearch.toLowerCase());
    return matchTag && matchSearch;
  });

  async function handleExtract() {
    if (!selectedDoc || !selectedModel) return;
    setRunning(true); setError(''); setStatus('Queuing extraction job…');
    try {
      const { job_id } = await startExtraction(selectedDoc.document_id, selectedModel);
      setStatus(`Job started · ${job_id.slice(0, 8)}…`);
      const job = await pollJobUntilDone(job_id, (s, elapsed) =>
        setStatus(`${s} · ${elapsed}s elapsed`)
      );
      if (job.status === 'completed') {
        setStatus('✓ Extraction complete');
        const results = await fetchExtractionResults(selectedDoc.document_id);
        setPrevResults(results);
        onResultReady?.(selectedDoc.document_id, job.job_id);
      } else {
        setError(`Extraction failed: ${job.error || 'unknown error'}`);
        setStatus('');
      }
    } catch (e) {
      setError(e.message); setStatus('');
    } finally {
      setRunning(false);
    }
  }

  return (
    <div style={{ paddingTop: 32 }}>
      <div className="page-head">
        <p className="section-kicker">Step 1 — Select &amp; Extract</p>
        <h2>Historical Document Extraction</h2>
        <p>Select a document, choose a Bedrock model, and run the unified extraction pipeline. One model call per chunk — themes, evidence, entities, relationships, events, and governance extracted together.</p>
      </div>

      {error && <div className="error-bar">{error} <button style={{ float:'right', border:0, background:'transparent', cursor:'pointer', color:'#963e32' }} onClick={() => setError('')}>✕</button></div>}
      {status && !error && <div className="status-bar">{running && <span className="spinner" />}{status}</div>}

      <div className="two-col" style={{ marginTop: 22 }}>
        {/* ── Left: document picker ── */}
        <div className="card">
          <div className="card-head">
            <h3>Documents</h3>
            <span>{visibleDocs.length} shown</span>
          </div>
          <div style={{ padding: '10px 14px 0' }}>
            {/* Tag filter */}
            <select
              style={{ width:'100%', padding:'8px 10px', border:'1px solid #d9e1d8', borderRadius:7, font:'11px DM Mono, monospace', color:'#183a30', background:'#fff', marginBottom:8 }}
              value={tagFilter}
              onChange={e => { setTagFilter(e.target.value); setSelectedDoc(null); }}
            >
              {tagOptions.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
            {/* Search */}
            <input
              style={{ width:'100%', padding:'8px 10px', border:'1px solid #d9e1d8', borderRadius:7, font:'11px DM Mono, monospace', color:'#183a30', background:'#fff', marginBottom:10, boxSizing:'border-box' }}
              placeholder="Search by name…"
              value={docSearch}
              onChange={e => setDocSearch(e.target.value)}
            />
          </div>
          <div className="doc-list" style={{ maxHeight:380, overflowY:'auto', padding:'0 14px 14px' }}>
            {visibleDocs.length === 0 && (
              <div className="empty-state" style={{ minHeight:120 }}>
                <div className="empty-icon">📂</div>
                <p>No documents match this filter</p>
              </div>
            )}
            {visibleDocs.map(doc => (
              <div
                key={doc.document_id}
                className={`doc-item${selectedDoc?.document_id === doc.document_id ? ' selected' : ''}`}
                onClick={() => setSelectedDoc(doc)}
              >
                <div className="doc-item-name">{doc.doc_name || doc.filename}</div>
                <div style={{ display:'flex', gap:6, marginTop:3, flexWrap:'wrap' }}>
                  <span className="doc-item-meta">{doc.total_pages} pages</span>
                  {doc.doc_tag && <span className="doc-item-tag">{doc.doc_tag}</span>}
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* ── Right: model + run ── */}
        <div style={{ display:'grid', gap:14 }}>
          <div className="card">
            <div className="card-head"><h3>Bedrock Model</h3><span>Converse API</span></div>
            <div className="card-body">
              <div className="model-list">
                {models.map(m => (
                  <label key={m.model_id} className={`model-item${selectedModel === m.model_id ? ' selected' : ''}`}>
                    <input type="radio" name="model" value={m.model_id}
                      checked={selectedModel === m.model_id}
                      onChange={() => setSelectedModel(m.model_id)} />
                    <div>
                      <div className="model-item-name">{m.label}</div>
                      <div className="model-item-id">{m.model_id}</div>
                    </div>
                  </label>
                ))}
              </div>
            </div>
          </div>

          <div className="card">
            <div className="card-head"><h3>Run Extraction</h3></div>
            <div className="card-body">
              {selectedDoc ? (
                <div style={{ marginBottom:14, padding:'10px 12px', background:'#f0f5ef', borderRadius:8 }}>
                  <div style={{ font:'500 14px Fraunces, serif', color:'#183a30' }}>{selectedDoc.doc_name || selectedDoc.filename}</div>
                  <div style={{ color:'#87928b', font:'9px DM Mono, monospace', marginTop:3 }}>
                    {selectedDoc.total_pages} pages · {selectedDoc.document_id.slice(0,16)}…
                  </div>
                </div>
              ) : (
                <div style={{ color:'#87928b', font:'11px DM Mono, monospace', marginBottom:14 }}>← Select a document</div>
              )}
              <button className="btn-primary" disabled={!selectedDoc || !selectedModel || running}
                onClick={handleExtract} style={{ width:'100%', textAlign:'center' }}>
                {running && <span className="spinner" />}
                {running ? 'Extracting…' : '▶ Run Extraction Pipeline'}
              </button>
              <div style={{ marginTop:10, color:'#87928b', font:'9px DM Mono, monospace', lineHeight:1.6 }}>
                Single Bedrock call per chunk · themes + evidence + entities + relationships + events + governance
              </div>
            </div>
          </div>

          {prevResults.length > 0 && (
            <div className="card">
              <div className="card-head"><h3>Previous Runs</h3><span>{prevResults.length}</span></div>
              <div style={{ padding:'0 14px 14px' }}>
                {prevResults.map(r => (
                  <div key={r.job_id}
                    style={{ padding:'10px 0', borderBottom:'1px solid #e5e9e2', cursor:'pointer' }}
                    onClick={() => onResultReady?.(r.document_id, r.job_id)}>
                    <div style={{ display:'flex', justifyContent:'space-between', alignItems:'center' }}>
                      <span style={{ font:'500 12px Fraunces, serif', color:'#183a30' }}>{r.model_id.split('.').slice(-1)[0]}</span>
                      <span className="tag tag-green" style={{ cursor:'pointer' }}>View →</span>
                    </div>
                    <div style={{ color:'#87928b', font:'9px DM Mono, monospace', marginTop:3 }}>
                      {r.theme_count} themes · {r.evidence_count} evidence · {r.entity_count} entities · {r.completed_at?.slice(0,10)}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
