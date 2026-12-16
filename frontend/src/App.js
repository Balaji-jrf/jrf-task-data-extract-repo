import React, { useCallback, useEffect, useState } from 'react';
import './App.css';
import { fetchDocuments, fetchExtractionModels } from './api';
import { isEmbedded, useEmbeddedSession } from './lib/embed';
import { useResult, useRuns } from './lib/useResult';
import { docTitle } from './lib/format';
import Icon, { IconButton } from './components/Icon';
import Sidebar from './components/Sidebar';
import NewExtraction from './components/NewExtraction';
import LibraryView from './components/views/LibraryView';
import ResultsView from './components/views/ResultsView';
import ReaderView from './components/views/ReaderView';
import CompareView from './components/views/CompareView';
import AskView from './components/views/AskView';
import EvaluationView from './components/views/EvaluationView';

const VIEWS = [
  { id: 'results', label: 'Results', icon: 'layers' },
  { id: 'reader', label: 'Reader', icon: 'book' },
  { id: 'compare', label: 'Compare', icon: 'columns' },
  { id: 'ask', label: 'Ask', icon: 'chat' },
  { id: 'evaluate', label: 'Evaluate', icon: 'scale' },
];

const STORE = 'jrf_extraction_ui';
function loadState() { try { return JSON.parse(localStorage.getItem(STORE)) || {}; } catch { return {}; } }

export default function App() {
  const saved = loadState();
  const session = useEmbeddedSession();
  const [docs, setDocs] = useState([]);
  const [docsState, setDocsState] = useState({ loading: true, error: '' });
  const [models, setModels] = useState([]);
  const [documentId, setDocumentId] = useState(saved.documentId || '');
  const [jobId, setJobId] = useState(saved.jobId || '');
  const [view, setView] = useState(saved.view || 'results');
  const [section, setSection] = useState('overview');
  const [source, setSource] = useState(null);
  const [readerPage, setReaderPage] = useState(1);
  const narrow = () => typeof window !== 'undefined' && window.innerWidth <= 900;
  const [sidebarOpen, setSidebarOpen] = useState(() => !narrow());
  const [dialog, setDialog] = useState(false);
  const [runsKey, setRunsKey] = useState(0);
  const [evalHome, setEvalHome] = useState(!!saved.evalHome);
  const [reviewer, setReviewerState] = useState(() => { try { return localStorage.getItem('jrf_reviewer') || ''; } catch { return ''; } });
  const setReviewer = name => { setReviewerState(name); try { localStorage.setItem('jrf_reviewer', name); } catch { /* quota */ } };
  useEffect(() => { if (!reviewer && session?.username) setReviewerState(session.username); }, [session, reviewer]);

  const loadDocs = useCallback(() => {
    setDocsState({ loading: true, error: '' });
    fetchDocuments()
      .then(d => { setDocs(d); setDocsState({ loading: false, error: '' }); })
      .catch(e => setDocsState({ loading: false, error: e.message }));
  }, []);

  // Wait for the parent's token when embedded; load immediately otherwise.
  useEffect(() => {
    if (isEmbedded && !session) {
      const t = setTimeout(loadDocs, 1500); // fall back if no handshake arrives
      return () => clearTimeout(t);
    }
    loadDocs();
    fetchExtractionModels().then(setModels).catch(() => {});
    return undefined;
  }, [session, loadDocs]);

  useEffect(() => {
    try { localStorage.setItem(STORE, JSON.stringify({ documentId, jobId, view, evalHome })); } catch { /* quota */ }
  }, [documentId, jobId, view, evalHome]);

  const doc = docs.find(d => d.document_id === documentId);
  const { runs, loading: runsLoading } = useRuns(documentId, runsKey);
  const run = runs.find(r => r.job_id === jobId);
  const { result, loading: resultLoading, error: resultError } = useResult(documentId, run ? jobId : '');

  // Default to the newest run when a document opens.
  useEffect(() => {
    if (!documentId || runsLoading) return;
    if (!runs.some(r => r.job_id === jobId)) setJobId(runs[0]?.job_id || '');
  }, [documentId, runs, runsLoading, jobId]);

  function openDoc(id) {
    if (narrow()) setSidebarOpen(false);
    setEvalHome(false);
    if (id === documentId) return;
    setDocumentId(id); setJobId(''); setSource(null); setReaderPage(1); setSection('overview');
    if (view === 'compare') setView('results');
  }
  function goHome() { setDocumentId(''); setSource(null); setEvalHome(false); }
  function openEvaluation() { setDocumentId(''); setSource(null); setEvalHome(true); if (narrow()) setSidebarOpen(false); }

  function openSource(sel) {
    setSource(sel);
    if (view !== 'results' && sel) { setView('results'); }
  }

  const showLibrary = !evalHome && (!documentId || (!doc && !docsState.loading));

  return (
    <div className={`app${sidebarOpen ? '' : ' sidebar-closed'}${isEmbedded ? ' is-embedded' : ''}`}>
      {sidebarOpen && (
        <Sidebar
          docs={docs}
          loading={docsState.loading}
          activeId={documentId}
          onOpen={openDoc}
          onHome={goHome}
          onNew={() => setDialog(true)}
          onEvaluation={openEvaluation}
          evaluationActive={evalHome}
          onCollapse={() => setSidebarOpen(false)}
          user={session?.username}
          embedded={!!session}
        />
      )}

      {sidebarOpen && <div className="sidebar-scrim" onClick={() => setSidebarOpen(false)} aria-hidden="true" />}
      <main className="main">
        <header className="topbar">
          {!sidebarOpen && <IconButton icon="sidebar" label="Open sidebar" onClick={() => setSidebarOpen(true)} />}
          {evalHome ? (
            <div className="crumbs">
              <button type="button" className="crumb-link" onClick={goHome}>Library</button>
              <Icon name="chevRight" size={13} className="muted" />
              <strong>Evaluation</strong>
            </div>
          ) : showLibrary ? (
            <div className="crumbs"><strong>Library</strong></div>
          ) : (
            <>
              <div className="crumbs">
                <button type="button" className="crumb-link" onClick={goHome}>Library</button>
                <Icon name="chevRight" size={13} className="muted" />
                <strong title={docTitle(doc)}>{docTitle(doc)}</strong>
                {doc?.doc_tag && <span className="pill tone-sand">{doc.doc_tag}</span>}
              </div>
              <div className="view-switch segmented" role="tablist" aria-label="Workspace view">
                {VIEWS.map(v => (
                  <button key={v.id} type="button" role="tab" aria-selected={view === v.id} className={view === v.id ? 'is-active' : ''} onClick={() => setView(v.id)}>
                    <Icon name={v.icon} size={14} /> {v.label}
                  </button>
                ))}
              </div>
              <div className="topbar-right">
                <button type="button" className="btn-primary compact" onClick={() => setDialog(true)}>
                  <Icon name="play" size={12} /> Run
                </button>
              </div>
            </>
          )}
        </header>

        <div className="workspace">
          {evalHome && (
            <EvaluationView docs={docs} documentId="" reviewer={reviewer} onReviewer={setReviewer} />
          )}
          {showLibrary && (
            <LibraryView docs={docs} loading={docsState.loading} error={docsState.error} onOpen={openDoc} onNew={() => setDialog(true)} />
          )}

          {!showLibrary && !evalHome && doc && view === 'results' && (
            !runsLoading && !runs.length ? (
              <NoRuns doc={doc} onRun={() => setDialog(true)} onRead={() => setView('reader')} />
            ) : (
              <ResultsView
                doc={doc}
                runs={runs} runsLoading={runsLoading} run={run} jobId={jobId}
                onRun={id => { setJobId(id); setSource(null); }}
                onNewRun={() => setDialog(true)}
                result={result} loading={resultLoading} error={resultError}
                section={section} onSection={setSection}
                source={source} onSource={setSource}
              />
            )
          )}
          {!showLibrary && !evalHome && doc && view === 'reader' && (
            <ReaderView doc={doc} result={result} page={readerPage} onPage={setReaderPage} />
          )}
          {!showLibrary && !evalHome && doc && view === 'compare' && (
            <CompareView key={`${documentId}/${jobId}`} docs={docs} initial={{ documentId, jobId }} />
          )}
          {!showLibrary && !evalHome && doc && view === 'evaluate' && (
            <EvaluationView docs={docs} documentId={documentId} reviewer={reviewer} onReviewer={setReviewer} />
          )}
          {!showLibrary && !evalHome && doc && view === 'ask' && (
            <AskView doc={doc} run={run} result={result} models={models} onCite={openSource} />
          )}
        </div>
      </main>

      {dialog && (
        <NewExtraction
          docs={docs}
          models={models}
          preselect={documentId || null}
          onClose={() => setDialog(false)}
          onDone={({ documentId: d, jobId: j }) => {
            setDialog(false); setDocumentId(d); setJobId(j); setRunsKey(k => k + 1); setView('results');
          }}
        />
      )}
    </div>
  );
}

function NoRuns({ doc, onRun, onRead }) {
  return (
    <div className="center-state">
      <div className="empty">
        <div className="empty-mark"><Icon name="sparkle" size={20} /></div>
        <strong>No extraction yet for this document</strong>
        <p>{docTitle(doc)} has been digitised ({doc.total_pages} pages). Run an extraction to pull out themes, evidence and events.</p>
        <div className="chip-row center">
          <button type="button" className="btn-primary" onClick={onRun}><Icon name="play" size={12} /> Run extraction</button>
          <button type="button" className="btn-quiet" onClick={onRead}><Icon name="book" size={14} /> Read the document</button>
        </div>
      </div>
    </div>
  );
}
