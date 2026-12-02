import React, { useState, useEffect } from 'react';
import { fetchDocuments, fetchExtractionResults, fetchExtractionModels, askResearchQuestion } from '../api';

export default function QATab() {
  const [documents, setDocuments] = useState([]);
  const [models, setModels] = useState([]);
  const [results, setResults] = useState([]);
  const [selectedDoc, setSelectedDoc] = useState('');
  const [selectedJob, setSelectedJob] = useState('');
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
    }).catch(() => {});
  }, []);

  useEffect(() => {
    if (!selectedDoc) return;
    fetchExtractionResults(selectedDoc)
      .then(rs => { setResults(rs); if (rs.length) setSelectedJob(rs[0].job_id); })
      .catch(() => setResults([]));
  }, [selectedDoc]);

  async function handleAsk() {
    if (!question.trim() || !selectedDoc) return;
    setLoading(true);
    setError('');
    setAnswer(null);
    try {
      const data = await askResearchQuestion(selectedDoc, question, selectedModel, selectedJob || undefined);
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

  return (
    <div style={{ paddingTop: 36 }}>
      <div className="page-head">
        <p className="section-kicker">Research Interface</p>
        <h2>Ask a Research Question</h2>
        <p>Ask questions about extracted evidence. Answers cite exact source quotations and page numbers.</p>
      </div>

      {error && <div className="error-bar">{error}</div>}

      <div className="two-col" style={{ marginTop: 24 }}>
        {/* Left: selectors */}
        <div style={{ display: 'grid', gap: 14 }}>
          <div className="card">
            <div className="card-head"><h3>Document</h3></div>
            <div className="card-body">
              <select
                style={{ width: '100%', padding: '9px 10px', border: '1px solid #d9e1d8', borderRadius: 7, font: '12px DM Mono, monospace', color: '#183a30', background: '#fff' }}
                value={selectedDoc}
                onChange={e => { setSelectedDoc(e.target.value); setResults([]); setSelectedJob(''); }}
              >
                <option value="">— select document —</option>
                {documents.map(d => (
                  <option key={d.document_id} value={d.document_id}>{d.doc_name || d.filename}</option>
                ))}
              </select>
            </div>
          </div>

          {results.length > 0 && (
            <div className="card">
              <div className="card-head"><h3>Extraction Run</h3></div>
              <div className="card-body">
                <select
                  style={{ width: '100%', padding: '9px 10px', border: '1px solid #d9e1d8', borderRadius: 7, font: '12px DM Mono, monospace', color: '#183a30', background: '#fff' }}
                  value={selectedJob}
                  onChange={e => setSelectedJob(e.target.value)}
                >
                  {results.map(r => (
                    <option key={r.job_id} value={r.job_id}>
                      {r.model_id} — {r.completed_at?.slice(0, 10)}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          )}

          <div className="card">
            <div className="card-head"><h3>Answer Model</h3></div>
            <div className="card-body">
              <select
                style={{ width: '100%', padding: '9px 10px', border: '1px solid #d9e1d8', borderRadius: 7, font: '12px DM Mono, monospace', color: '#183a30', background: '#fff' }}
                value={selectedModel}
                onChange={e => setSelectedModel(e.target.value)}
              >
                {models.map(m => (
                  <option key={m.model_id} value={m.model_id}>{m.label}</option>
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
              placeholder="Ask a research question about this document…"
              value={question}
              onChange={e => setQuestion(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter' && e.ctrlKey) handleAsk(); }}
            />
            <button
              className="btn-primary"
              disabled={!question.trim() || !selectedDoc || loading}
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

              {answer.citations?.length > 0 && (
                <div>
                  <div style={{ color: '#87928b', font: '9px DM Mono, monospace', textTransform: 'uppercase', marginBottom: 8 }}>Source citations</div>
                  <div className="qa-citations">
                    {answer.citations.map((c, i) => (
                      <div key={i} className="qa-citation" style={{ flexDirection: 'column', alignItems: 'flex-start', gap: 4, padding: '8px 12px', maxWidth: '100%' }}>
                        <div style={{ display: 'flex', gap: 6 }}>
                          <span className="tag tag-accent">{c.evidence_id}</span>
                          <span className="tag tag-grey">Page {c.page}</span>
                          {c.theme_id && <span className="tag tag-green">{c.theme_id}</span>}
                        </div>
                        {c.quotation && (
                          <div style={{ color: '#4e6959', font: '11px/1.5 DM Mono, monospace', fontStyle: 'italic' }}>
                            "{c.quotation}"
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {!answer && !loading && (
            <div className="empty-state">
              <div className="empty-icon">💬</div>
              <p>Select a document and ask a question</p>
              <p style={{ fontSize: 9, marginTop: 4 }}>Ctrl+Enter to submit</p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
