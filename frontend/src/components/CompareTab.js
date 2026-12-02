import React, { useState, useEffect } from 'react';
import { fetchDocuments, fetchModelComparison } from '../api';

export default function CompareTab() {
  const [documents, setDocuments] = useState([]);
  const [selectedDoc, setSelectedDoc] = useState('');
  const [comparison, setComparison] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    fetchDocuments().then(setDocuments).catch(e => setError(e.message));
  }, []);

  async function loadComparison(docId) {
    setSelectedDoc(docId);
    setLoading(true);
    setError('');
    setComparison(null);
    try {
      const data = await fetchModelComparison(docId);
      setComparison(data);
    } catch (e) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
  }

  const STATUS_COLOUR = {
    PRESENT: '#2d6040', PARTIAL: '#8a5a00', LIMITED: '#826c35',
    NOT_FOUND: '#748078', UNCERTAIN: '#2c4fa3',
  };
  const STATUS_BG = {
    PRESENT: '#e6f4e9', PARTIAL: '#fff3e0', LIMITED: '#f3efe3',
    NOT_FOUND: '#eef0ed', UNCERTAIN: '#e8f0fe',
  };

  return (
    <div style={{ paddingTop: 36 }}>
      <div className="page-head">
        <p className="section-kicker">Model Comparison</p>
        <h2>Compare Model Outputs</h2>
        <p>Select a document to compare theme identification across different Bedrock models.</p>
      </div>

      {error && <div className="error-bar">{error}</div>}

      <div style={{ marginBottom: 20 }}>
        <label style={{ color: '#78867e', font: '9px DM Mono, monospace', textTransform: 'uppercase', display: 'block', marginBottom: 6 }}>
          Select Document
        </label>
        <select
          style={{ padding: '9px 12px', border: '1px solid #d9e1d8', borderRadius: 7, font: '12px DM Mono, monospace', color: '#183a30', background: '#fff', minWidth: 320 }}
          value={selectedDoc}
          onChange={e => loadComparison(e.target.value)}
        >
          <option value="">— choose a document —</option>
          {documents.map(d => (
            <option key={d.document_id} value={d.document_id}>
              {d.doc_name || d.filename}
            </option>
          ))}
        </select>
      </div>

      {loading && <div className="status-bar"><span className="spinner" />Loading comparison…</div>}

      {comparison && (
        <>
          {comparison.detail && <div className="status-bar">{comparison.detail}</div>}

          {comparison.models?.length > 0 && (
            <>
              <div style={{ display: 'flex', gap: 10, marginBottom: 20, flexWrap: 'wrap' }}>
                {comparison.models.map(m => (
                  <div key={m.job_id} className="card" style={{ padding: '12px 16px', minWidth: 200 }}>
                    <div style={{ font: '500 13px Fraunces, serif', color: '#183a30' }}>{m.model_id}</div>
                    <div style={{ color: '#87928b', font: '9px DM Mono, monospace', marginTop: 3 }}>
                      {comparison.counts?.[m.model_id]?.evidence || 0} evidence ·{' '}
                      {comparison.counts?.[m.model_id]?.entities || 0} entities
                    </div>
                    <div style={{ color: '#87928b', font: '9px DM Mono, monospace' }}>
                      {m.completed_at?.slice(0, 10)}
                    </div>
                  </div>
                ))}
              </div>

              {comparison.theme_comparison?.length > 0 && (
                <div className="card">
                  <div className="card-head">
                    <h3>Theme Comparison Matrix</h3>
                    <span>{comparison.theme_comparison.length} themes</span>
                  </div>
                  <div style={{ overflowX: 'auto' }}>
                    <table style={{ width: '100%', borderCollapse: 'collapse', font: '11px DM Mono, monospace' }}>
                      <thead>
                        <tr>
                          <th style={{ padding: '10px 14px', background: '#f0f5ef', borderBottom: '2px solid #d9e1d8', textAlign: 'left', color: '#315641', fontSize: 9, textTransform: 'uppercase', minWidth: 280 }}>Theme</th>
                          {comparison.models.map(m => (
                            <th key={m.model_id} style={{ padding: '10px 14px', background: '#f0f5ef', borderBottom: '2px solid #d9e1d8', textAlign: 'left', color: '#315641', fontSize: 9, textTransform: 'uppercase', minWidth: 160 }}>
                              {m.model_id.split('.')[1] || m.model_id}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {comparison.theme_comparison.map(row => (
                          <tr key={row.theme_id}>
                            <td style={{ padding: '10px 14px', borderBottom: '1px solid #e5e9e2', verticalAlign: 'top' }}>
                              <span style={{ color: '#d46a46', font: '600 10px DM Mono, monospace', marginRight: 8 }}>{row.theme_id}</span>
                              <span style={{ font: '500 13px Fraunces, serif', color: '#183a30' }}>{row.theme_name}</span>
                            </td>
                            {comparison.models.map(m => {
                              const cell = row.models?.[m.model_id];
                              const status = cell?.status || '—';
                              return (
                                <td key={m.model_id} style={{ padding: '10px 14px', borderBottom: '1px solid #e5e9e2', verticalAlign: 'top' }}>
                                  {cell ? (
                                    <>
                                      <span style={{
                                        display: 'inline-block', padding: '2px 7px', borderRadius: 4,
                                        background: STATUS_BG[status] || '#eef0ed',
                                        color: STATUS_COLOUR[status] || '#748078',
                                        font: '9px DM Mono, monospace', textTransform: 'uppercase',
                                      }}>{status}</span>
                                      {cell.summary && (
                                        <div style={{ color: '#66766e', font: '10px/1.5 DM Mono, monospace', marginTop: 5 }}>
                                          {cell.summary}
                                        </div>
                                      )}
                                    </>
                                  ) : (
                                    <span style={{ color: '#c0c8c4', font: '9px DM Mono, monospace' }}>not run</span>
                                  )}
                                </td>
                              );
                            })}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </>
          )}
        </>
      )}
    </div>
  );
}
