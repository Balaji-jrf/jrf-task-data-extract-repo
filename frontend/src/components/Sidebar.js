import React, { useMemo, useState } from 'react';
import Icon, { IconButton } from './Icon';
import { docTitle } from '../lib/format';

/** Claude-style left rail: new run, search, tag-grouped document list. */
export default function Sidebar({ docs, loading, activeId, onOpen, onHome, onNew, onEvaluation, evaluationActive, onCollapse, user, embedded }) {
  const [search, setSearch] = useState('');
  const [collapsed, setCollapsed] = useState({});

  const groups = useMemo(() => {
    const q = search.toLowerCase();
    const g = {};
    docs.filter(d => !q || docTitle(d).toLowerCase().includes(q)).forEach(d => {
      const tag = d.doc_tag?.trim() || 'Untagged';
      (g[tag] ||= []).push(d);
    });
    return Object.entries(g).sort(([a], [b]) => (a === 'Untagged') - (b === 'Untagged') || a.localeCompare(b));
  }, [docs, search]);

  return (
    <aside className="sidebar">
      <div className="sidebar-top">
        <button type="button" className="brand" onClick={onHome} title="Library home">
          <span className="brand-mark">B</span>
          <span className="brand-text"><strong>Extraction Studio</strong><small>BREATHE · WP1</small></span>
        </button>
        <IconButton icon="sidebar" label="Collapse sidebar" onClick={onCollapse} />
      </div>

      <button type="button" className="new-btn" onClick={onNew}>
        <span className="new-btn-icon"><Icon name="plus" size={14} strokeWidth={2.2} /></span>
        New extraction
      </button>

      {onEvaluation && (
        <button type="button" className={`side-link${evaluationActive ? ' is-active' : ''}`} onClick={onEvaluation}>
          <Icon name="scale" size={14} /> Evaluation
        </button>
      )}

      <label className="search-field sidebar-search">
        <Icon name="search" size={14} />
        <input value={search} onChange={e => setSearch(e.target.value)} placeholder="Search documents" aria-label="Search documents" />
      </label>

      <nav className="doc-nav" aria-label="Documents">
        {loading && [0, 1, 2, 3, 4].map(i => <div key={i} className="skeleton-row" />)}
        {!loading && groups.length === 0 && <p className="sidebar-empty">No documents match “{search}”.</p>}
        {groups.map(([tag, items]) => (
          <div key={tag} className="doc-group">
            <button type="button" className="doc-group-head" onClick={() => setCollapsed(c => ({ ...c, [tag]: !c[tag] }))} aria-expanded={!collapsed[tag]}>
              <Icon name="chevDown" size={12} className={`chev${collapsed[tag] ? '' : ' is-open'}`} />
              {tag}<em>{items.length}</em>
            </button>
            {!collapsed[tag] && items.map(d => (
              <button
                key={d.document_id}
                type="button"
                className={`doc-link${d.document_id === activeId ? ' is-active' : ''}`}
                onClick={() => onOpen(d.document_id)}
                title={docTitle(d)}
              >
                <span className="doc-link-name">{docTitle(d)}</span>
                <span className="doc-link-meta">{d.total_pages}p</span>
              </button>
            ))}
          </div>
        ))}
      </nav>

      <div className="sidebar-foot">
        <span className="avatar">{(user || 'R')[0].toUpperCase()}</span>
        <span className="grow">
          <strong>{user || 'Researcher'}</strong>
          <small>{embedded ? 'Signed in via BREATHE' : `${docs.length} documents`}</small>
        </span>
      </div>
    </aside>
  );
}
