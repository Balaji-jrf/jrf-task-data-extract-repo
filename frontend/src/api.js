// api.js — jrf-task-dataextraction API client
const API_URL =
  process.env.REACT_APP_API_URL ||
  'https://o0dqnexpsg.execute-api.ap-southeast-2.amazonaws.com/prod';

function _authHeader() {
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

export async function pollJobUntilDone(job_id, onStatus, intervalMs = 6000, maxAttempts = 100) {
  for (let i = 0; i < maxAttempts; i++) {
    await new Promise(r => setTimeout(r, intervalMs));
    const job = await fetchJobStatus(job_id);
    onStatus?.(job.status, Math.round(((i + 1) * intervalMs) / 1000));
    if (job.status === 'completed' || job.status === 'failed') return job;
  }
  throw new Error('Extraction timed out after 10 minutes');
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
