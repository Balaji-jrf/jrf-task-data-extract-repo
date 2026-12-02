import React, { useState } from 'react';
import './App.css';
import ExtractTab from './components/ExtractTab';
import ResultsTab from './components/ResultsTab';
import CompareTab from './components/CompareTab';
import QATab from './components/QATab';

function loadLastViewed() {
  try { return JSON.parse(localStorage.getItem('jrf_last_result') || 'null'); }
  catch { return null; }
}

export default function App() {
  const [tab, setTab] = useState('extract');
  const [lastResult, setLastResult] = useState(loadLastViewed);

  function handleResultReady(documentId, jobId) {
    const v = { documentId, jobId };
    setLastResult(v);
    try { localStorage.setItem('jrf_last_result', JSON.stringify(v)); } catch {}
    setTab('results');
  }

  return (
    <main className="app-shell">
      <header className="topbar">
        <div className="brand-mark">B</div>
        <div>
          <p className="eyebrow">BREATHE · WP1</p>
          <h1>Data Extraction</h1>
        </div>
        <nav className="tab-nav">
          <button className={`tab${tab === 'extract' ? ' active' : ''}`} onClick={() => setTab('extract')}>Extract</button>
          <button className={`tab${tab === 'results' ? ' active' : ''}`} onClick={() => setTab('results')}>
            Results {lastResult && <span className="badge">✓</span>}
          </button>
          <button className={`tab${tab === 'qa' ? ' active' : ''}`} onClick={() => setTab('qa')}>Research Q&amp;A</button>
          <button className={`tab${tab === 'compare' ? ' active' : ''}`} onClick={() => setTab('compare')}>Compare Models</button>
        </nav>
        <div className="topbar-user">
          <span className="user-chip">jrf-task · data extraction</span>
        </div>
      </header>

      {tab === 'extract' && <ExtractTab onResultReady={handleResultReady} />}
      {tab === 'qa' && <QATab />}
      {tab === 'results' && <ResultsTab initialResult={lastResult} onResultChange={(v) => {
        setLastResult(v);
        try { localStorage.setItem('jrf_last_result', JSON.stringify(v)); } catch {}
      }} />}
      {tab === 'compare' && <CompareTab />}
    </main>
  );
}
