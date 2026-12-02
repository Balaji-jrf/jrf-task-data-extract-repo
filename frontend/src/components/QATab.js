import React, { useState, useEffect } from 'react';
import { fetchDocuments, fetchExtractionResults, fetchExtractionModels, chatWithDocuments } from '../api';

export default function QATab() {
  const [documents, setDocuments] = useState([]);
  const [models, setModels] = useState([]);
  const [resultsByDoc, setResultsByDoc] = useState({});
  const [selectedDocs, setSelectedDocs] = useState([]);
  const [selectedJobs, setSelectedJobs] = useState({});
  const [loadingDocs, setLoadingDocs] = useState({});
  const [search, setSearch] = useState('');
  const [selectedModel, setSelectedModel] = useState('');
  const [question, setQuestion] = useState('');
  const [answer, setAnswer] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    fetchDocuments().then(setDocuments).catch(e => setError(e.message));
    fetchExtractionModels().then(ms => {
      setModels(ms);
      if (ms.length) setSelectedModel(ms[0].model_id);
    }).catch(e => setError(e.message));
  }, []);

  async function toggleDocument(documentId) {
    if (selectedDocs.includes(documentId)) {
      setSelectedDocs(current => current.filter(id => id !== documentId));
      return;
    }
    if (selectedDocs.length >= 4) {
      setError('Select up to four documents for one research question.');
      return;
    }
    setError('');
    setSelectedDocs(current => [...current, documentId]);
    if (resultsByDoc[documentId]) return;

    setLoadingDocs(current => ({ ...current, [documentId]: true }));
    try {
      const results = await fetchExtractionResults(documentId);
      setResultsByDoc(current => ({ ...current, [documentId]: results }));
      if (results.length) {
        setSelectedJobs(current => ({ ...current, [documentId]: results[0].job_id }));
      }
    } catch (e) {
      setError(e.message);
    } finally {
      setLoadingDocs(current => ({ ...current, [documentId]: false }));
    }
  }

  async function handleAsk() {
    if (!question.trim() || !selectedDocs.length) return;
    setLoading(true);
    setError('');
    setAnswer(null);
    try {
      const refs = selectedDocs.map(document_id => ({
        document_id,
        job_id: selectedJobs[document_id],
      }));
      const data = await chatWithDocuments(refs, question, selectedModel);
      setAnswer(data);
    } catch (e) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
  }

  const confClass = answer?.confidence
    ? `qa-confidence qa-confidence-${answer.confidence.replace(' ', '_')}`
    : 'qa-confidence';
  const visibleDocs = documents.filter(doc =>
    (doc.doc_name || doc.filename || '').toLowerCase().includes(search.toLowerCase())
  );
  const selectedDocumentsReady = selectedDocs.length > 0 && selectedDocs.every(id =>
    Boolean(selectedJobs[id]) && (resultsByDoc[id] || []).some(result => result.job_id === selectedJobs[id])
  );

  return (
    <div style={{ paddingTop: 36 }}>
      <div className="page-head">
        <p className="section-kicker">Research Interface</p>
        <h2>Ask Across Documents</h2>
        <p>Ask a question across up to four completed extractions. Citations identify their source document and page.</p>
      </div>

      {error && <div className="error-bar">{error}</div>}

      <div className="two-col" style={{ marginTop: 24 }}>
        <div style={{ display: 'grid', gap: 14 }}>
          <div className="card">
            <div className="card-head">
              <h3>Source documents</h3>
              <span>{selectedDocs.length}/4 selected</span>
            </div>
            <div className="card-body">
              <input
                style={{ width:'100%', padding:'8px 10px', border:'1px solid #d9e1d8', borderRadius:7, font:'11px DM Mono, monospace', color:'#183a30', background:'#fff', marginBottom:10 }}
                placeholder="Search documents…"
                value={search}
                onChange={e => setSearch(e.target.value)}
              />
              <div style={{ display:'grid', gap:6, maxHeight:260, overflowY:'auto' }}>
                {visibleDocs.map(doc => (
                  <label key={doc.document_id} className="doc-item" style={{ flexDirection:'row', alignItems:'flex-start' }}>
                    <input
                      type="checkbox"
                      checked={selectedDocs.includes(doc.document_id)}
                      onChange={() => toggleDocument(doc.document_id)}
                      aria-label={`Include ${doc.doc_name || doc.filename}`}
                    />
                    <span className="doc-item-name">{doc.doc_name || doc.filename}</span>
                  </label>
                ))}
                {!visibleDocs.length && <div className="empty-state">No completed OCR documents</div>}
              </div>
            </div>
          </div>

          {selectedDocs.map(documentId => {
            const doc = documents.find(item => item.document_id === documentId);
            const results = resultsByDoc[documentId] || [];
            return (
            <div className="card" key={documentId}>
              <div className="card-head"><h3>{doc?.doc_name || doc?.filename || documentId}</h3></div>
              <div className="card-body">
                {loadingDocs[documentId] ? (
                  <div className="status-bar"><span className="spinner" />Loading extraction runs…</div>
                ) : results.length ? (
                  <select
                    style={{ width: '100%', padding: '9px 10px', border: '1px solid #d9e1d8', borderRadius: 7, font: '12px DM Mono, monospace', color: '#183a30', background: '#fff' }}
                    value={selectedJobs[documentId] || ''}
                    onChange={e => setSelectedJobs(current => ({ ...current, [documentId]: e.target.value }))}
                  >
                    {results.map(result => (
                      <option key={result.job_id} value={result.job_id}>
                        {result.model_id} — {result.completed_at?.slice(0, 10)}
                      </option>
                    ))}
                  </select>
                ) : <div className="error-bar">Run an extraction for this document before asking a question.</div>}
              </div>
            </div>
            );
          })}

          <div className="card">
            <div className="card-head"><h3>Answer Model</h3></div>
            <div className="card-body">
              <select
                style={{ width: '100%', padding: '9px 10px', border: '1px solid #d9e1d8', borderRadius: 7, font: '12px DM Mono, monospace', color: '#183a30', background: '#fff' }}
                value={selectedModel}
                onChange={e => setSelectedModel(e.target.value)}
              >
                {models.map(m => (
                  <option key={m.model_id} value={m.model_id}>
                    {m.availability_note ? `${m.label} — ${m.availability_note}` : m.label}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </div>

        {/* Right: Q&A */}
        <div>
          <div className="qa-form">
            <textarea
              className="qa-textarea"
              rows={3}
              placeholder="Ask a question across the selected documents…"
              value={question}
              onChange={e => setQuestion(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter' && e.ctrlKey) handleAsk(); }}
            />
            <button
              className="btn-primary"
              disabled={!question.trim() || !selectedDocumentsReady || loading}
              onClick={handleAsk}
              style={{ flexShrink: 0, alignSelf: 'flex-end' }}
            >
              {loading && <span className="spinner" />}
              {loading ? 'Thinking…' : 'Ask'}
            </button>
          </div>

          {answer && (
            <div className="qa-answer">
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 12 }}>
                <span style={{ color: '#87928b', font: '9px DM Mono, monospace', textTransform: 'uppercase' }}>Answer</span>
                <span className={confClass}>{answer.confidence}</span>
              </div>
              <p className="qa-answer-text">{answer.answer}</p>

              {answer.citations?.length > 0 && (
                <div style={{ marginBottom: 12 }}>
                  <div style={{ color: '#87928b', font: '9px DM Mono, monospace', textTransform: 'uppercase', marginBottom: 8 }}>Source citations</div>
                  <div className="qa-citations">
                    {answer.citations.map((citation, index) => (
                      <div key={`${citation.document_id}-${citation.evidence_id}-${index}`} className="qa-citation" style={{ flexDirection:'column', alignItems:'flex-start', gap:5, maxWidth:'100%' }}>
                        <div style={{ display:'flex', gap:6, flexWrap:'wrap' }}>
                          <span className="tag tag-accent">{citation.document_name}</span>
                          <span className="tag tag-grey">{citation.evidence_id} · p.{citation.page}</span>
                        </div>
                        {citation.quotation && <span style={{ fontStyle:'italic' }}>“{citation.quotation}”</span>}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {answer.entities_mentioned?.length > 0 && (
                <div style={{ marginBottom: 12 }}>
                  <div style={{ color: '#87928b', font: '9px DM Mono, monospace', textTransform: 'uppercase', marginBottom: 6 }}>Entities mentioned</div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                    {answer.entities_mentioned.map((e, i) => (
                      <span key={i} className="tag tag-green">{e}</span>
                    ))}
                  </div>
                </div>
              )}

            </div>
          )}

          {!answer && !loading && (
            <div className="empty-state">
              <div className="empty-icon">💬</div>
              <p>Select completed documents and ask a question</p>
              <p style={{ fontSize: 9, marginTop: 4 }}>Ctrl+Enter to submit</p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
