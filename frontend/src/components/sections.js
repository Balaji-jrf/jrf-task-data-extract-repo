import React, { useMemo, useState } from 'react';
import Icon from './Icon';
import RelationshipMap from './RelationshipMap';
import { STATUS_META, STATUS_ORDER } from '../lib/format';

export const SECTIONS = [
  { id: 'overview', label: 'Overview', icon: 'overview' },
  { id: 'themes', label: 'Themes', icon: 'layers', count: r => (r.themes || []).filter(t => t.status !== 'NOT_FOUND').length },
  { id: 'evidence', label: 'Evidence', icon: 'quote', count: r => (r.evidence || []).length },
  { id: 'entities', label: 'Entities', icon: 'users', count: r => (r.entities || []).length },
  { id: 'relations', label: 'Relationships', icon: 'link', count: r => (r.relationships || []).length },
  { id: 'events', label: 'Timeline', icon: 'calendar', count: r => (r.events || []).length },
  { id: 'governance', label: 'Governance', icon: 'scale', count: r => (r.governance_matrix || []).length },
];

// ── Small shared bits ─────────────────────────────────────────────────────────
export function PageChip({ page, label, text, onOpen, active }) {
  const n = Number(page);
  if (!Number.isFinite(n) || n < 1) return null;
  return (
    <button
      type="button"
      className={`page-chip${active ? ' is-active' : ''}`}
      onClick={e => { e.stopPropagation(); onOpen?.({ page: n, label, text }); }}
      title={`Open page ${n} in the document viewer`}
      aria-label={`View source page ${n}${label ? `, ${label}` : ''}`}
    >
      <Icon name="file" size={12} /> p.{n}
    </button>
  );
}

export function StatusPill({ status }) {
  const m = STATUS_META[status] || STATUS_META.NOT_FOUND;
  return <span className={`pill tone-${m.tone}`}>{m.label}</span>;
}

function Toolbar({ search, onSearch, placeholder, children, count }) {
  return (
    <div className="section-toolbar">
      <label className="search-field">
        <Icon name="search" size={14} />
        <input value={search} onChange={e => onSearch(e.target.value)} placeholder={placeholder} />
      </label>
      <div className="chip-row">{children}</div>
      {count !== undefined && <span className="muted-count">{count} shown</span>}
    </div>
  );
}

function FilterChip({ active, onClick, children }) {
  return <button type="button" className={`filter-chip${active ? ' is-active' : ''}`} onClick={onClick}>{children}</button>;
}

function Empty({ icon = 'file', title, hint }) {
  return (
    <div className="empty">
      <div className="empty-mark"><Icon name={icon} size={20} /></div>
      <strong>{title}</strong>
      {hint && <p>{hint}</p>}
    </div>
  );
}

const includes = (q, ...vals) => !q || vals.join(' ').toLowerCase().includes(q.toLowerCase());

// ── Overview ──────────────────────────────────────────────────────────────────
export function Overview({ result, onJump }) {
  const du = result.document_understanding || {};
  const themes = result.themes || [];
  const byStatus = STATUS_ORDER.map(s => ({ s, n: themes.filter(t => t.status === s).length }));
  const stats = SECTIONS.filter(s => s.count).map(s => ({ ...s, n: s.count(result) }));
  const fields = Object.entries(du).filter(([, v]) => v && typeof v !== 'object');
  const title = du.title;

  return (
    <div className="overview">
      {title && <h2 className="overview-title">{title}</h2>}
      <div className="stat-grid">
        {stats.map(s => (
          <button key={s.id} type="button" className="stat-card" onClick={() => onJump(s.id)}>
            <span className="stat-icon"><Icon name={s.icon} size={15} /></span>
            <span className="stat-value">{s.n}{s.id === 'themes' && <small>/{themes.length || 18}</small>}</span>
            <span className="stat-label">{s.label}</span>
          </button>
        ))}
      </div>

      {themes.length > 0 && (
        <div className="card">
          <div className="card-title">Theme coverage</div>
          <div className="coverage-bar" role="img" aria-label="Theme coverage by status">
            {byStatus.filter(b => b.n).map(b => (
              <span key={b.s} className={`tone-bg-${STATUS_META[b.s].tone}`} style={{ flex: b.n }} title={`${STATUS_META[b.s].label}: ${b.n}`} />
            ))}
          </div>
          <div className="coverage-legend">
            {byStatus.map(b => (
              <span key={b.s}><i className={`tone-bg-${STATUS_META[b.s].tone}`} />{STATUS_META[b.s].label} <b>{b.n}</b></span>
            ))}
          </div>
        </div>
      )}

      {fields.length > 0 && (
        <div className="card">
          <div className="card-title">Document understanding</div>
          <dl className="meta-grid">
            {fields.filter(([k]) => k !== 'title').map(([k, v]) => (
              <div key={k} className={String(v).length > 90 ? 'span-all' : ''}><dt>{k.replace(/_/g, ' ')}</dt><dd>{String(v)}</dd></div>
            ))}
          </dl>
        </div>
      )}
    </div>
  );
}

// ── Themes ────────────────────────────────────────────────────────────────────
export function Themes({ themes = [], onOpen, activeLabel }) {
  const [status, setStatus] = useState('');
  const [search, setSearch] = useState('');
  const [open, setOpen] = useState({});
  if (!themes.length) return <Empty icon="layers" title="No themes extracted" />;
  const sorted = [...themes].sort((a, b) => STATUS_ORDER.indexOf(a.status) - STATUS_ORDER.indexOf(b.status));
  const list = sorted.filter(t => (!status ? t.status !== 'NOT_FOUND' : t.status === status) && includes(search, t.theme_name, t.summary, t.theme_id));
  const notFound = themes.filter(t => t.status === 'NOT_FOUND').length;
  return (
    <div>
      <Toolbar search={search} onSearch={setSearch} placeholder="Search themes…" count={list.length}>
        <FilterChip active={!status} onClick={() => setStatus('')}>Found</FilterChip>
        {STATUS_ORDER.map(s => {
          const n = themes.filter(t => t.status === s).length;
          return n ? <FilterChip key={s} active={status === s} onClick={() => setStatus(s)}>{STATUS_META[s].label} · {n}</FilterChip> : null;
        })}
      </Toolbar>
      <div className="stack">
        {list.map(t => {
          const isOpen = open[t.theme_id] ?? true;
          return (
            <article key={t.theme_id} className={`item-card status-${t.status}`}>
              <button type="button" className="item-head" onClick={() => setOpen(o => ({ ...o, [t.theme_id]: !isOpen }))} aria-expanded={isOpen}>
                <span className="item-code">{t.theme_id}</span>
                <span className="item-title">{t.theme_name}</span>
                <StatusPill status={t.status} />
                <Icon name="chevDown" size={14} className={`chev${isOpen ? ' is-open' : ''}`} />
              </button>
              {isOpen && (
                <div className="item-body">
                  {t.summary && <p className="prose">{t.summary}</p>}
                  {t.page_refs?.length > 0 && (
                    <div className="chip-row">
                      <span className="micro-label">Sources</span>
                      {t.page_refs.map(p => <PageChip key={p} page={p} label={`Theme ${t.theme_id}`} text={t.summary} onOpen={onOpen} active={activeLabel === `Theme ${t.theme_id}`} />)}
                    </div>
                  )}
                </div>
              )}
            </article>
          );
        })}
        {!status && notFound > 0 && (
          <button type="button" className="ghost-link" onClick={() => setStatus('NOT_FOUND')}>
            {notFound} theme{notFound === 1 ? '' : 's'} not found in this document →
          </button>
        )}
      </div>
    </div>
  );
}

// ── Evidence ──────────────────────────────────────────────────────────────────
export function Evidence({ evidence = [], themes = [], onOpen, activeLabel }) {
  const [theme, setTheme] = useState('');
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState('page');
  const names = useMemo(() => Object.fromEntries(themes.map(t => [t.theme_id, t.theme_name])), [themes]);
  if (!evidence.length) return <Empty icon="quote" title="No evidence extracted" />;
  const ids = [...new Set(evidence.map(e => e.theme_id))].sort();
  const list = evidence
    .filter(e => (!theme || e.theme_id === theme) && includes(search, e.statement, e.quotation))
    .sort((a, b) => sort === 'page' ? (a.page || 0) - (b.page || 0) : (b.confidence || 0) - (a.confidence || 0));
  return (
    <div>
      <Toolbar search={search} onSearch={setSearch} placeholder="Search statements and quotations…" count={list.length}>
        <select className="mini-select" value={theme} onChange={e => setTheme(e.target.value)} aria-label="Filter by theme">
          <option value="">All themes</option>
          {ids.map(id => <option key={id} value={id}>{id} · {names[id] || ''}</option>)}
        </select>
        <select className="mini-select" value={sort} onChange={e => setSort(e.target.value)} aria-label="Sort evidence">
          <option value="page">By page</option>
          <option value="confidence">By confidence</option>
        </select>
      </Toolbar>
      <div className="stack">
        {list.map((e, i) => (
          <article key={e.evidence_id || i} className={`item-card evidence${activeLabel === (e.evidence_id || `E${i}`) ? ' is-linked' : ''}`}>
            <div className="item-meta">
              {e.evidence_id && <span className="item-code">{e.evidence_id}</span>}
              <span className="pill tone-green" title={names[e.theme_id]}>{e.theme_id}</span>
              <Confidence value={e.confidence} />
              <span className="spacer" />
              <PageChip page={e.page} label={e.evidence_id || `E${i}`} text={e.quotation || e.statement} onOpen={onOpen} active={activeLabel === (e.evidence_id || `E${i}`)} />
            </div>
            <p className="prose strong">{e.statement}</p>
            {e.quotation && <blockquote className="quote">“{e.quotation}”</blockquote>}
          </article>
        ))}
      </div>
    </div>
  );
}

function Confidence({ value }) {
  if (value === undefined || value === null) return null;
  const pct = Math.round(Number(value) * 100);
  return (
    <span className="confidence" title={`Model confidence ${pct}%`}>
      <span className="confidence-track"><span style={{ width: `${pct}%` }} /></span>{pct}%
    </span>
  );
}

// ── Entities ──────────────────────────────────────────────────────────────────
export function Entities({ entities = [], onOpen }) {
  const [type, setType] = useState('');
  const [search, setSearch] = useState('');
  if (!entities.length) return <Empty icon="users" title="No entities extracted" />;
  const types = [...new Set(entities.map(e => e.entity_type))].sort();
  const list = entities.filter(e => (!type || e.entity_type === type) && includes(search, e.name, e.description));
  return (
    <div>
      <Toolbar search={search} onSearch={setSearch} placeholder="Search people, places, institutions…" count={list.length}>
        <FilterChip active={!type} onClick={() => setType('')}>All</FilterChip>
        {types.map(t => <FilterChip key={t} active={type === t} onClick={() => setType(t)}>{t.replace(/_/g, ' ')} · {entities.filter(e => e.entity_type === t).length}</FilterChip>)}
      </Toolbar>
      <div className="entity-grid">
        {list.map((e, i) => (
          <article key={e.entity_id || i} className={`entity-card etype-${e.entity_type}`}>
            <span className="micro-label">{(e.entity_type || '').replace(/_/g, ' ')}</span>
            <strong>{e.name}</strong>
            {e.description && <p>{e.description}</p>}
            {e.pages?.length > 0 && (
              <div className="chip-row">
                {e.pages.slice(0, 8).map(p => <PageChip key={p} page={p} label={e.name} text={e.description} onOpen={onOpen} />)}
                {e.pages.length > 8 && <span className="muted-count">+{e.pages.length - 8}</span>}
              </div>
            )}
          </article>
        ))}
      </div>
    </div>
  );
}

// ── Relationships ─────────────────────────────────────────────────────────────
export function Relationships({ result, onOpen }) {
  const [search, setSearch] = useState('');
  const [showMap, setShowMap] = useState(false);
  const rels = result.relationships || [];
  if (!rels.length) return <Empty icon="link" title="No relationships extracted" />;
  const list = rels.filter(r => includes(search, r.subject, r.action, r.object, r.quotation));
  const bySubject = {};
  list.forEach(r => { (bySubject[r.subject] ||= []).push(r); });
  const groups = Object.entries(bySubject).sort((a, b) => b[1].length - a[1].length);
  return (
    <div>
      <Toolbar search={search} onSearch={setSearch} placeholder="Search subject, action, object…" count={list.length}>
        <FilterChip active={showMap} onClick={() => setShowMap(s => !s)}>{showMap ? 'Hide network map' : 'Show network map'}</FilterChip>
      </Toolbar>
      {showMap && (
        <div className="relmap-scope">
          <RelationshipMap relationships={list} events={result.events || []} entities={result.entities || []} result={result} search={search} />
        </div>
      )}
      <div className="stack">
        {groups.map(([subject, items]) => (
          <article key={subject} className="item-card">
            <div className="rel-subject"><span className="dot" />{subject}<span className="muted-count">{items.length}</span></div>
            <ul className="rel-list">
              {items.map((r, i) => (
                <li key={r.rel_id || i}>
                  <span className="rel-action">{r.action}</span>
                  <Icon name="arrowRight" size={13} className="muted" />
                  <span className="rel-object">{r.object}</span>
                  <span className="spacer" />
                  <PageChip page={r.page} label={r.rel_id || subject} text={r.quotation} onOpen={onOpen} />
                </li>
              ))}
            </ul>
          </article>
        ))}
      </div>
    </div>
  );
}

// ── Timeline ──────────────────────────────────────────────────────────────────
export function Timeline({ events = [], onOpen }) {
  const [search, setSearch] = useState('');
  const [dated, setDated] = useState(true);
  if (!events.length) return <Empty icon="calendar" title="No events extracted" />;
  const isDated = e => e.date && !/not specified|unknown|undated/i.test(e.date);
  const list = events.filter(e => (!dated || isDated(e)) && includes(search, e.date, e.description, e.location, ...(e.actors || [])));
  const groups = {};
  [...list].sort((a, b) => String(a.date || 'zzz').localeCompare(String(b.date || 'zzz')))
    .forEach(e => { (groups[isDated(e) ? e.date : 'Undated'] ||= []).push(e); });
  return (
    <div>
      <Toolbar search={search} onSearch={setSearch} placeholder="Search events, people, places…" count={list.length}>
        <FilterChip active={dated} onClick={() => setDated(d => !d)}>Dated only</FilterChip>
      </Toolbar>
      <ol className="timeline">
        {Object.entries(groups).map(([date, evs]) => (
          <li key={date}>
            <div className="timeline-date">{date}</div>
            <div className="stack tight">
              {evs.map((e, i) => (
                <div key={e.event_id || i} className="timeline-event">
                  <p className="prose">{e.description}</p>
                  <div className="chip-row">
                    {e.location && <span className="meta-tag"><Icon name="pin" size={12} />{e.location}</span>}
                    {e.actors?.length > 0 && <span className="meta-tag"><Icon name="users" size={12} />{e.actors.join(', ')}</span>}
                    <span className="spacer" />
                    <PageChip page={e.page} label={e.event_id || date} text={e.quotation || e.description} onOpen={onOpen} />
                  </div>
                </div>
              ))}
            </div>
          </li>
        ))}
      </ol>
    </div>
  );
}

// ── Governance ────────────────────────────────────────────────────────────────
export function Governance({ matrix = [], onOpen }) {
  const [search, setSearch] = useState('');
  const [resource, setResource] = useState('');
  if (!matrix.length) return <Empty icon="scale" title="No governance data extracted" />;
  const resources = Object.entries(matrix.reduce((m, r) => ({ ...m, [r.resource]: (m[r.resource] || 0) + 1 }), {}))
    .sort((a, b) => b[1] - a[1]).slice(0, 8);
  const list = matrix.filter(r => (!resource || r.resource === resource) && includes(search, r.resource, r.actor, r.arrangement));
  return (
    <div>
      <Toolbar search={search} onSearch={setSearch} placeholder="Search resource, actor, arrangement…" count={list.length}>
        <FilterChip active={!resource} onClick={() => setResource('')}>All</FilterChip>
        {resources.map(([r, n]) => <FilterChip key={r} active={resource === r} onClick={() => setResource(r)}>{r} · {n}</FilterChip>)}
      </Toolbar>
      <div className="table-wrap">
        <table className="data-table">
          <thead><tr><th>Resource</th><th>Actor / institution</th><th>Arrangement</th><th>Source</th></tr></thead>
          <tbody>
            {list.map((r, i) => (
              <tr key={r.matrix_id || i}>
                <td><span className="pill tone-ink">{r.resource}</span></td>
                <td>{r.actor}</td>
                <td className="prose">{r.arrangement}</td>
                <td><PageChip page={r.page} label={r.matrix_id || r.resource} text={r.arrangement} onOpen={onOpen} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
