import React, { useEffect, useMemo, useRef, useState } from 'react';
import Icon, { IconButton } from './Icon';

/**
 * Interactive relationship network.
 *   – nodes are the subjects and objects of extracted relationships,
 *     coloured by entity type and sized by how connected they are
 *   – drag nodes, drag the background to pan, scroll or use the buttons to zoom
 *   – click a node to open its details side by side: role, relationships with
 *     quotations, linked themes and events, and page links into the PDF
 *   – a theme filter keeps only relationships cited on that theme's pages
 *   – the expand button opens the map as a full-screen pop-up
 */

export const TYPE_GROUPS = [
  { id: 'person', label: 'People', color: '#2f55a4', types: ['person', 'officer'] },
  { id: 'institution', label: 'Institutions', color: '#7a4fa3', types: ['institution', 'policy'] },
  { id: 'place', label: 'Places & communities', color: '#2f7a52', types: ['community', 'village', 'location'] },
  { id: 'water', label: 'Water', color: '#1f8a9a', types: ['water_body'] },
  { id: 'land', label: 'Land & infrastructure', color: '#b5762a', types: ['land', 'infrastructure', 'resource'] },
  { id: 'other', label: 'Other', color: '#7a817b', types: [] },
];
const groupOf = type => TYPE_GROUPS.find(g => g.types.includes(type)) || TYPE_GROUPS[TYPE_GROUPS.length - 1];
const keyOf = name => String(name || '').trim().toLowerCase();
const MAX_NODES = 70;
const W = 900, H = 620;

function buildGraph(relationships, entities) {
  const types = {};
  (entities || []).forEach(e => { types[keyOf(e.name)] = e; });
  const keys = Object.keys(types).filter(k => k.length > 3);
  // Exact name first, then a close variant ("the Neeruganti" ~ "neeruganti").
  const findEntity = k => types[k] || types[keys.find(e => k.length > 3 && (k.includes(e) || e.includes(k)))];
  const nodes = new Map();
  const touch = name => {
    const k = keyOf(name);
    if (!k) return null;
    if (!nodes.has(k)) {
      const ent = findEntity(k);
      nodes.set(k, { id: k, name: String(name).trim(), type: ent?.entity_type || 'other', entity: ent, degree: 0 });
    }
    const n = nodes.get(k); n.degree += 1; return n;
  };
  const edges = [];
  relationships.forEach((r, i) => {
    const a = touch(r.subject), b = touch(r.object);
    if (a && b && a !== b) edges.push({ id: r.rel_id || `R${i}`, source: a.id, target: b.id, rel: r });
  });
  let list = [...nodes.values()].sort((x, y) => y.degree - x.degree);
  const hidden = Math.max(0, list.length - MAX_NODES);
  list = list.slice(0, MAX_NODES);
  const keep = new Set(list.map(n => n.id));
  return { nodes: list, edges: edges.filter(e => keep.has(e.source) && keep.has(e.target)), hidden };
}

/** Small deterministic force layout (repulsion + springs + centring). */
function layout(nodes, edges) {
  const pos = {};
  nodes.forEach((n, i) => {
    const a = i * 2.399963; const r = 22 * Math.sqrt(i + 1);
    pos[n.id] = { x: W / 2 + r * Math.cos(a), y: H / 2 + r * Math.sin(a), vx: 0, vy: 0 };
  });
  const k = Math.sqrt((W * H) / Math.max(1, nodes.length)) * 0.55;
  for (let it = 0; it < 320; it++) {
    const t = 1 - it / 320;
    for (let i = 0; i < nodes.length; i++) {
      const p = pos[nodes[i].id];
      for (let j = i + 1; j < nodes.length; j++) {
        const q = pos[nodes[j].id];
        let dx = p.x - q.x, dy = p.y - q.y; let d2 = dx * dx + dy * dy;
        if (d2 < 0.01) { dx = Math.random() - 0.5; dy = Math.random() - 0.5; d2 = 0.5; }
        const f = (k * k) / d2 * 0.9;
        p.vx += dx * f / Math.sqrt(d2); p.vy += dy * f / Math.sqrt(d2);
        q.vx -= dx * f / Math.sqrt(d2); q.vy -= dy * f / Math.sqrt(d2);
      }
    }
    edges.forEach(e => {
      const p = pos[e.source], q = pos[e.target];
      const dx = q.x - p.x, dy = q.y - p.y; const d = Math.sqrt(dx * dx + dy * dy) || 1;
      const f = (d - k) * 0.06;
      p.vx += dx / d * f; p.vy += dy / d * f; q.vx -= dx / d * f; q.vy -= dy / d * f;
    });
    nodes.forEach(n => {
      const p = pos[n.id];
      p.vx += (W / 2 - p.x) * 0.012; p.vy += (H / 2 - p.y) * 0.012;
      const v = Math.sqrt(p.vx * p.vx + p.vy * p.vy); const cap = 18 * t + 1;
      if (v > cap) { p.vx = p.vx / v * cap; p.vy = p.vy / v * cap; }
      p.x = Math.min(W - 30, Math.max(30, p.x + p.vx)); p.y = Math.min(H - 30, Math.max(30, p.y + p.vy));
      p.vx *= 0.55; p.vy *= 0.55;
    });
  }
  // Fit the drawing to the canvas so small or sparse networks still fill it.
  const pts = Object.values(pos);
  const out = {};
  if (!pts.length) return out;
  const minX = Math.min(...pts.map(p => p.x)), maxX = Math.max(...pts.map(p => p.x));
  const minY = Math.min(...pts.map(p => p.y)), maxY = Math.max(...pts.map(p => p.y));
  const pad = 60;
  const scale = Math.min((W - pad * 2) / Math.max(1, maxX - minX), (H - pad * 2) / Math.max(1, maxY - minY), 2.5);
  const ox = (W - (maxX - minX) * scale) / 2, oy = (H - (maxY - minY) * scale) / 2;
  Object.entries(pos).forEach(([id, p]) => { out[id] = { x: ox + (p.x - minX) * scale, y: oy + (p.y - minY) * scale }; });
  return out;
}

export default function RelationGraph({ result, relationships, onOpen }) {
  const themes = useMemo(() => (result.themes || []).filter(t => t.status !== 'NOT_FOUND' && t.page_refs?.length), [result]);
  const [theme, setTheme] = useState('');
  const [hiddenGroups, setHiddenGroups] = useState({});
  const [selected, setSelected] = useState(null);
  const [hover, setHover] = useState(null);
  const [full, setFull] = useState(false);
  const [view, setView] = useState({ k: 1, x: 0, y: 0 });
  const svgRef = useRef(null);
  const drag = useRef(null);

  const rels = useMemo(() => {
    const pages = theme ? new Set((themes.find(t => t.theme_id === theme)?.page_refs || []).map(Number)) : null;
    return relationships.filter(r => !pages || pages.has(Number(r.page)));
  }, [relationships, theme, themes]);

  const graph = useMemo(() => {
    const g = buildGraph(rels, result.entities);
    const nodes = g.nodes.filter(n => !hiddenGroups[groupOf(n.type).id]);
    const ids = new Set(nodes.map(n => n.id));
    return { ...g, nodes, edges: g.edges.filter(e => ids.has(e.source) && ids.has(e.target)) };
  }, [rels, result.entities, hiddenGroups]);

  const [pos, setPos] = useState({});
  useEffect(() => { setPos(layout(graph.nodes, graph.edges)); setView({ k: 1, x: 0, y: 0 }); }, [graph]);
  useEffect(() => { if (selected && !graph.nodes.some(n => n.id === selected)) setSelected(null); }, [graph, selected]);

  useEffect(() => {
    if (!full) return undefined;
    const onKey = e => { if (e.key === 'Escape') setFull(false); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [full]);

  const focus = selected || hover;
  const neighbours = useMemo(() => {
    if (!focus) return null;
    const s = new Set([focus]);
    graph.edges.forEach(e => { if (e.source === focus) s.add(e.target); if (e.target === focus) s.add(e.source); });
    return s;
  }, [focus, graph.edges]);

  const labelled = useMemo(() => new Set(graph.nodes.slice(0, 18).map(n => n.id)), [graph.nodes]);

  // ── Pointer handling: pan on background, move on node ──
  function toGraph(ev) {
    const svg = svgRef.current; const r = svg.getBoundingClientRect();
    const sx = W / r.width, sy = H / r.height;
    return { x: ((ev.clientX - r.left) * sx - view.x) / view.k, y: ((ev.clientY - r.top) * sy - view.y) / view.k, sx, sy };
  }
  function down(ev, nodeId) {
    ev.stopPropagation();
    try { ev.currentTarget.setPointerCapture?.(ev.pointerId); } catch { /* synthetic event */ }
    drag.current = nodeId ? { node: nodeId, moved: false } : { pan: true, cx: ev.clientX, cy: ev.clientY, x: view.x, y: view.y, moved: false };
  }
  function move(ev) {
    const d = drag.current; if (!d) return;
    if (d.node) {
      const p = toGraph(ev); d.moved = true;
      setPos(s => ({ ...s, [d.node]: { x: p.x, y: p.y } }));
    } else {
      const r = svgRef.current.getBoundingClientRect();
      const dx = (ev.clientX - d.cx) * (W / r.width), dy = (ev.clientY - d.cy) * (H / r.height);
      if (Math.abs(dx) + Math.abs(dy) > 3) d.moved = true;
      setView(v => ({ ...v, x: d.x + dx, y: d.y + dy }));
    }
  }
  function up() {
    const d = drag.current; drag.current = null;
    if (d?.node && !d.moved) setSelected(s => (s === d.node ? null : d.node));
    if (d?.pan && !d.moved) setSelected(null);
  }
  function zoom(f, cx = W / 2, cy = H / 2) {
    setView(v => {
      const k = Math.min(4, Math.max(0.35, v.k * f));
      return { k, x: cx - (cx - v.x) * (k / v.k), y: cy - (cy - v.y) * (k / v.k) };
    });
  }
  useEffect(() => {
    const svg = svgRef.current; if (!svg) return undefined;
    const onWheel = ev => {
      ev.preventDefault();
      const r = svg.getBoundingClientRect();
      zoom(ev.deltaY < 0 ? 1.12 : 1 / 1.12, (ev.clientX - r.left) * (W / r.width), (ev.clientY - r.top) * (H / r.height));
    };
    svg.addEventListener('wheel', onWheel, { passive: false });
    return () => svg.removeEventListener('wheel', onWheel);
  });

  const node = graph.nodes.find(n => n.id === selected);
  const radius = n => 6 + Math.min(14, Math.sqrt(n.degree) * 3);
  const groupCounts = useMemo(() => {
    const c = {}; buildGraph(rels, result.entities).nodes.forEach(n => { const g = groupOf(n.type).id; c[g] = (c[g] || 0) + 1; }); return c;
  }, [rels, result.entities]);

  return (
    <div className={`graph-shell${full ? ' is-full' : ''}`} role={full ? 'dialog' : undefined} aria-modal={full || undefined} aria-label="Relationship network">
      {full && <div className="graph-backdrop" onClick={() => setFull(false)} />}
      <div className="graph-frame">
        <header className="graph-toolbar">
          <select className="mini-select" value={theme} onChange={e => setTheme(e.target.value)} aria-label="Map a theme">
            <option value="">All themes</option>
            {themes.map(t => <option key={t.theme_id} value={t.theme_id}>{t.theme_id} · {t.theme_name}</option>)}
          </select>
          <div className="graph-legend" role="group" aria-label="Entity types">
            {TYPE_GROUPS.filter(g => groupCounts[g.id]).map(g => (
              <button key={g.id} type="button" className={hiddenGroups[g.id] ? 'is-off' : ''} onClick={() => setHiddenGroups(h => ({ ...h, [g.id]: !h[g.id] }))} aria-pressed={!hiddenGroups[g.id]}>
                <i style={{ background: g.color }} />{g.label} <em>{groupCounts[g.id]}</em>
              </button>
            ))}
          </div>
          <span className="spacer" />
          <div className="graph-zoom">
            <IconButton icon="zoomOut" label="Zoom out" onClick={() => zoom(1 / 1.25)} size={15} />
            <button type="button" className="zoom-readout" onClick={() => setView({ k: 1, x: 0, y: 0 })} title="Reset view">{Math.round(view.k * 100)}%</button>
            <IconButton icon="zoomIn" label="Zoom in" onClick={() => zoom(1.25)} size={15} />
            <IconButton icon={full ? 'minimize' : 'maximize'} label={full ? 'Close full view (Esc)' : 'Open as full-screen pop-up'} onClick={() => setFull(f => !f)} size={15} />
          </div>
        </header>

        <div className={`graph-body${node ? ' has-detail' : ''}`}>
          <div className="graph-canvas">
            {!graph.nodes.length && <p className="panel-note center">No relationships for this filter.</p>}
            <svg
              ref={svgRef} viewBox={`0 0 ${W} ${H}`} className="graph-svg"
              onPointerDown={e => down(e)} onPointerMove={move} onPointerUp={up} onPointerLeave={up}
            >
              <defs>
                <marker id="rg-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
                  <path d="M0 0L10 5L0 10z" fill="#b9b4a6" />
                </marker>
                <marker id="rg-arrow-on" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
                  <path d="M0 0L10 5L0 10z" fill="#c8623f" />
                </marker>
              </defs>
              <g transform={`translate(${view.x} ${view.y}) scale(${view.k})`}>
                {graph.edges.map(e => {
                  const a = pos[e.source], b = pos[e.target]; if (!a || !b) return null;
                  const on = focus && (e.source === focus || e.target === focus);
                  const dim = focus && !on;
                  const tn = graph.nodes.find(n => n.id === e.target);
                  const dx = b.x - a.x, dy = b.y - a.y, d = Math.sqrt(dx * dx + dy * dy) || 1;
                  const rr = tn ? radius(tn) + 3 : 8;
                  const x2 = b.x - dx / d * rr, y2 = b.y - dy / d * rr;
                  return (
                    <g key={e.id} className={`g-edge${on ? ' is-on' : ''}${dim ? ' is-dim' : ''}`}>
                      <line x1={a.x} y1={a.y} x2={x2} y2={y2} markerEnd={`url(#${on ? 'rg-arrow-on' : 'rg-arrow'})`} />
                      {on && <text x={(a.x + b.x) / 2} y={(a.y + b.y) / 2 - 4} className="g-edge-label">{String(e.rel.action).slice(0, 34)}</text>}
                    </g>
                  );
                })}
                {graph.nodes.map(n => {
                  const p = pos[n.id]; if (!p) return null;
                  const g = groupOf(n.type);
                  const dim = neighbours && !neighbours.has(n.id);
                  const showLabel = labelled.has(n.id) || (neighbours && neighbours.has(n.id)) || view.k > 1.6;
                  return (
                    <g
                      key={n.id}
                      className={`g-node${selected === n.id ? ' is-selected' : ''}${dim ? ' is-dim' : ''}`}
                      transform={`translate(${p.x} ${p.y})`}
                      onPointerDown={e => down(e, n.id)}
                      onPointerEnter={() => setHover(n.id)} onPointerLeave={() => setHover(null)}
                      tabIndex={0} role="button" aria-label={`${n.name}, ${n.degree} relationships`}
                      onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setSelected(n.id); } }}
                    >
                      <circle r={radius(n)} fill={g.color} />
                      {showLabel && <text y={radius(n) + 13} className="g-label">{n.name.length > 28 ? `${n.name.slice(0, 26)}…` : n.name}</text>}
                    </g>
                  );
                })}
              </g>
            </svg>
            <p className="graph-hint">
              {graph.nodes.length} entities · {graph.edges.length} links{graph.hidden ? ` · ${graph.hidden} smaller entities hidden` : ''} · drag to move, scroll to zoom, click for details
            </p>
          </div>
          {node && <NodeDetail node={node} result={result} rels={rels} themes={themes} onOpen={onOpen} onClose={() => setSelected(null)} onPick={id => setSelected(id)} known={new Set(graph.nodes.map(n => n.id))} />}
        </div>
      </div>
    </div>
  );
}

function NodeDetail({ node, result, rels, themes, onOpen, onClose, onPick, known }) {
  const g = groupOf(node.type);
  const out = rels.filter(r => keyOf(r.subject) === node.id);
  const inc = rels.filter(r => keyOf(r.object) === node.id);
  const pages = [...new Set([...(node.entity?.pages || []), ...out.map(r => r.page), ...inc.map(r => r.page)].map(Number).filter(p => p > 0))].sort((a, b) => a - b);
  const pageSet = new Set(pages);
  const linkedThemes = themes
    .map(t => ({ ...t, overlap: (t.page_refs || []).filter(p => pageSet.has(Number(p))).length }))
    .filter(t => t.overlap)
    .sort((a, b) => b.overlap - a.overlap)
    .slice(0, 6);
  const events = (result.events || []).filter(e => [...(e.actors || []), e.location].some(v => keyOf(v) === node.id));
  const Rel = ({ r, other, dir }) => (
    <li>
      <div className="nd-rel">
        {dir === 'in' && <button type="button" className="nd-link" disabled={!known.has(keyOf(other))} onClick={() => onPick(keyOf(other))}>{other}</button>}
        <span className="rel-action">{r.action}</span>
        {dir === 'out' && <button type="button" className="nd-link" disabled={!known.has(keyOf(other))} onClick={() => onPick(keyOf(other))}>{other}</button>}
        <span className="spacer" />
        {Number(r.page) > 0 && (
          <button type="button" className="page-chip" onClick={() => onOpen({ page: Number(r.page), label: r.rel_id || node.name, text: r.quotation })}>p.{r.page}</button>
        )}
      </div>
      {r.quotation && <blockquote className="quote small">“{r.quotation}”</blockquote>}
    </li>
  );
  return (
    <aside className="node-detail" aria-label={`Details for ${node.name}`}>
      <header>
        <span className="nd-dot" style={{ background: g.color }} />
        <div className="grow">
          <strong>{node.name}</strong>
          <span className="micro-label">{String(node.type).replace(/_/g, ' ')} · {node.degree} links</span>
        </div>
        <IconButton icon="close" label="Close details" onClick={onClose} size={15} />
      </header>
      <div className="nd-body">
        {node.entity?.description && <p className="prose">{node.entity.description}</p>}
        {pages.length > 0 && (
          <div className="chip-row">
            {pages.slice(0, 12).map(p => <button key={p} type="button" className="page-chip" onClick={() => onOpen({ page: p, label: node.name, text: '' })}><Icon name="file" size={11} />p.{p}</button>)}
            {pages.length > 12 && <span className="muted-count">+{pages.length - 12}</span>}
          </div>
        )}
        {linkedThemes.length > 0 && (
          <section>
            <h4 className="micro-label">Themes on these pages</h4>
            <ul className="nd-themes">
              {linkedThemes.map(t => (
                <li key={t.theme_id} title={t.summary}><b>{t.theme_id}</b><span>{t.theme_name}</span><em>{t.overlap} p.</em></li>
              ))}
            </ul>
          </section>
        )}
        {out.length > 0 && <section><h4 className="micro-label">Acts on · {out.length}</h4><ul className="nd-list">{out.map((r, i) => <Rel key={`o${i}`} r={r} other={r.object} dir="out" />)}</ul></section>}
        {inc.length > 0 && <section><h4 className="micro-label">Acted on by · {inc.length}</h4><ul className="nd-list">{inc.map((r, i) => <Rel key={`i${i}`} r={r} other={r.subject} dir="in" />)}</ul></section>}
        {events.length > 0 && (
          <section>
            <h4 className="micro-label">Events · {events.length}</h4>
            <ul className="nd-list">
              {events.slice(0, 8).map((e, i) => (
                <li key={i}><div className="nd-rel"><b className="nd-date">{e.date || 'Undated'}</b><span className="grow">{e.description}</span>
                  {Number(e.page) > 0 && <button type="button" className="page-chip" onClick={() => onOpen({ page: Number(e.page), label: e.event_id || node.name, text: e.quotation || e.description })}>p.{e.page}</button>}
                </div></li>
              ))}
            </ul>
          </section>
        )}
      </div>
    </aside>
  );
}
