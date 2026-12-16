import { useEffect, useState } from 'react';
import { fetchExtractionResults, fetchFullResult } from '../api';

const runsCache = new Map();
const resultCache = new Map();

/** Extraction runs (newest first) for one document. */
export function useRuns(documentId, refreshKey = 0) {
  const [state, setState] = useState({ runs: runsCache.get(documentId) || [], loading: !!documentId && !runsCache.has(documentId), error: '' });
  useEffect(() => {
    if (!documentId) { setState({ runs: [], loading: false, error: '' }); return undefined; }
    let live = true;
    if (runsCache.has(documentId) && !refreshKey) setState({ runs: runsCache.get(documentId), loading: false, error: '' });
    else setState(s => ({ ...s, loading: true, error: '' }));
    fetchExtractionResults(documentId)
      .then(rs => {
        const runs = [...rs].sort((a, b) => String(b.completed_at || '').localeCompare(String(a.completed_at || '')));
        runsCache.set(documentId, runs);
        if (live) setState({ runs, loading: false, error: '' });
      })
      .catch(e => live && setState({ runs: [], loading: false, error: e.message }));
    return () => { live = false; };
  }, [documentId, refreshKey]);
  return state;
}

/** Full extraction result JSON for one run. */
export function useResult(documentId, jobId) {
  const key = `${documentId}/${jobId}`;
  const [state, setState] = useState({ result: null, loading: false, error: '' });
  useEffect(() => {
    if (!documentId || !jobId) { setState({ result: null, loading: false, error: '' }); return undefined; }
    if (resultCache.has(key)) { setState({ result: resultCache.get(key), loading: false, error: '' }); return undefined; }
    let live = true;
    setState({ result: null, loading: true, error: '' });
    fetchFullResult(documentId, jobId)
      .then(r => { resultCache.set(key, r); if (live) setState({ result: r, loading: false, error: '' }); })
      .catch(e => live && setState({ result: null, loading: false, error: e.message }));
    return () => { live = false; };
  }, [documentId, jobId, key]);
  return state;
}
