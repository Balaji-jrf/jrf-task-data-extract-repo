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
  const [selectedDocs, setSelectedDocs] = useState([]);
  const [selectedModel, setSelectedModel] = useState('');
  const [prevResults, setPrevResults] = useState([]);
  const [status, setStatus]         = useState('');
  const [batchStatuses, setBatchStatuses] = useState({});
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
  const currentModel = models.find(model => model.model_id === selectedModel);

  const visibleDocs = allDocs.filter(d => {
    const tag = d.doc_tag?.trim() || '';
    const matchTag = tagFilter === 'all' || (tagFilter === '__untagged__' ? !tag : tag === tagFilter);
    const matchSearch = !docSearch || (d.doc_name || d.filename || '').toLowerCase().includes(docSearch.toLowerCase());
    return matchTag && matchSearch;
  });

  function toggleDocument(doc) {
    const alreadySelected = selectedDocs.some(item => item.document_id === doc.document_id);
    if (!alreadySelected && selectedDocs.length >= 4) {
      setError('Select up to four documents per extraction batch.');
      return;
    }

    setSelectedDoc(doc);
    setError('');
    setSelectedDocs(current => alreadySelected
      ? current.filter(item => item.document_id !== doc.document_id)
      : [...current, doc]);
  }

  async function handleExtract() {
    if (!selectedDocs.length || !selectedModel) return;
    const docsToRun = [...selectedDocs];
    setRunning(true); setError(''); setStatus('Queuing extraction jobs…');
    setBatchStatuses({});
    try {
      const queued = await Promise.all(docsToRun.map(async doc => {
        try {
          const job = await startExtraction(doc.document_id, selectedModel);
          setBatchStatuses(current => ({ ...current, [doc.document_id]: 'Queued' }));
          return { doc, job, error: null };
        } catch (e) {
          setBatchStatuses(current => ({ ...current, [doc.document_id]: `Failed: ${e.message}` }));
          return { doc, job: null, error: `${doc.document_id.slice(0, 12)}: ${e.message}` };
        }
      }));
      const jobs = queued.filter(item => item.job);
      const completed = await Promise.all(jobs.map(async ({ doc, job }) => {
        try {
          const finalJob = await pollJobUntilDone(job.job_id, (s, elapsed) => {
            setBatchStatuses(current => ({
              ...current,
              [doc.document_id]: `${s} · ${elapsed}s`,
            }));
          });
          if (finalJob.status !== 'completed') {
            setBatchStatuses(current => ({
              ...current,
              [doc.document_id]: `Failed: ${finalJob.error || 'unknown error'}`,
            }));
            return { result: null, error: `${doc.document_id.slice(0, 12)}: ${finalJob.error || 'unknown error'}` };
          }
          setBatchStatuses(current => ({ ...current, [doc.document_id]: 'Complete' }));
          return { result: { documentId: doc.document_id, jobId: job.job_id }, error: null };
        } catch (e) {
          setBatchStatuses(current => ({ ...current, [doc.document_id]: `Failed: ${e.message}` }));
          return { result: null, error: `${doc.document_id.slice(0, 12)}: ${e.message}` };
        }
      }));
      const successful = completed.map(item => item.result).filter(Boolean);
      const failures = [
        ...queued.map(item => item.error).filter(Boolean),
        ...completed.map(item => item.error).filter(Boolean),
      ];
      setStatus(`${successful.length} of ${docsToRun.length} document extractions completed.`);
      if (failures.length || successful.length < docsToRun.length) {
        setError(failures.length ? failures.join(' · ') : 'One or more document jobs did not complete.');
      }
      if (selectedDoc && successful.some(item => item.documentId === selectedDoc.document_id)) {
        const results = await fetchExtractionResults(selectedDoc.document_id);
        setPrevResults(results);
      }
      if (successful.length) onResultReady?.(successful[0].documentId, successful[0].jobId);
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
        <p>Select a document, choose a Bedrock model, and run the unified extraction pipeline. One model call per chunk, with up to four chunks processed concurrently — themes, evidence, entities, relationships, events, and governance extracted together.</p>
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
              <label
                key={doc.document_id}
                className={`doc-item${selectedDocs.some(item => item.document_id === doc.document_id) ? ' selected' : ''}`}
                style={{ flexDirection:'row', alignItems:'flex-start', cursor:'pointer' }}
              >
                <input
                  type="checkbox"
                  checked={selectedDocs.some(item => item.document_id === doc.document_id)}
                  onChange={() => toggleDocument(doc)}
                  aria-label={`Select ${doc.doc_name || doc.filename}`}
                />
                <div style={{ minWidth:0 }}>
                  <div className="doc-item-name">{doc.doc_name || doc.filename}</div>
                  <div style={{ display:'flex', gap:6, marginTop:3, flexWrap:'wrap' }}>
                    <span className="doc-item-meta">{doc.total_pages} pages</span>
                    {doc.doc_tag && <span className="doc-item-tag">{doc.doc_tag}</span>}
                    {batchStatuses[doc.document_id] && (
                      <span className="doc-item-meta">{batchStatuses[doc.document_id]}</span>
                    )}
                  </div>
                </div>
              </label>
            ))}
          </div>
        </div>

        {/* ── Right: run controls ── */}
        <div style={{ display:'grid', gap:14 }}>
          <div className="card">
            <div className="card-head"><h3>Run Extraction</h3><span>Converse API</span></div>
            <div className="card-body">
              <label htmlFor="extraction-model" style={{ display:'block', color:'#708078', font:'9px DM Mono, monospace', textTransform:'uppercase', marginBottom:6 }}>
                Bedrock Model
              </label>
              <select
                id="extraction-model"
                aria-label="Bedrock Model"
                value={selectedModel}
                onChange={event => setSelectedModel(event.target.value)}
                disabled={running}
                style={{ width:'100%', padding:'9px 10px', border:'1px solid #d9e1d8', borderRadius:7, background:'#fff', color:'#183a30', font:'11px DM Mono, monospace' }}
              >
                {models.map(model => (
                  <option key={model.model_id} value={model.model_id}>
                    {model.label} · {model.region}
                  </option>
                ))}
              </select>
              {currentModel?.availability_note && (
                <div role="status" style={{ color:'#963e32', font:'9px/1.5 DM Mono, monospace', marginTop:6 }}>
                  {currentModel.availability_note}
                </div>
              )}
              <div style={{ height:1, background:'#e5e9e2', margin:'14px 0' }} />
              {selectedDocs.length > 0 ? (
                <div style={{ marginBottom:14, padding:'10px 12px', background:'#f0f5ef', borderRadius:8 }}>
                  <div style={{ font:'500 13px Fraunces, serif', color:'#183a30' }}>
                    {selectedDocs.length} document{selectedDocs.length === 1 ? '' : 's'} selected
                  </div>
                  {selectedDocs.map(doc => (
                    <div key={doc.document_id} style={{ color:'#87928b', font:'9px DM Mono, monospace', marginTop:5 }}>
                      {doc.doc_name || doc.filename} · {doc.total_pages} pages
                    </div>
                  ))}
                </div>
              ) : (
                <div style={{ color:'#87928b', font:'11px DM Mono, monospace', marginBottom:14 }}>← Select up to four documents</div>
              )}
              <button className="btn-primary" disabled={!selectedDocs.length || !selectedModel || running}
                onClick={handleExtract} style={{ width:'100%', textAlign:'center' }}>
                {running && <span className="spinner" />}
                {running ? 'Extracting…' : `▶ Extract ${selectedDocs.length || ''} document${selectedDocs.length === 1 ? '' : 's'}`}
              </button>
              <div style={{ marginTop:10, color:'#87928b', font:'9px DM Mono, monospace', lineHeight:1.6 }}>
                Up to four documents per batch · each gets its own results and job status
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
