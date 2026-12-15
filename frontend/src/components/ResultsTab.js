import React, { useState, useEffect, useRef, useCallback } from 'react';
import { fetchDocuments, fetchExtractionResults, fetchFullResult, chatWithDocument, fetchExtractionModels, fetchSourceDocument } from '../api';
import ResizeHandle from './ResizeHandle';
import RelationshipMap from './RelationshipMap';

function formatRunModel(modelId) {
  const shortId = (modelId || 'unknown-model').split('.').pop();
  const claudeVersion = shortId.match(/^claude-(haiku|sonnet)-(\d+)-(\d+)(?:-\d{8})?/i);
  if (claudeVersion) {
    return `Claude ${claudeVersion[1]} ${claudeVersion[2]}.${claudeVersion[3]}`;
  }
  return shortId.replace(/-v\d.*/, '').replace(/-/g, ' ');
}

// ── Document browser sidebar ──────────────────────────────────────────────────
function DocBrowser({ activeResult, onSelect }) {
  const [docs, setDocs] = useState([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [expandedDoc, setExpandedDoc] = useState(activeResult?.documentId || null);
  const [docResults, setDocResults] = useState({});
  const [loadingDocResults, setLoadingDocResults] = useState({});
  const [docResultErrors, setDocResultErrors] = useState({});
  const requestedResults = useRef(new Set());
  const inFlightResults = useRef(new Set());

  useEffect(() => {
    fetchDocuments().then(d => { setDocs(d); setLoading(false); }).catch(() => setLoading(false));
  }, []);

  const loadDocResults = useCallback(async (docId, retry = false) => {
    if (inFlightResults.current.has(docId) || (!retry && requestedResults.current.has(docId))) return;
    requestedResults.current.add(docId);
    inFlightResults.current.add(docId);
    setLoadingDocResults(previous => ({ ...previous, [docId]: true }));
    setDocResultErrors(previous => ({ ...previous, [docId]: '' }));
    try {
      const results = await fetchExtractionResults(docId);
      setDocResults(previous => ({ ...previous, [docId]: results }));
    } catch (error) {
      setDocResultErrors(previous => ({ ...previous, [docId]: error.message }));
    } finally {
      inFlightResults.current.delete(docId);
      setLoadingDocResults(previous => ({ ...previous, [docId]: false }));
    }
  }, []);

  useEffect(() => {
    if (activeResult?.documentId) {
      setExpandedDoc(activeResult.documentId);
      loadDocResults(activeResult.documentId);
    }
  }, [activeResult?.documentId, loadDocResults]);

  function toggleDoc(docId) {
    if (expandedDoc === docId) { setExpandedDoc(null); return; }
    setExpandedDoc(docId);
    loadDocResults(docId);
  }

  const filtered = docs.filter(d =>
    (d.doc_name || d.filename || '').toLowerCase().includes(search.toLowerCase())
  );

  return (
    <div style={{ display:'flex', flexDirection:'column', height:'100%' }}>
      <div style={{ padding:'10px 12px', borderBottom:'1px solid #e5e9e2', flexShrink:0 }}>
        <input style={{ width:'100%', padding:'7px 10px', border:'1px solid #d9e1d8', borderRadius:6, font:'11px DM Mono, monospace', color:'#183a30', background:'#fff', boxSizing:'border-box' }}
          placeholder="Search documents…" value={search} onChange={e => setSearch(e.target.value)} />
      </div>
      <div style={{ flex:1, overflowY:'auto' }}>
        {loading && <div style={{ padding:14, color:'#87928b', font:'10px DM Mono, monospace' }}>Loading…</div>}
        {!loading && filtered.length === 0 && <div style={{ padding:14, color:'#87928b', font:'10px DM Mono, monospace' }}>No documents found</div>}
        {filtered.map(doc => {
          const runs = docResults[doc.document_id] || [];
          const hasLoadedRuns = Object.prototype.hasOwnProperty.call(docResults, doc.document_id);
          const isLoadingRuns = loadingDocResults[doc.document_id];
          const runError = docResultErrors[doc.document_id];
          const isExpanded = expandedDoc === doc.document_id;
          const name = doc.doc_name || doc.filename;
          const runsId = `doc-runs-${doc.document_id}`;
          return (
            <div className="doc-browser-item" key={doc.document_id}>
              <button
                type="button"
                className={`doc-browser-document${isExpanded ? ' is-expanded' : ''}`}
                aria-expanded={isExpanded}
                aria-controls={runsId}
                onClick={() => toggleDoc(doc.document_id)}
              >
                <span className="doc-browser-chevron" aria-hidden="true">{isExpanded ? '▾' : '▸'}</span>
                <span className="doc-browser-document-copy">
                  <span className="doc-browser-document-name">{name}</span>
                  <span className="doc-browser-document-meta">
                    <span>{doc.total_pages} pages</span>
                    {doc.doc_tag && <span className="doc-browser-tag">{doc.doc_tag}</span>}
                    {hasLoadedRuns && <span>{runs.length} run{runs.length === 1 ? '' : 's'}</span>}
                  </span>
                </span>
              </button>
              <div
                className="doc-browser-runs"
                id={runsId}
                aria-label={`Extraction runs for ${name}`}
                hidden={!isExpanded}
              >
                <div className="doc-browser-runs-heading">
                  <span>Experiments for this document</span>
                  {hasLoadedRuns && <span className="doc-browser-run-count">{runs.length}</span>}
                </div>
                {isLoadingRuns && <div className="doc-browser-run-message" role="status">Loading extraction runs…</div>}
                {runError && (
                  <div className="doc-browser-run-error" role="alert">
                    <span>{runError}</span>
                    <button type="button" onClick={() => loadDocResults(doc.document_id, true)}>Retry</button>
                  </div>
                )}
                {!isLoadingRuns && !runError && hasLoadedRuns && runs.length === 0 && (
                  <div className="doc-browser-run-message">No extraction runs yet</div>
                )}
                {!isLoadingRuns && runs.map(r => {
                  const isActive = activeResult?.jobId === r.job_id;
                  const modelName = formatRunModel(r.model_id);
                  const completedDate = r.completed_at?.slice(0, 10) || 'Completion date unavailable';
                  return (
                    <button
                      type="button"
                      key={r.job_id}
                      className={`doc-browser-run${isActive ? ' is-active' : ''}`}
                      aria-pressed={isActive}
                      aria-label={`View run: ${modelName}, ${completedDate}`}
                      onClick={() => onSelect({ documentId: r.document_id, jobId: r.job_id })}
                    >
                      <span className="doc-browser-run-branch" aria-hidden="true">└</span>
                      <span className="doc-browser-run-copy">
                        <span className="doc-browser-run-model">{modelName}</span>
                        <span className="doc-browser-run-meta">
                          {r.evidence_count ?? 0} evidence · {r.entity_count ?? 0} entities · {completedDate}
                        </span>
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ── Chat panel ────────────────────────────────────────────────────────────────
function ChatPanel({ documentId, jobId, models }) {
  const [messages, setMessages] = useState([]);
  const [input, setInput] = useState('');
  const [modelId, setModelId] = useState('');
  const [loading, setLoading] = useState(false);
  const bottomRef = useRef(null);

  useEffect(() => { setMessages([]); }, [documentId, jobId]);
  useEffect(() => { bottomRef.current?.scrollIntoView({ behavior:'smooth' }); }, [messages]);
  useEffect(() => { if (models.length && !modelId) setModelId(models[0].model_id); }, [models, modelId]);

  async function send() {
    const q = input.trim();
    if (!q || loading) return;
    setInput('');
    setMessages(m => [...m, { role:'user', text:q }]);
    setLoading(true);
    try {
      const data = await chatWithDocument(documentId, q, modelId, jobId);
      setMessages(m => [...m, { role:'assistant', ...data }]);
    } catch (e) {
      setMessages(m => [...m, { role:'error', text:e.message }]);
    } finally { setLoading(false); }
  }

  const CONF_STYLE = { high:'#e6f4e9|#2d6040', medium:'#fff3e0|#8a5a00', low:'#fde8e4|#963e32', insufficient_evidence:'#eef0ed|#748078' };

  return (
    <div style={{ display:'flex', flexDirection:'column', height:'100%' }}>
      <div style={{ display:'flex', alignItems:'center', gap:8, padding:'8px 12px', borderBottom:'1px solid #e5e9e2', background:'#f8faf6', flexShrink:0 }}>
        <span style={{ color:'#87928b', font:'9px DM Mono, monospace', textTransform:'uppercase' }}>Model</span>
        <select value={modelId} onChange={e => setModelId(e.target.value)}
          style={{ flex:1, padding:'4px 7px', border:'1px solid #d9e1d8', borderRadius:5, font:'10px DM Mono, monospace', color:'#183a30', background:'#fff' }}>
          {models.map(m => <option key={m.model_id} value={m.model_id}>{m.label}</option>)}
        </select>
        {messages.length > 0 && <button onClick={() => setMessages([])} style={{ border:'1px solid #d9e1d8', background:'transparent', padding:'3px 8px', borderRadius:4, font:'9px DM Mono, monospace', cursor:'pointer', color:'#708078' }}>Clear</button>}
      </div>
      <div style={{ flex:1, overflowY:'auto', padding:'10px 12px', display:'flex', flexDirection:'column', gap:9 }}>
        {messages.length === 0 && (
          <div style={{ flex:1, display:'flex', flexDirection:'column', alignItems:'center', justifyContent:'center', gap:8, color:'#87928b', textAlign:'center' }}>
            <div style={{ fontSize:22, opacity:.4 }}>💬</div>
            <div style={{ font:'9px DM Mono, monospace', textTransform:'uppercase', lineHeight:1.7 }}>Ask questions about this document<br />Answers cite extracted evidence</div>
          </div>
        )}
        {messages.map((msg, i) => (
          <div key={i}>
            {msg.role === 'user' && (
              <div style={{ marginLeft:'auto', maxWidth:'85%', padding:'8px 11px', background:'#183a30', color:'#f9f6ee', borderRadius:'10px 10px 2px 10px', font:'12px/1.5 Fraunces, serif' }}>{msg.text}</div>
            )}
            {msg.role === 'assistant' && (
              <div style={{ padding:'10px 12px', border:'1px solid #e5e9e2', borderRadius:9, background:'#fff' }}>
                {msg.confidence && (() => {
                  const [bg, col] = (CONF_STYLE[msg.confidence] || CONF_STYLE.low).split('|');
                  return <span style={{ display:'inline-block', padding:'2px 7px', borderRadius:3, font:'8px DM Mono, monospace', textTransform:'uppercase', marginBottom:7, background:bg, color:col }}>{msg.confidence}</span>;
                })()}
                <p style={{ margin:'0 0 7px', font:'12px/1.6 Fraunces, serif', color:'#183a30' }}>{msg.answer}</p>
                {msg.key_facts?.length > 0 && (
                  <ul style={{ margin:'0 0 7px', paddingLeft:16 }}>
                    {msg.key_facts.map((f, j) => <li key={j} style={{ font:'11px/1.5 DM Mono, monospace', color:'#315641', marginBottom:2 }}>{f}</li>)}
                  </ul>
                )}
                {(msg.cited_evidence_ids?.length > 0 || msg.entities_mentioned?.length > 0) && (
                  <div style={{ display:'flex', flexWrap:'wrap', gap:4, paddingTop:7, borderTop:'1px solid #e5e9e2' }}>
                    {(msg.cited_evidence_ids || []).map((c, j) => <span key={j} style={{ padding:'2px 6px', background:'#f5e6dc', borderRadius:3, font:'8px DM Mono, monospace', color:'#b75335' }}>{c}</span>)}
                    {(msg.entities_mentioned || []).map((e, j) => <span key={j} style={{ padding:'2px 6px', background:'#e6f4e9', borderRadius:3, font:'8px DM Mono, monospace', color:'#2d6040' }}>{e}</span>)}
                  </div>
                )}
              </div>
            )}
            {msg.role === 'error' && <div className="error-bar" style={{ margin:0 }}>{msg.text}</div>}
          </div>
        ))}
        {loading && <div style={{ padding:'9px 12px', border:'1px solid #e5e9e2', borderRadius:9, background:'#fff', color:'#87928b', font:'11px DM Mono, monospace' }}><span className="spinner" />Thinking…</div>}
        <div ref={bottomRef} />
      </div>
      <div style={{ padding:'8px 12px', borderTop:'1px solid #e5e9e2', background:'#f8faf6', flexShrink:0 }}>
        <div style={{ display:'flex', gap:7 }}>
          <textarea rows={2} style={{ flex:1, resize:'none', padding:'8px 10px', border:'1px solid #d9e1d8', borderRadius:7, font:'11px/1.5 DM Mono, monospace', color:'#17211d', outline:'none', background:'#fff' }}
            placeholder="Ask about this document… (Ctrl+Enter)" value={input}
            onChange={e => setInput(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter' && e.ctrlKey) send(); }} />
          <button className="btn-primary" onClick={send} disabled={!input.trim() || loading}
            style={{ flexShrink:0, alignSelf:'flex-end', padding:'8px 14px' }}>
            {loading ? <span className="spinner" /> : '↑'}
          </button>
        </div>
      </div>
    </div>
  );
}

// ── Overview ──────────────────────────────────────────────────────────────────
function Overview({ result }) {
  const du = result.document_understanding || {};
  const counts = [
    { label:'Themes Found', val: result.themes?.filter(t => t.status !== 'NOT_FOUND').length || 0, total:18, color:'#d46a46' },
    { label:'Evidence Items', val: result.evidence?.length || 0, color:'#315641' },
    { label:'Entities', val: result.entities?.length || 0, color:'#2c4fa3' },
    { label:'Relationships', val: result.relationships?.length || 0, color:'#8a5a00' },
    { label:'Events', val: result.events?.length || 0, color:'#5a3a8a' },
    { label:'Governance', val: result.governance_matrix?.length || 0, color:'#2d6040' },
  ];
  return (
    <div style={{ display:'grid', gap:16 }}>
      {Object.keys(du).length > 0 && (
        <div className="card">
          <div className="card-head"><h3>Document Understanding</h3></div>
          <div className="card-body">
            <div style={{ display:'grid', gridTemplateColumns:'repeat(auto-fill, minmax(200px,1fr))', gap:10 }}>
              {Object.entries(du).filter(([, v]) => v).map(([k, v]) => (
                <div key={k} style={{ padding:'10px 12px', background:'#f8faf6', borderRadius:8, border:'1px solid #e5e9e2' }}>
                  <div style={{ color:'#87928b', font:'8px DM Mono, monospace', textTransform:'uppercase', marginBottom:4 }}>{k.replace(/_/g, ' ')}</div>
                  <div style={{ font:'13px/1.4 Fraunces, serif', color:'#183a30' }}>{String(v)}</div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
      <div style={{ display:'grid', gridTemplateColumns:'repeat(3, 1fr)', gap:10 }}>
        {counts.map(({ label, val, total, color }) => (
          <div key={label} style={{ padding:'16px 18px', border:'1px solid #e5e9e2', borderRadius:10, background:'#fff' }}>
            <div style={{ color, font:'500 32px Fraunces, serif', lineHeight:1 }}>
              {val}{total ? <span style={{ color:'#cdd4cd', font:'500 18px Fraunces, serif' }}>/{total}</span> : ''}
            </div>
            <div style={{ color:'#87928b', font:'9px DM Mono, monospace', textTransform:'uppercase', marginTop:6 }}>{label}</div>
          </div>
        ))}
      </div>
    </div>
  );
}

function PageReference({ page, label, text, onOpenSource }) {
  const pageNumber = Number(page);
  if (!Number.isFinite(pageNumber) || pageNumber < 1) return null;

  return (
    <button
      type="button"
      className="relationship-source-link"
      aria-label={`View source page ${pageNumber}${label ? `, ${label}` : ''}`}
      onClick={() => onOpenSource?.({ page: pageNumber, label, text })}
    >
      View source p. {pageNumber}
    </button>
  );
}

// ── Themes ────────────────────────────────────────────────────────────────────
function Themes({ themes, onOpenSource }) {
  if (!themes?.length) return <div className="empty-state"><div className="empty-icon">📋</div><p>No themes extracted</p></div>;
  const order = ['PRESENT','PARTIAL','LIMITED','UNCERTAIN','NOT_FOUND'];
  const sorted = [...themes].sort((a, b) => order.indexOf(a.status) - order.indexOf(b.status));
  const SM = { PRESENT:{bg:'#e6f4e9',color:'#2d6040',dot:'#3e7955'}, PARTIAL:{bg:'#fff3e0',color:'#8a5a00',dot:'#d46a46'}, LIMITED:{bg:'#f3efe3',color:'#826c35',dot:'#b89a50'}, UNCERTAIN:{bg:'#e8f0fe',color:'#2c4fa3',dot:'#5a7fd4'}, NOT_FOUND:{bg:'#eef0ed',color:'#748078',dot:'#b0bab5'} };
  const present = sorted.filter(t => t.status !== 'NOT_FOUND');
  const notFound = sorted.filter(t => t.status === 'NOT_FOUND');
  return (
    <div style={{ display:'grid', gap:10 }}>
      {present.map(t => {
        const m = SM[t.status] || SM.NOT_FOUND;
        return (
          <div key={t.theme_id} style={{ padding:'14px 16px', border:'1px solid #e5e9e2', borderRadius:10, background:'#fff', borderLeft:`4px solid ${m.dot}` }}>
            <div style={{ display:'flex', alignItems:'flex-start', justifyContent:'space-between', gap:12, marginBottom:8 }}>
              <div style={{ display:'flex', alignItems:'center', gap:10 }}>
                <span style={{ color:'#d46a46', font:'600 11px DM Mono, monospace', flexShrink:0 }}>{t.theme_id}</span>
                <span style={{ font:'500 14px Fraunces, serif', color:'#183a30' }}>{t.theme_name}</span>
              </div>
              <span style={{ padding:'3px 9px', borderRadius:4, font:'9px DM Mono, monospace', textTransform:'uppercase', background:m.bg, color:m.color, flexShrink:0 }}>{t.status}</span>
            </div>
            {t.summary && <p style={{ margin:'0 0 8px', font:'13px/1.6 Fraunces, serif', color:'#315641' }}>{t.summary}</p>}
            {t.page_refs?.length > 0 && (
              <div style={{ display:'flex', gap:5, flexWrap:'wrap' }}>
                <span style={{ color:'#87928b', font:'9px DM Mono, monospace' }}>Pages:</span>
                {t.page_refs.map(page => (
                  <PageReference
                    key={page}
                    page={page}
                    label={`theme ${t.theme_id}`}
                    text={t.summary}
                    onOpenSource={onOpenSource}
                  />
                ))}
              </div>
            )}
          </div>
        );
      })}
      {notFound.length > 0 && (
        <details style={{ marginTop:4 }}>
          <summary style={{ cursor:'pointer', color:'#87928b', font:'10px DM Mono, monospace', textTransform:'uppercase', padding:'8px 0', userSelect:'none' }}>
            {notFound.length} themes not found in this document
          </summary>
          <div style={{ display:'flex', flexWrap:'wrap', gap:6, marginTop:8 }}>
            {notFound.map(t => <span key={t.theme_id} style={{ padding:'4px 10px', background:'#eef0ed', borderRadius:4, font:'10px DM Mono, monospace', color:'#748078' }}>{t.theme_id} · {t.theme_name}</span>)}
          </div>
        </details>
      )}
    </div>
  );
}

// ── Evidence ──────────────────────────────────────────────────────────────────
function Evidence({ evidence, onOpenSource }) {
  const [filter, setFilter] = useState('');
  const [search, setSearch] = useState('');
  if (!evidence?.length) return <div className="empty-state"><div className="empty-icon">📄</div><p>No evidence extracted</p></div>;
  const themeIds = [...new Set(evidence.map(e => e.theme_id))].sort();
  const filtered = evidence.filter(e => {
    const matchTheme = !filter || e.theme_id === filter;
    const matchSearch = !search || e.statement?.toLowerCase().includes(search.toLowerCase()) || e.quotation?.toLowerCase().includes(search.toLowerCase());
    return matchTheme && matchSearch;
  });
  return (
    <div>
      <div style={{ display:'flex', gap:8, marginBottom:12, flexWrap:'wrap', alignItems:'center' }}>
        <input style={{ padding:'6px 10px', border:'1px solid #d9e1d8', borderRadius:6, font:'11px DM Mono, monospace', color:'#183a30', background:'#fff', minWidth:200 }}
          placeholder="Search evidence…" value={search} onChange={e => setSearch(e.target.value)} />
        <button className={`btn-ghost${!filter?' active':''}`} style={{ padding:'4px 10px', fontSize:9 }} onClick={() => setFilter('')}>All ({evidence.length})</button>
        {themeIds.map(tid => <button key={tid} className={`btn-ghost${filter===tid?' active':''}`} style={{ padding:'4px 10px', fontSize:9 }} onClick={() => setFilter(tid)}>{tid}</button>)}
      </div>
      <div style={{ color:'#87928b', font:'9px DM Mono, monospace', marginBottom:10 }}>{filtered.length} items</div>
      <div style={{ display:'grid', gap:10 }}>
        {filtered.map(e => (
          <div key={e.evidence_id} style={{ padding:'14px 16px', border:'1px solid #e5e9e2', borderLeft:'3px solid #d46a46', borderRadius:9, background:'#fff' }}>
            <div style={{ display:'flex', gap:7, flexWrap:'wrap', marginBottom:10 }}>
              <span style={{ padding:'2px 7px', background:'#f5e6dc', borderRadius:3, font:'9px DM Mono, monospace', color:'#b75335' }}>{e.evidence_id}</span>
              <span style={{ padding:'2px 7px', background:'#e6f4e9', borderRadius:3, font:'9px DM Mono, monospace', color:'#2d6040' }}>{e.theme_id}</span>
              <PageReference
                page={e.page}
                label={e.evidence_id}
                text={e.statement || e.quotation}
                onOpenSource={onOpenSource}
              />
              <span style={{ padding:'2px 7px', background:'#eef0ed', borderRadius:3, font:'9px DM Mono, monospace', color:'#748078' }}>{Math.round((e.confidence||0)*100)}% conf</span>
            </div>
            <p style={{ margin:'0 0 10px', font:'500 14px/1.55 Fraunces, serif', color:'#183a30' }}>{e.statement}</p>
            <blockquote style={{ margin:0, padding:'8px 12px', background:'#f8faf6', borderLeft:'2px solid #cdd4cd', color:'#4e6959', font:'12px/1.6 DM Mono, monospace', fontStyle:'italic', borderRadius:'0 6px 6px 0' }}>
              "{e.quotation}"
            </blockquote>
          </div>
        ))}
      </div>
    </div>
  );
}

// ── Entities ──────────────────────────────────────────────────────────────────
function Entities({ entities, onOpenSource }) {
  const [filter, setFilter] = useState('');
  const [search, setSearch] = useState('');
  if (!entities?.length) return <div className="empty-state"><div className="empty-icon">🏛️</div><p>No entities extracted</p></div>;
  const types = [...new Set(entities.map(e => e.entity_type))].sort();
  const TC = { person:'#2c4fa3', officer:'#5a3a8a', institution:'#183a30', community:'#2d6040', village:'#8a5a00', location:'#315641', water_body:'#1a6080', land:'#826c35', infrastructure:'#4a4a4a', event:'#963e32' };
  const filtered = entities.filter(e => {
    const matchType = !filter || e.entity_type === filter;
    const matchSearch = !search || e.name?.toLowerCase().includes(search.toLowerCase());
    return matchType && matchSearch;
  });
  return (
    <div>
      <div style={{ display:'flex', gap:8, marginBottom:12, flexWrap:'wrap', alignItems:'center' }}>
        <input style={{ padding:'6px 10px', border:'1px solid #d9e1d8', borderRadius:6, font:'11px DM Mono, monospace', color:'#183a30', background:'#fff', minWidth:180 }}
          placeholder="Search entities…" value={search} onChange={e => setSearch(e.target.value)} />
        <button className={`btn-ghost${!filter?' active':''}`} style={{ padding:'4px 10px', fontSize:9 }} onClick={() => setFilter('')}>All</button>
        {types.map(t => <button key={t} className={`btn-ghost${filter===t?' active':''}`} style={{ padding:'4px 10px', fontSize:9 }} onClick={() => setFilter(t)}>{t}</button>)}
      </div>
      <div style={{ display:'grid', gridTemplateColumns:'repeat(auto-fill, minmax(200px,1fr))', gap:9 }}>
        {filtered.map(e => {
          const col = TC[e.entity_type] || '#183a30';
          return (
            <div key={e.entity_id} style={{ padding:'12px 14px', border:'1px solid #e5e9e2', borderRadius:9, background:'#fff', borderTop:`3px solid ${col}` }}>
              <div style={{ color:col, font:'8px DM Mono, monospace', textTransform:'uppercase', marginBottom:4 }}>{e.entity_type}</div>
              <div style={{ font:'500 13px Fraunces, serif', color:'#183a30', overflowWrap:'anywhere' }}>{e.name}</div>
              {e.description && <div style={{ color:'#66766e', font:'11px/1.5 DM Mono, monospace', marginTop:5 }}>{e.description}</div>}
              {e.pages?.length > 0 && (
                <div style={{ display:'flex', alignItems:'center', gap:5, flexWrap:'wrap', color:'#87928b', font:'9px DM Mono, monospace', marginTop:5 }}>
                  <span>Pages:</span>
                  {e.pages.map(page => (
                    <PageReference
                      key={page}
                      page={page}
                      label={`entity ${e.name}`}
                      text={e.description}
                      onOpenSource={onOpenSource}
                    />
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ── Relationships — grouped by subject ───────────────────────────────────────
function Relationships({ result, onOpenSource }) {
  const [search, setSearch] = useState('');
  const relationships = result.relationships || [];
  const events = result.events || [];
  const entities = result.entities || [];
  if (!relationships.length && !events.length && !entities.length) return <div className="empty-state"><div className="empty-icon">🔗</div><p>No relationships, events, or entities extracted</p></div>;
  const filtered = relationships.filter(r =>
    !search || [r.subject, r.action, r.object, r.quotation].join(' ').toLowerCase().includes(search.toLowerCase())
  );
  const filteredEvents = events.filter(event =>
    !search || [event.date, event.description, event.location, ...(event.actors || [])]
      .join(' ').toLowerCase().includes(search.toLowerCase())
  );
  const filteredEntities = entities.filter(entity =>
    !search || [entity.name, entity.entity_type, entity.description].join(' ').toLowerCase().includes(search.toLowerCase())
  );
  const bySubject = {};
  filtered.forEach(r => { if (!bySubject[r.subject]) bySubject[r.subject] = []; bySubject[r.subject].push(r); });
  return (
    <div>
      <RelationshipMap
        relationships={filtered}
        events={filteredEvents}
        entities={filteredEntities}
        result={result}
        search={search}
      />
      <div style={{ display:'flex', gap:8, marginBottom:14, alignItems:'center' }}>
        <input style={{ padding:'6px 10px', border:'1px solid #d9e1d8', borderRadius:6, font:'11px DM Mono, monospace', color:'#183a30', background:'#fff', minWidth:220 }}
          placeholder="Search relationships…" value={search} onChange={e => setSearch(e.target.value)} />
        <span style={{ color:'#87928b', font:'9px DM Mono, monospace' }}>{filtered.length} relationships · {filteredEvents.length} events</span>
      </div>
      {filtered.length > 0 && <div style={{ display:'grid', gap:12 }}>
        {Object.entries(bySubject).map(([subject, rels]) => (
          <div key={subject} style={{ border:'1px solid #e5e9e2', borderRadius:10, overflow:'hidden', background:'#fff' }}>
            <div style={{ padding:'10px 14px', background:'#f0f5ef', borderBottom:'1px solid #e5e9e2', display:'flex', alignItems:'center', gap:8 }}>
              <span style={{ width:8, height:8, borderRadius:'50%', background:'#183a30', flexShrink:0, display:'inline-block' }} />
              <span style={{ font:'500 13px Fraunces, serif', color:'#183a30' }}>{subject}</span>
            </div>
            <div style={{ padding:'6px 0' }}>
              {rels.map(r => (
                <div key={r.rel_id} style={{ padding:'8px 14px 8px 22px', borderBottom:'1px solid #f0f5ef' }}>
                  <div style={{ display:'flex', alignItems:'center', gap:8, flexWrap:'wrap', marginBottom:5 }}>
                    <span style={{ padding:'2px 8px', background:'#fff3e0', borderRadius:3, font:'9px DM Mono, monospace', color:'#8a5a00' }}>{r.action}</span>
                    <span style={{ color:'#87928b', font:'9px DM Mono, monospace' }}>→</span>
                    <span style={{ font:'500 12px Fraunces, serif', color:'#315641' }}>{r.object}</span>
                    <span style={{ marginLeft:'auto' }}>
                      <PageReference
                        page={r.page}
                        label={r.rel_id}
                        text={r.quotation}
                        onOpenSource={onOpenSource}
                      />
                    </span>
                  </div>
                  {r.quotation && (
                    <blockquote style={{ margin:0, padding:'5px 10px', background:'#f8faf6', borderLeft:'2px solid #cdd4cd', color:'#4e6959', font:'11px/1.5 DM Mono, monospace', fontStyle:'italic', borderRadius:'0 5px 5px 0' }}>
                      "{r.quotation}"
                    </blockquote>
                  )}
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>}
      {!filtered.length && !filteredEvents.length && !filteredEntities.length && (
        <div className="empty-state"><p>No matching relationships or events</p></div>
      )}
    </div>
  );
}

// ── Timeline — grouped by date with bullet points ────────────────────────────
function Events({ events, onOpenSource }) {
  if (!events?.length) return <div className="empty-state"><div className="empty-icon">📅</div><p>No events extracted</p></div>;
  const byDate = {};
  [...events].sort((a, b) => (a.date || 'zzz').localeCompare(b.date || 'zzz')).forEach(e => {
    const key = e.date || 'Undated';
    if (!byDate[key]) byDate[key] = [];
    byDate[key].push(e);
  });
  return (
    <div style={{ position:'relative', paddingLeft:24 }}>
      <div style={{ position:'absolute', left:8, top:0, bottom:0, width:2, background:'#d9e1d8', borderRadius:2 }} />
      {Object.entries(byDate).map(([date, evs]) => (
        <div key={date} style={{ position:'relative', marginBottom:22 }}>
          <div style={{ position:'absolute', left:-20, top:4, width:12, height:12, borderRadius:'50%', background:'#d46a46', border:'2px solid #fffaf3', boxShadow:'0 0 0 2px #d46a46' }} />
          <div style={{ padding:'12px 16px', border:'1px solid #e5e9e2', borderRadius:10, background:'#fff' }}>
            <div style={{ font:'600 12px DM Mono, monospace', color:'#d46a46', textTransform:'uppercase', letterSpacing:'.05em', marginBottom:10 }}>{date}</div>
            <ul style={{ margin:0, paddingLeft:16, display:'grid', gap:8 }}>
              {evs.map(e => (
                <li key={e.event_id} style={{ font:'13px/1.55 Fraunces, serif', color:'#183a30' }}>
                  <span style={{ fontWeight:500 }}>{e.description}</span>
                  {e.location && <span style={{ color:'#708078', font:'11px DM Mono, monospace' }}> · 📍 {e.location}</span>}
                  {e.actors?.length > 0 && <span style={{ color:'#708078', font:'11px DM Mono, monospace' }}> · 👤 {e.actors.join(', ')}</span>}
                  <PageReference
                    page={e.page}
                    label={e.event_id}
                    text={e.quotation || e.description}
                    onOpenSource={onOpenSource}
                  />
                </li>
              ))}
            </ul>
          </div>
        </div>
      ))}
    </div>
  );
}

// ── Governance matrix ─────────────────────────────────────────────────────────
function Governance({ matrix, onOpenSource }) {
  if (!matrix?.length) return <div className="empty-state"><div className="empty-icon">⚖️</div><p>No governance data extracted</p></div>;
  return (
    <div style={{ display:'grid', gap:10 }}>
      {matrix.map(row => (
        <div key={row.matrix_id} style={{ padding:'14px 16px', border:'1px solid #e5e9e2', borderRadius:10, background:'#fff' }}>
          <div style={{ display:'flex', alignItems:'center', gap:10, marginBottom:10 }}>
            <span style={{ padding:'3px 9px', background:'#183a30', color:'#f9f6ee', borderRadius:4, font:'9px DM Mono, monospace', textTransform:'uppercase' }}>{row.resource}</span>
            <PageReference
              page={row.page}
              label={row.matrix_id}
              text={row.arrangement}
              onOpenSource={onOpenSource}
            />
          </div>
          <div style={{ display:'grid', gridTemplateColumns:'repeat(auto-fill, minmax(180px,1fr))', gap:8 }}>
            {[['Actor / Institution', row.actor], ['Arrangement', row.arrangement]].filter(([, v]) => v).map(([label, val]) => (
              <div key={label} style={{ padding:'8px 10px', background:'#f8faf6', borderRadius:7, border:'1px solid #e5e9e2' }}>
                <div style={{ color:'#87928b', font:'8px DM Mono, monospace', textTransform:'uppercase', marginBottom:3 }}>{label}</div>
                <div style={{ font:'12px/1.5 Fraunces, serif', color:'#183a30' }}>{val}</div>
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

// ── Main ResultsTab ───────────────────────────────────────────────────────────
const TABS = [
  { id:'overview', label:'Overview' },
  { id:'themes', label:'Themes' },
  { id:'evidence', label:'Evidence' },
  { id:'entities', label:'Entities' },
  { id:'relations', label:'Relationships' },
  { id:'events', label:'Timeline' },
  { id:'governance', label:'Governance' },
];

function SourcePagePanel({ documentId, documentName, selection, onClose }) {
  const [source, setSource] = useState({ url: '', loading: true, error: '' });
  const [previewStatus, setPreviewStatus] = useState('loading');

  useEffect(() => {
    let active = true;
    setSource({ url: '', loading: true, error: '' });
    fetchSourceDocument(documentId)
      .then(data => {
        if (!data.s3_presigned_url) {
          throw new Error('The OCR service did not return a source document URL.');
        }
        if (active) setSource({ url: data.s3_presigned_url, loading: false, error: '' });
      })
      .catch(error => {
        if (active) setSource({ url: '', loading: false, error: error.message });
      });
    return () => { active = false; };
  }, [documentId]);

  useEffect(() => {
    if (!source.url) return undefined;
    setPreviewStatus('loading');
    const timeout = setTimeout(() => {
      setPreviewStatus(current => current === 'loading' ? 'slow' : current);
    }, 20000);
    return () => clearTimeout(timeout);
  }, [source.url, selection.page]);

  const pageUrl = source.url ? `${source.url}#page=${selection.page}` : '';
  const isImage = /\.(png|jpe?g|gif|webp)(?:$|[?#])/i.test(documentName || '');

  return (
    <aside className="source-page-panel" aria-label="Source document preview">
      <header className="source-page-panel-header">
        <div>
          <h2>Source page {selection.page}</h2>
          <p>{documentName || 'Original document'}{selection.label ? ` · ${selection.label}` : ''}</p>
        </div>
        <button type="button" className="btn-ghost" onClick={onClose} aria-label="Close source preview">
          Close
        </button>
      </header>
      {selection.text && <p className="source-page-context">{selection.text}</p>}
      {source.loading && <div className="relationship-source-status" role="status">Loading source document…</div>}
      {source.error && <div className="relationship-source-error" role="alert">{source.error}</div>}
      {source.url && (
        <>
          <a className="source-page-open-original" href={pageUrl} target="_blank" rel="noopener noreferrer">
            Open original in a new tab ↗
          </a>
          {previewStatus === 'loading' && <div className="source-preview-message" role="status">Loading PDF preview…</div>}
          {previewStatus === 'slow' && <div className="source-preview-message" role="status">Preview is taking longer than expected. You can open the original document above.</div>}
          {previewStatus === 'error' && <div className="source-preview-message is-error" role="alert">Could not load the preview from S3. Try opening the original document above.</div>}
          {isImage ? (
            <img
              className="source-page-document"
              src={source.url}
              alt={`${documentName || 'Source document'} page ${selection.page}`}
              onLoad={() => setPreviewStatus('loaded')}
              onError={() => setPreviewStatus('error')}
            />
          ) : (
            <iframe
              className="source-page-document"
              title={`${documentName || 'Source document'} page ${selection.page}`}
              src={pageUrl}
              onLoad={() => setPreviewStatus('loaded')}
              onError={() => setPreviewStatus('error')}
            />
          )}
        </>
      )}
    </aside>
  );
}

export default function ResultsTab({ initialResult, onResultChange }) {
  const [activeResult, setActiveResult] = useState(initialResult);
  const [result, setResult] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [activeTab, setActiveTab] = useState('overview');
  const [models, setModels] = useState([]);
  const [showChat, setShowChat] = useState(false);
  const [documentSidebarWidth, setDocumentSidebarWidth] = useState(260);
  const [chatPanelWidth, setChatPanelWidth] = useState(360);
  const [sourceSelection, setSourceSelection] = useState(null);

  useEffect(() => { fetchExtractionModels().then(setModels).catch(() => {}); }, []);

  function handleSelect(v) {
    setActiveResult(v);
    setSourceSelection(null);
    onResultChange?.(v);
    setActiveTab('overview');
    setShowChat(false);
  }

  const closeSourceViewer = useCallback(() => setSourceSelection(null), []);

  function handleOpenSource(selection) {
    if (!activeResult?.documentId || !selection?.page) return;
    setSourceSelection(selection);
  }

  useEffect(() => {
    if (!activeResult?.documentId || !activeResult?.jobId) return;
    setLoading(true); setError(''); setResult(null);
    fetchFullResult(activeResult.documentId, activeResult.jobId)
      .then(r => { setResult(r); setLoading(false); })
      .catch(e => { setError(e.message); setLoading(false); });
  }, [activeResult?.documentId, activeResult?.jobId]);

  const tabContent = result ? {
    overview:   <Overview result={result} />,
    themes:     <Themes themes={result.themes} onOpenSource={handleOpenSource} />,
    evidence:   <Evidence evidence={result.evidence} onOpenSource={handleOpenSource} />,
    entities:   <Entities entities={result.entities} onOpenSource={handleOpenSource} />,
    relations:  <Relationships result={result} onOpenSource={handleOpenSource} />,
    events:     <Events events={result.events} onOpenSource={handleOpenSource} />,
    governance: <Governance matrix={result.governance_matrix} onOpenSource={handleOpenSource} />,
  } : {};

  return (
    <div className="results-layout" style={{ '--documents-width': `${documentSidebarWidth}px` }}>
      {/* Sidebar */}
      <div className="results-sidebar">
        <div style={{ padding:'12px 14px', borderBottom:'1px solid #e5e9e2', flexShrink:0 }}>
          <p className="section-kicker" style={{ margin:0 }}>Processed Documents</p>
          <div style={{ font:'500 13px Fraunces, serif', color:'#183a30', marginTop:3 }}>Select a run to view</div>
        </div>
        <div style={{ flex:1, overflow:'hidden' }}>
          <DocBrowser activeResult={activeResult} onSelect={handleSelect} />
        </div>
      </div>
      <ResizeHandle
        value={documentSidebarWidth}
        min={210}
        max={440}
        onChange={setDocumentSidebarWidth}
        label="Resize document list"
        className="results-documents-resize"
      />

      {/* Main content */}
      <div className="results-main">
        {!activeResult && (
          <div className="empty-state" style={{ flex:1 }}>
            <div className="empty-icon">🔍</div>
            <p>Select a document run from the sidebar</p>
            <p style={{ fontSize:9, marginTop:4 }}>Or go to Extract tab to process a new document</p>
          </div>
        )}

        {activeResult && (
          <>
            {result && (
              <div style={{ padding:'12px 18px', borderBottom:'1px solid #e5e9e2', background:'#fafaf7', flexShrink:0 }}>
                <div style={{ display:'flex', alignItems:'flex-start', justifyContent:'space-between', gap:12 }}>
                  <div>
                    <div style={{ font:'500 15px Fraunces, serif', color:'#183a30' }}>{result.doc_name || result.ocr_filename}</div>
                    <div style={{ display:'flex', gap:7, marginTop:5, flexWrap:'wrap' }}>
                      {result.doc_tag && <span className="tag tag-accent">{result.doc_tag}</span>}
                      <span className="tag tag-grey">{result.model_id?.split('.').pop()?.replace(/-v\d.*/,'')}</span>
                      <span className="tag tag-grey">{result.total_pages} pages</span>
                      <span className="tag tag-grey">{result.chunk_count} chunks</span>
                      <span className="tag tag-grey">{result.completed_at?.slice(0,10)}</span>
                    </div>
                  </div>
                  <button className={showChat ? 'btn-primary' : 'btn-ghost'} onClick={() => setShowChat(s => !s)} style={{ flexShrink:0, padding:'7px 14px', fontSize:10 }}>
                    {showChat ? '✕ Close Chat' : '💬 Chat'}
                  </button>
                </div>
              </div>
            )}

            {loading && <div className="status-bar" style={{ margin:20 }}><span className="spinner" />Loading result…</div>}
            {error && <div className="error-bar" style={{ margin:20 }}>{error}</div>}

            {result && (
              <div
                className={`results-content${showChat ? ' has-chat' : ''}${sourceSelection ? ' has-source' : ''}`}
                style={{ '--chat-width': `${chatPanelWidth}px` }}
              >
                <div className="results-tab-content">
                  <div style={{ display:'flex', gap:3, borderBottom:'1px solid #d9d7cd', margin:'12px 0 16px', flexWrap:'wrap' }}>
                    {TABS.map(t => (
                      <button key={t.id} className={`tab${activeTab===t.id?' active':''}`} onClick={() => setActiveTab(t.id)}>{t.label}</button>
                    ))}
                  </div>
                  {tabContent[activeTab]}
                </div>

                {sourceSelection && (
                  <SourcePagePanel
                    documentId={activeResult.documentId}
                    documentName={result.ocr_filename || result.doc_name}
                    selection={sourceSelection}
                    onClose={closeSourceViewer}
                  />
                )}

                {showChat && !sourceSelection && (
                  <ResizeHandle
                    value={chatPanelWidth}
                    min={280}
                    max={600}
                    onChange={setChatPanelWidth}
                    label="Resize document chat panel"
                    reverse
                    className="results-chat-resize"
                  />
                )}

                {showChat && !sourceSelection && (
                  <div className="results-chat-panel">
                    <div style={{ padding:'10px 14px', borderBottom:'1px solid #e5e9e2', background:'#f8faf6', flexShrink:0 }}>
                      <div style={{ font:'500 13px Fraunces, serif', color:'#183a30' }}>Chat with Document</div>
                      <div style={{ color:'#87928b', font:'9px DM Mono, monospace', marginTop:2 }}>Evidence-grounded answers</div>
                    </div>
                    <div style={{ flex:1, minHeight:0 }}>
                      <ChatPanel documentId={activeResult.documentId} jobId={activeResult.jobId} models={models} />
                    </div>
                  </div>
                )}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
