// api.js — jrf-task-dataextraction API client
const API_URL =
  process.env.REACT_APP_API_URL ||
  'https://o0dqnexpsg.execute-api.ap-southeast-2.amazonaws.com/prod';

// Token handed over by the parent BREATHE shell when embedded as a tab.
let embeddedToken = null;
export function setEmbeddedToken(token) { embeddedToken = token || null; }

function _authHeader() {
  if (embeddedToken) return { Authorization: `Bearer ${embeddedToken}` };
  try {
    const stored = JSON.parse(localStorage.getItem('breathe_auth'));
    if (stored?.token) return { Authorization: `Bearer ${stored.token}` };
  } catch { /* ignore */ }
  return {};
}

async function _get(path) {
  const res = await fetch(`${API_URL}${path}`, { headers: _authHeader() });
  const data = await res.json();
  if (!res.ok) throw new Error(data.detail || `Request failed (${res.status})`);
  return data;
}

async function _post(path, body) {
  const res = await fetch(`${API_URL}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ..._authHeader() },
    body: JSON.stringify(body),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.detail || `Request failed (${res.status})`);
  return data;
}

// ── Documents (tag-filtered, completed OCR only) ──────────────────────────────
export async function fetchDocuments(tag) {
  const qs = tag && tag !== 'all' ? `?tag=${encodeURIComponent(tag)}` : '';
  const data = await _get(`/api/extraction/documents${qs}`);
  return data.documents || [];
}

export async function fetchSourceDocument(document_id) {
  // lite: skip the server-side OCR read; only the source file URL is needed here.
  return _get(`/document/${encodeURIComponent(document_id)}?lite=1`);
}

// OCR text per page (works for scanned PDFs that have no text layer). Cached per document.
const pageTextCache = {};
export function fetchPageText(document_id) {
  if (!pageTextCache[document_id]) {
    pageTextCache[document_id] = _get(`/api/extraction/evaluation/${encodeURIComponent(document_id)}/pages`)
      .then(d => d.pages || [])
      .catch(err => { delete pageTextCache[document_id]; throw err; });
  }
  return pageTextCache[document_id];
}

// ── Extraction API ────────────────────────────────────────────────────────────
export async function fetchExtractionModels() {
  const data = await _get('/api/extraction/models');
  return data.models || [];
}

export async function startExtraction(document_id, model_id) {
  return _post('/api/extraction/process', { document_id, model_id });
}

export async function fetchJobStatus(job_id) {
  return _get(`/api/extraction/jobs/${job_id}`);
}

// Long documents run in several worker segments, so allow up to an hour.
export async function pollJobUntilDone(job_id, onStatus, intervalMs = 6000, maxAttempts = 600) {
  const startedAt = Date.now();
  for (let i = 0; i < maxAttempts; i++) {
    await new Promise(r => setTimeout(r, intervalMs));
    const job = await fetchJobStatus(job_id);
    onStatus?.(job.status, Math.round((Date.now() - startedAt) / 1000), job);
    if (job.status === 'completed' || job.status === 'failed') return job;
  }
  const minutes = Math.ceil((intervalMs * maxAttempts) / 60000);
  throw new Error(`Extraction timed out after ${minutes} minutes`);
}

export async function fetchExtractionResults(document_id) {
  const data = await _get(`/api/extraction/results/${document_id}`);
  return data.results || [];
}

export async function fetchFullResult(document_id, job_id) {
  const data = await _get(`/api/extraction/results/${document_id}/${job_id}`);
  return data.result || null;
}

export async function fetchModelComparison(document_id) {
  return _get(`/api/extraction/compare/${document_id}`);
}

// ── Chat against extracted evidence ──────────────────────────────────────────
export async function chatWithDocument(document_id, question, model_id, job_id) {
  return _post('/api/extraction/chat', { document_id, question, model_id, job_id });
}

export async function chatWithDocuments(documents, question, model_id) {
  return _post('/api/extraction/chat', { documents, question, model_id });
}

// ── Shared document tags (stored by the main app in the taxonomy table) ─────
export const DEFAULT_DOCUMENT_TAGS = ['Historical Document', 'Policy Document', 'Archival Record'];
let tagsPromise = null;
export function fetchDocumentTags() {
  if (!tagsPromise) {
    tagsPromise = _get('/api/database/taxonomy')
      .then(d => {
        const tags = d?.settings?.document_tags;
        return Array.isArray(tags) && tags.length ? tags : DEFAULT_DOCUMENT_TAGS;
      })
      .catch(() => { tagsPromise = null; return DEFAULT_DOCUMENT_TAGS; });
  }
  return tagsPromise;
}

// ── Evaluation ───────────────────────────────────────────────────────────────
export async function fetchEvaluation(document_id) {
  return _get(`/api/extraction/evaluation${document_id ? `/${encodeURIComponent(document_id)}` : ''}`);
}

export async function startJudge(document_id, job_id, judge_model) {
  return _post(`/api/extraction/evaluation/${encodeURIComponent(document_id)}/${encodeURIComponent(job_id)}/judge`,
    judge_model ? { judge_model } : {});
}

export async function fetchJudge(document_id, job_id) {
  const data = await _get(`/api/extraction/evaluation/${encodeURIComponent(document_id)}/${encodeURIComponent(job_id)}/judge`);
  return data.judge || null;
}

// The reviewer is the signed-in BREATHE user; the server reads it from the token.
export async function fetchReviews(document_id, job_id) {
  return _get(`/api/extraction/evaluation/${encodeURIComponent(document_id)}/${encodeURIComponent(job_id)}/reviews`);
}

export async function fetchReference(document_id) {
  return _get(`/api/extraction/evaluation/${encodeURIComponent(document_id)}/reference`);
}

export async function saveReference(document_id, reference) {
  const data = await _post(`/api/extraction/evaluation/${encodeURIComponent(document_id)}/reference`, reference);
  return data.reference;
}

export async function saveReview(document_id, job_id, review) {
  const data = await _post(`/api/extraction/evaluation/${encodeURIComponent(document_id)}/${encodeURIComponent(job_id)}/reviews`, review);
  return data.review;
}
