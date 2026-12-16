export function docTitle(doc) {
  const raw = doc?.doc_name || doc?.filename || doc?.ocr_filename || 'Untitled document';
  return raw.replace(/\.pdf$/i, '');
}

export function modelName(modelId) {
  const shortId = (modelId || 'unknown').split('.').pop();
  const claude = shortId.match(/^claude-(haiku|sonnet|opus)-(\d+)-(\d+)/i);
  if (claude) return `Claude ${cap(claude[1])} ${claude[2]}.${claude[3]}`;
  return shortId
    .replace(/-v\d.*/, '').replace(/:\d+$/, '')
    .split('-').map(cap).join(' ')
    .replace(/^Nova/, 'Nova');
}

function cap(s) { return s ? s[0].toUpperCase() + s.slice(1) : s; }

export function shortDate(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 10);
  return d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

export const STATUS_META = {
  PRESENT:   { label: 'Present',   tone: 'green' },
  PARTIAL:   { label: 'Partial',   tone: 'amber' },
  LIMITED:   { label: 'Limited',   tone: 'sand' },
  UNCERTAIN: { label: 'Uncertain', tone: 'blue' },
  NOT_FOUND: { label: 'Not found', tone: 'grey' },
};

export const STATUS_ORDER = ['PRESENT', 'PARTIAL', 'LIMITED', 'UNCERTAIN', 'NOT_FOUND'];

/** Every item in a result that cites a given page. */
export function itemsOnPage(result, page) {
  if (!result || !page) return { total: 0 };
  const p = Number(page);
  const on = v => Number(v) === p;
  const out = {
    themes: (result.themes || []).filter(t => (t.page_refs || []).some(on)),
    evidence: (result.evidence || []).filter(e => on(e.page)),
    events: (result.events || []).filter(e => on(e.page)),
    relationships: (result.relationships || []).filter(r => on(r.page)),
    governance: (result.governance_matrix || []).filter(g => on(g.page)),
    entities: (result.entities || []).filter(e => (e.pages || []).some(on)),
  };
  out.total = Object.values(out).reduce((n, list) => n + list.length, 0);
  return out;
}

/** Count of cited items per page, for the page-density strip. */
export function pageDensity(result) {
  const counts = {};
  const add = p => { const n = Number(p); if (n > 0) counts[n] = (counts[n] || 0) + 1; };
  (result?.evidence || []).forEach(e => add(e.page));
  (result?.events || []).forEach(e => add(e.page));
  (result?.relationships || []).forEach(r => add(r.page));
  (result?.governance_matrix || []).forEach(g => add(g.page));
  (result?.themes || []).forEach(t => (t.page_refs || []).forEach(add));
  return counts;
}
