import React, { useMemo, useState } from 'react';
import Icon from './Icon';
import RelationGraph from './RelationGraph';
import { compact, modelName, runDuration, STATUS_META, STATUS_ORDER } from '../lib/format';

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
export function Overview({ result, run, onJump }) {
  const du = result.document_understanding || {};
  const themes = result.themes || [];
  const byStatus = STATUS_ORDER.map(s => ({ s, n: themes.filter(t => t.status === s).length }));
  const stats = SECTIONS.filter(s => s.count).map(s => ({ ...s, n: s.count(result) }));
  const fields = Object.entries(du).filter(([k, v]) => v && typeof v !== 'object' && k !== 'title');
  const usage = result.usage || {};
  const chunking = result.chunking || {};
  const runFacts = [
    ['Model', modelName(result.model_id || run?.model_id)],
    ['Run time', runDuration({ duration_seconds: result.duration_seconds, ...run })],
    ['Chunks', chunking.chunks ? `${chunking.chunks} · ${chunking.strategy}` : result.chunk_count],
    ['Themes from', result.theme_source === 'dynamodb' ? 'Entity schema (DynamoDB)' : result.theme_source ? 'BREATHE research themes (18)' : ''],
    ['Tokens', usage.input_tokens ? `${compact(usage.input_tokens)} in · ${compact(usage.output_tokens)} out` : ''],
    ['Tables cited', (result.tables || []).length || ''],
    ['Chunks unreadable', result.quality ? `${result.quality.chunks_failed} of ${result.quality.chunks}${result.quality.chunks_recovered ? ` · ${result.quality.chunks_recovered} recovered` : ''}` : ''],
    ['Quotes rejected', result.quality?.proposed?.evidence ? `${result.quality.rejected.evidence} of ${result.quality.proposed.evidence} evidence (${Math.round((result.quality.rejection_rate.evidence || 0) * 100)}%)` : ''],
  ].filter(([, v]) => v);

  return (
    <div className="overview">
      {du.title && <h2 className="overview-title">{du.title}</h2>}
      <div className="stat-grid">
        {stats.map(s => (
          <button key={s.id} type="button" className="stat-card" onClick={() => onJump(s.id)}>
            <span className="stat-icon"><Icon name={s.icon} size={15} /></span>
            <span className="stat-value">{s.n}{s.id === 'themes' && <small>/{themes.length || '—'}</small>}</span>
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
            {fields.map(([k, v]) => (
              <div key={k} className={String(v).length > 90 ? 'span-all' : ''}><dt>{k.replace(/_/g, ' ')}</dt><dd>{String(v)}</dd></div>
            ))}
          </dl>
        </div>
      )}

      {runFacts.length > 0 && (
        <div className="card">
          <div className="card-title">About this run</div>
          <dl className="meta-grid compact">
            {runFacts.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}
          </dl>
        </div>
      )}
    </div>
  );
}

// ── Tables cited as evidence ──────────────────────────────────────────────────
function tableById(result, id) {
  return (result?.tables || []).find(t => t.table_id === id);
}

export function TableBlock({ table, onOpen, max = 12 }) {
  const [all, setAll] = useState(false);
  if (!table) return null;
  const rows = table.rows || [];
  const shown = all ? rows : rows.slice(0, max);
  return (
    <div className="table-block">
      <div className="table-block-head">
        <Icon name="table" size={13} /><b>Table {table.table_id}</b>
        <span className="muted-count">{rows.length} rows</span>
        <span className="spacer" />
        <PageChip page={table.page} label={`Table ${table.table_id}`} text="" onOpen={onOpen} />
      </div>
      <div className="table-scroll">
        <table className="mini-table">
          <tbody>
            {shown.map((r, i) => (
              <tr key={i}>{(Array.isArray(r) ? r : Object.values(r || {})).map((c, j) => i === 0 ? <th key={j}>{String(c ?? '')}</th> : <td key={j}>{String(c ?? '')}</td>)}</tr>
            ))}
          </tbody>
        </table>
      </div>
      {rows.length > max && <button type="button" className="ghost-link" onClick={() => setAll(a => !a)}>{all ? 'Show fewer rows' : `Show all ${rows.length} rows`}</button>}
    </div>
  );
}

function TableRefs({ ids = [], result, onOpen }) {
  const [open, setOpen] = useState('');
  if (!ids.length) return null;
  return (
    <>
      <div className="chip-row">
        <span className="micro-label">Tables</span>
        {ids.map(id => (
          <button key={id} type="button" className={`filter-chip small${open === id ? ' is-active' : ''}`} onClick={() => setOpen(o => (o === id ? '' : id))} disabled={!tableById(result, id)}>
            <Icon name="table" size={11} /> {id}
          </button>
        ))}
      </div>
      {open && <TableBlock table={tableById(result, open)} onOpen={onOpen} />}
    </>
  );
}

// ── Themes ────────────────────────────────────────────────────────────────────
export function Themes({ themes = [], result, onOpen, activeLabel }) {
  const [status, setStatus] = useState('');
  const [search, setSearch] = useState('');
  const [open, setOpen] = useState({});
  if (!themes.length) return <Empty icon="layers" title="No themes extracted" />;
  const sorted = [...themes].sort((a, b) => STATUS_ORDER.indexOf(a.status) - STATUS_ORDER.indexOf(b.status) || (b.evidence_count || 0) - (a.evidence_count || 0));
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
                {t.evidence_count > 0 && <span className="muted-count" title="Evidence items">{t.evidence_count} evidence</span>}
                <StatusPill status={t.status} />
                <Icon name="chevDown" size={14} className={`chev${isOpen ? ' is-open' : ''}`} />
              </button>
              {isOpen && (
                <div className="item-body">
                  {t.summary && <p className="prose">{t.summary}</p>}
                  {t.page_refs?.length > 0 && (
                    <div className="chip-row">
                      <span className="micro-label">Pages</span>
                      {t.page_refs.map(p => <PageChip key={p} page={p} label={`Theme ${t.theme_id}`} text={t.summary} onOpen={onOpen} active={activeLabel === `Theme ${t.theme_id}`} />)}
                    </div>
                  )}
                  <TableRefs ids={t.table_refs} result={result} onOpen={onOpen} />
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
export function Evidence({ evidence = [], themes = [], result, onOpen, activeLabel }) {
  const [theme, setTheme] = useState('');
  const [kind, setKind] = useState('');
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState('page');
  const [openTable, setOpenTable] = useState('');
  const names = useMemo(() => Object.fromEntries(themes.map(t => [t.theme_id, t.theme_name])), [themes]);
  if (!evidence.length) return <Empty icon="quote" title="No evidence extracted" />;
  const ids = [...new Set(evidence.map(e => e.theme_id))].sort();
  const tableCount = evidence.filter(e => e.source_type === 'table' || e.table_id).length;
  const list = evidence
    .filter(e => (!theme || e.theme_id === theme)
      && (!kind || (kind === 'table' ? (e.source_type === 'table' || e.table_id) : !(e.source_type === 'table' || e.table_id)))
      && includes(search, e.statement, e.quotation))
    .sort((a, b) => sort === 'page' ? (a.page || 0) - (b.page || 0) : (b.confidence || 0) - (a.confidence || 0));
  return (
    <div>
      <Toolbar search={search} onSearch={setSearch} placeholder="Search statements and quotations…" count={list.length}>
        <select className="mini-select" value={theme} onChange={e => setTheme(e.target.value)} aria-label="Filter by theme">
          <option value="">All themes</option>
          {ids.map(id => <option key={id} value={id}>{id} · {names[id] || ''}</option>)}
        </select>
        {tableCount > 0 && (
          <div className="segmented small" role="group" aria-label="Source type">
            <button type="button" className={!kind ? 'is-active' : ''} onClick={() => setKind('')}>All</button>
            <button type="button" className={kind === 'text' ? 'is-active' : ''} onClick={() => setKind('text')}>Text</button>
            <button type="button" className={kind === 'table' ? 'is-active' : ''} onClick={() => setKind('table')}>Tables · {tableCount}</button>
          </div>
        )}
        <select className="mini-select" value={sort} onChange={e => setSort(e.target.value)} aria-label="Sort evidence">
          <option value="page">By page</option>
          <option value="confidence">By confidence</option>
        </select>
      </Toolbar>
      <div className="stack">
        {list.map((e, i) => {
          const label = e.evidence_id || `E${i}`;
          const table = e.table_id && tableById(result, e.table_id);
          return (
            <article key={label} className={`item-card evidence${activeLabel === label ? ' is-linked' : ''}`}>
              <div className="item-meta">
                {e.evidence_id && <span className="item-code">{e.evidence_id}</span>}
                <span className="pill tone-green" title={names[e.theme_id]}>{e.theme_id} · {names[e.theme_id] || ''}</span>
                {e.table_id && (
                  <button type="button" className={`pill tone-blue pill-btn${openTable === label ? ' is-active' : ''}`} onClick={() => setOpenTable(o => (o === label ? '' : label))} disabled={!table} title={table ? 'Show table rows' : 'Table not stored in this run'}>
                    <Icon name="table" size={10} /> {e.table_id}
                  </button>
                )}
                <Confidence value={e.confidence} />
                <span className="spacer" />
                <PageChip page={e.page} label={label} text={e.quotation || e.statement} onOpen={onOpen} active={activeLabel === label} />
              </div>
              <p className="prose strong">{e.statement}</p>
              {e.quotation && <blockquote className="quote">“{e.quotation}”</blockquote>}
              {openTable === label && <TableBlock table={table} onOpen={onOpen} />}
            </article>
          );
        })}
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
  const [mode, setMode] = useState('network');
  const rels = result.relationships || [];
  if (!rels.length) return <Empty icon="link" title="No relationships extracted" />;
  const list = rels.filter(r => includes(search, r.subject, r.action, r.object, r.quotation));
  const bySubject = {};
  list.forEach(r => { (bySubject[r.subject] ||= []).push(r); });
  const groups = Object.entries(bySubject).sort((a, b) => b[1].length - a[1].length);
  return (
    <div>
      <Toolbar search={search} onSearch={setSearch} placeholder="Search subject, action, object…" count={list.length}>
        <div className="segmented small" role="tablist" aria-label="Relationship view">
          <button type="button" className={mode === 'network' ? 'is-active' : ''} onClick={() => setMode('network')}><Icon name="network" size={13} /> Network</button>
          <button type="button" className={mode === 'list' ? 'is-active' : ''} onClick={() => setMode('list')}><Icon name="list" size={13} /> List</button>
        </div>
      </Toolbar>
      {mode === 'network' && <RelationGraph result={result} relationships={list} onOpen={onOpen} />}
      {mode === 'list' && (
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
      )}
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
export function Governance({ matrix = [], result, onOpen }) {
  const [search, setSearch] = useState('');
  const [resource, setResource] = useState('');
  const [quotes, setQuotes] = useState(false);
  if (!matrix.length) return <Empty icon="scale" title="No governance data extracted" />;
  const names = Object.fromEntries((result?.themes || []).map(t => [t.theme_id, t.theme_name]));
  const list = matrix.filter(r => (!resource || r.resource === resource) && includes(search, r.resource, r.actor, r.arrangement, r.quotation));
  const groups = {};
  list.forEach(r => { (groups[r.resource || 'Unspecified'] ||= []).push(r); });
  const ordered = Object.entries(groups).sort((a, b) => b[1].length - a[1].length);
  const resources = Object.entries(matrix.reduce((m, r) => ({ ...m, [r.resource]: (m[r.resource] || 0) + 1 }), {}))
    .sort((a, b) => b[1] - a[1]);
  return (
    <div>
      <Toolbar search={search} onSearch={setSearch} placeholder="Search resource, actor, arrangement…" count={list.length}>
        <select className="mini-select" value={resource} onChange={e => setResource(e.target.value)} aria-label="Filter by resource">
          <option value="">All resources · {resources.length}</option>
          {resources.map(([r, n]) => <option key={r} value={r}>{r} · {n}</option>)}
        </select>
        <FilterChip active={quotes} onClick={() => setQuotes(q => !q)}>Show quotations</FilterChip>
      </Toolbar>
      <div className="gov-groups">
        {ordered.map(([res, rows]) => (
          <section key={res} className="gov-group">
            <header><strong>{res}</strong><span className="muted-count">{rows.length}</span></header>
            <ul>
              {rows.map((r, i) => (
                <li key={r.matrix_id || i} className="gov-row">
                  <div className="gov-actor">{r.actor || <span className="muted">Unspecified actor</span>}</div>
                  <div className="gov-text">
                    <p>{r.arrangement}</p>
                    {quotes && r.quotation && <blockquote className="quote small">“{r.quotation}”</blockquote>}
                  </div>
                  <div className="gov-meta">
                    {r.theme_id && <span className="pill tone-green" title={names[r.theme_id]}>{r.theme_id}</span>}
                    <PageChip page={r.page} label={r.matrix_id || r.resource} text={r.quotation || r.arrangement} onOpen={onOpen} />
                  </div>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </div>
  );
}
