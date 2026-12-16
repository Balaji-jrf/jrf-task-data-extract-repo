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
    if (!question || loading || !run) return;
    setInput('');
    setMessages(m => [...m, { role: 'user', text: question }]);
    setLoading(true);
    try {
      const data = await chatWithDocument(doc.document_id, question, modelId, run.job_id);
      setMessages(m => [...m, { role: 'assistant', ...data }]);
    } catch (e) {
      setMessages(m => [...m, { role: 'error', text: e.message }]);
    } finally { setLoading(false); }
  }

  const evidenceById = Object.fromEntries((result?.evidence || []).map(e => [e.evidence_id, e]));

  return (
    <div className="ask-view">
      <div className="ask-scroll">
        <div className="ask-column">
          {messages.length === 0 && (
            <div className="ask-empty">
              <div className="ask-mark"><Icon name="sparkle" size={22} /></div>
              <h2>Ask about {docTitle(doc)}</h2>
              <p>Answers are grounded in this run's extracted evidence and cite it, so you can check every claim against the page.</p>
              <div className="suggestions">
                {SUGGESTIONS.map(s => (
                  <button key={s} type="button" onClick={() => send(s)} disabled={!run}>{s}</button>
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
                  <p>{m.answer}</p>
                  {m.key_facts?.length > 0 && <ul>{m.key_facts.map((f, j) => <li key={j}>{f}</li>)}</ul>}
                  {(m.cited_evidence_ids?.length > 0 || m.entities_mentioned?.length > 0) && (
                    <div className="chip-row wrap">
                      {(m.cited_evidence_ids || []).map(id => {
                        const ev = evidenceById[id];
                        return (
                          <button key={id} type="button" className="page-chip" disabled={!ev?.page}
                            onClick={() => ev && onCite({ page: ev.page, label: id, text: ev.quotation || ev.statement })}
                            title={ev?.statement || id}>
                            <Icon name="quote" size={12} /> {id}{ev?.page ? ` · p.${ev.page}` : ''}
                          </button>
                        );
                      })}
                      {(m.entities_mentioned || []).map(e => <span key={e} className="meta-tag">{e}</span>)}
                    </div>
                  )}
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
            placeholder={run ? 'Ask a research question… (Enter to send, Shift+Enter for a new line)' : 'Run an extraction first to ask questions'}
            disabled={!run}
          />
          <div className="composer-foot">
            <select className="mini-select" value={modelId} onChange={e => setModelId(e.target.value)} aria-label="Answer model">
              {models.map(m => <option key={m.model_id} value={m.model_id}>{m.label}</option>)}
            </select>
            {messages.length > 0 && <button type="button" className="btn-quiet" onClick={() => setMessages([])}>Clear</button>}
            <button type="submit" className="send-btn" disabled={!input.trim() || loading || !run} aria-label="Send">
              <Icon name="send" size={15} />
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
