import { useEffect, useState } from 'react';
import { fetchSourceDocument } from '../api';

// Presigned URLs expire, so cache them briefly per document.
const cache = new Map();
const TTL_MS = 10 * 60 * 1000;

export default function useSourceUrl(documentId) {
  const [state, setState] = useState({ url: '', loading: !!documentId, error: '' });

  useEffect(() => {
    if (!documentId) { setState({ url: '', loading: false, error: '' }); return undefined; }
    const hit = cache.get(documentId);
    if (hit && Date.now() - hit.at < TTL_MS) {
      setState({ url: hit.url, loading: false, error: '' });
      return undefined;
    }
    let live = true;
    setState({ url: '', loading: true, error: '' });
    fetchSourceDocument(documentId)
      .then(data => {
        if (!data.s3_presigned_url) throw new Error('No source file is available for this document.');
        cache.set(documentId, { url: data.s3_presigned_url, at: Date.now() });
        if (live) setState({ url: data.s3_presigned_url, loading: false, error: '' });
      })
      .catch(e => live && setState({ url: '', loading: false, error: e.message }));
    return () => { live = false; };
  }, [documentId]);

  return state;
}
