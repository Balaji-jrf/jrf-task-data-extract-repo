import React, { useMemo, useState } from 'react';
import Icon from '../Icon';
import { docTitle, shortDate } from '../../lib/format';

const COLS = [
  { id: 'name', label: 'Document', get: d => docTitle(d).toLowerCase() },
  { id: 'tag', label: 'Type', get: d => d.doc_tag || '~' },
  { id: 'pages', label: 'Pages', get: d => Number(d.total_pages) || 0, num: true },
  { id: 'tables', label: 'Tables', get: d => Number(d.table_count) || 0, num: true },
  { id: 'uploaded', label: 'Uploaded', get: d => d.uploaded_at || '' },
];

/** Library home: a sortable, filterable table of every OCR-complete document. */
export default function LibraryView({ docs, loading, error, onOpen, onNew }) {
  const [search, setSearch] = useState('');
  const [tag, setTag] = useState('');
  const [sort, setSort] = useState({ id: 'uploaded', dir: -1 });

  const tags = useMemo(() => [...new Set(docs.map(d => d.doc_tag?.trim() || 'Untagged'))].sort(), [docs]);
  const pages = docs.reduce((n, d) => n + (Number(d.total_pages) || 0), 0);
  const rows = useMemo(() => {
    const col = COLS.find(c => c.id === sort.id);
    return docs
      .filter(d => (!tag || (d.doc_tag?.trim() || 'Untagged') === tag) && docTitle(d).toLowerCase().includes(search.toLowerCase()))
      .sort((a, b) => { const x = col.get(a), y = col.get(b); return (x > y ? 1 : x < y ? -1 : 0) * sort.dir; });
  }, [docs, tag, search, sort]);

  return (
    <div className="library">
      <div className="library-inner">
        <header className="library-hero">
          <p className="eyebrow">Historical archive</p>
          <h1>Document library</h1>
          <p className="lede">Open a document to explore its extracted themes, evidence and timeline, read the original pages side by side, or compare two sources.</p>
          <div className="hero-stats">
            <div><b>{docs.length}</b><span>documents</span></div>
            <div><b>{pages.toLocaleString()}</b><span>pages digitised</span></div>
            <div><b>{tags.length}</b><span>document types</span></div>
          </div>
        </header>

        <div className="library-toolbar">
          <label className="search-field grow">
            <Icon name="search" size={14} />
            <input value={search} onChange={e => setSearch(e.target.value)} placeholder="Search by title…" />
          </label>
          <div className="chip-row">
            <button type="button" className={`filter-chip${!tag ? ' is-active' : ''}`} onClick={() => setTag('')}>All</button>
            {tags.map(t => <button key={t} type="button" className={`filter-chip${tag === t ? ' is-active' : ''}`} onClick={() => setTag(t)}>{t}</button>)}
          </div>
          <button type="button" className="btn-primary" onClick={onNew}><Icon name="plus" size={14} /> New extraction</button>
        </div>

        {error && <p className="warn-note">{error}</p>}
        <div className="table-wrap">
          <table className="data-table library-table">
            <thead>
              <tr>
                {COLS.map(c => (
                  <th key={c.id} className={c.num ? 'num' : ''} aria-sort={sort.id === c.id ? (sort.dir > 0 ? 'ascending' : 'descending') : undefined}>
                    <button type="button" onClick={() => setSort(s => ({ id: c.id, dir: s.id === c.id ? -s.dir : 1 }))}>
                      {c.label}{sort.id === c.id && <Icon name="chevDown" size={12} className={sort.dir > 0 ? 'flip' : ''} />}
                    </button>
                  </th>
                ))}
                <th aria-label="Open" />
              </tr>
            </thead>
            <tbody>
              {loading && [0, 1, 2, 3].map(i => <tr key={i}><td colSpan={6}><div className="skeleton-row" /></td></tr>)}
              {rows.map(d => (
                <tr key={d.document_id} className="clickable" onClick={() => onOpen(d.document_id)}>
                  <td>
                    <div className="doc-cell">
                      <span className="doc-icon"><Icon name="file" size={15} /></span>
                      <span>{docTitle(d)}</span>
                    </div>
                  </td>
                  <td>{d.doc_tag ? <span className="pill tone-sand">{d.doc_tag}</span> : <span className="muted">—</span>}</td>
                  <td className="num">{d.total_pages}</td>
                  <td className="num">{d.table_count || '—'}</td>
                  <td className="muted">{shortDate(d.uploaded_at)}</td>
                  <td className="num"><span className="row-open">Open <Icon name="arrowRight" size={13} /></span></td>
                </tr>
              ))}
              {!loading && !rows.length && <tr><td colSpan={6} className="muted center">No documents match.</td></tr>}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
