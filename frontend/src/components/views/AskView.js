import React, { useEffect, useRef, useState } from 'react';
import Icon from '../Icon';
import { chatWithDocument } from '../../api';
import { docTitle } from '../../lib/format';

const SUGGESTIONS = [
  'Summarise the main water-governance arrangements described.',
  'Which officials or institutions appear most often, and in what roles?',
  'What dated events are recorded, in chronological order?',
  'What evidence is there about irrigation tanks and their maintenance?',
];

/** Evidence-grounded Q&A over one extraction run, in a chat layout. */
export default function AskView({ doc, run, result, models, onCite }) {
  const [messages, setMessages] = useState([]);
  const [input, setInput] = useState('');
  const [modelId, setModelId] = useState('');
  const [loading, setLoading] = useState(false);
  const endRef = useRef(null);

  useEffect(() => { setMessages([]); }, [doc?.document_id, run?.job_id]);
  useEffect(() => { if (!modelId && models.length) setModelId(models[0].model_id); }, [models, modelId]);
  useEffect(() => { endRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' }); }, [messages, loading]);

  async function send(q = input) {
    const question = q.trim();
    if (!question || loading) return;
    setInput('');
    setMessages(m => [...m, { role: 'user', text: question }]);
    setLoading(true);
    try {
      const data = await chatWithDocument(doc.document_id, question, modelId, run?.job_id);
      setMessages(m => [...m, { role: 'assistant', ...data }]);
    } catch (e) {
      setMessages(m => [...m, { role: 'error', text: e.message }]);
    } finally { setLoading(false); }
  }

  const evidenceById = Object.fromEntries((result?.evidence || []).map(e => [e.evidence_id, e]));
  const openCite = c => c?.page && onCite({ page: Number(c.page), label: c.source_id, text: c.quotation || '' });

  return (
    <div className="ask-view">
      <div className="ask-scroll">
        <div className="ask-column">
          {messages.length === 0 && (
            <div className="ask-empty">
              <div className="ask-mark"><Icon name="sparkle" size={22} /></div>
              <h2>Ask about {docTitle(doc)}</h2>
              <p>Answers search every page of the document (text, tables and layout) plus {run ? "this run's" : 'any'} extracted evidence, and cite each source so you can check it on the page.</p>
              <div className="suggestions">
                {SUGGESTIONS.map(s => (
                  <button key={s} type="button" onClick={() => send(s)}>{s}</button>
                ))}
              </div>
            </div>
          )}
          {messages.map((m, i) => (
            <div key={i} className={`msg msg-${m.role}`}>
              {m.role === 'user' && <div className="bubble">{m.text}</div>}
              {m.role === 'error' && <div className="bubble error">{m.text}</div>}
              {m.role === 'assistant' && (
                <div className="answer">
                  {m.confidence && <span className={`pill conf-${m.confidence}`}>{String(m.confidence).replace(/_/g, ' ')} confidence</span>}
                  <p className="answer-text">{withCitations(m.answer, m.citations, cite => openCite(cite))}</p>
                  {m.key_facts?.length > 0 && <ul>{m.key_facts.map((f, j) => <li key={j}>{withCitations(f, m.citations, openCite)}</li>)}</ul>}
                  {m.citations?.length > 0 && (
                    <ol className="cite-list">
                      {m.citations.map(c => (
                        <li key={c.source_id}>
                          <button type="button" className="cite-head" onClick={() => openCite(c)} disabled={!c.page}>
                            <b>{c.source_id}</b>
                            <span className="grow">{c.kind === 'evidence' && c.evidence_id ? `Evidence ${c.evidence_id}` : 'Page text'}{c.tables?.length ? ` · table ${c.tables.join(', ')}` : ''}</span>
                            <span className="page-chip">p.{c.page}{c.printed_page ? ` (printed ${c.printed_page})` : ''}</span>
                          </button>
                          {c.quotation && <blockquote className="quote small">“{c.quotation}” <span className="verified" title="Quotation found word-for-word in the source"><Icon name="check" size={11} /> verified</span></blockquote>}
                        </li>
                      ))}
                    </ol>
                  )}
                  {!m.citations?.length && m.cited_evidence_ids?.length > 0 && (
                    <div className="chip-row wrap">
                      {m.cited_evidence_ids.map(id => {
                        const ev = evidenceById[id];
                        return (
                          <button key={id} type="button" className="page-chip" disabled={!ev?.page}
                            onClick={() => ev && onCite({ page: ev.page, label: id, text: ev.quotation || ev.statement })}
                            title={ev?.statement || id}>
                            <Icon name="quote" size={12} /> {id}{ev?.page ? ` · p.${ev.page}` : ''}
                          </button>
                        );
                      })}
                    </div>
                  )}
                  {m.entities_mentioned?.length > 0 && (
                    <div className="chip-row wrap">{m.entities_mentioned.map(e => <span key={e} className="meta-tag">{e}</span>)}</div>
                  )}
                  {m.sources_considered && <p className="answer-foot">Searched {m.sources_considered.pages} pages and {m.sources_considered.evidence} evidence items.</p>}
                </div>
              )}
            </div>
          ))}
          {loading && <div className="msg msg-assistant"><div className="answer thinking"><span className="spinner" /> Reading the evidence…</div></div>}
          <div ref={endRef} />
        </div>
      </div>
      <div className="composer-wrap">
        <form className="composer" onSubmit={e => { e.preventDefault(); send(); }}>
          <textarea
            rows={2}
            value={input}
            onChange={e => setInput(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } }}
            placeholder="Ask a research question… (Enter to send, Shift+Enter for a new line)"
          />
          <div className="composer-foot">
            <select className="mini-select" value={modelId} onChange={e => setModelId(e.target.value)} aria-label="Answer model">
              {models.map(m => <option key={m.model_id} value={m.model_id}>{m.label}</option>)}
            </select>
            {messages.length > 0 && <button type="button" className="btn-quiet" onClick={() => setMessages([])}>Clear</button>}
            <button type="submit" className="send-btn" disabled={!input.trim() || loading} aria-label="Send">
              <Icon name="send" size={15} />
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

/** Turn "[S3]" markers in an answer into small buttons that open the cited page. */
function withCitations(text, citations, onClick) {
  if (!text) return null;
  const byId = Object.fromEntries((citations || []).map(c => [c.source_id, c]));
  return String(text).split(/(\[S\d+\])/g).map((part, i) => {
    const id = part.match(/^\[(S\d+)\]$/)?.[1];
    if (!id) return part;
    const c = byId[id];
    return (
      <button key={i} type="button" className="cite-mark" disabled={!c} onClick={() => onClick(c)} title={c ? `Page ${c.page}` : id}>
        {id.slice(1)}
      </button>
    );
  });
}
