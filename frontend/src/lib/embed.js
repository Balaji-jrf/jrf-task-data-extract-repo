import { useEffect, useState } from 'react';
import { setEmbeddedToken } from '../api';

// Origins allowed to embed this app and hand it a session token.
const DEFAULT_PARENT_ORIGINS = [
  'https://breathe-task1.skillrouteai.com',
  'https://jrf-nlp-pipeline.skillrouteai.com',
  'http://localhost:3000',
];

const PARENT_ORIGINS = (process.env.REACT_APP_PARENT_ORIGINS || '')
  .split(',').map(s => s.trim()).filter(Boolean);

const ALLOWED = PARENT_ORIGINS.length ? PARENT_ORIGINS : DEFAULT_PARENT_ORIGINS;

export const isEmbedded = (() => {
  try { return window.self !== window.top; } catch { return true; }
})();

/**
 * When running inside the BREATHE main app (as a tab iframe), announce
 * readiness to the parent and accept the signed-in session from it.
 * Mirrors the Research Atlas handshake: origin- and source-checked
 * postMessage, token never placed in the URL.
 */
export function useEmbeddedSession() {
  const [session, setSession] = useState(null);

  useEffect(() => {
    if (!isEmbedded) return undefined;
    function onMessage(event) {
      if (!ALLOWED.includes(event.origin)) return;
      if (event.source !== window.parent) return;
      if (event.data?.type !== 'BREATHE_EXTRACTION_AUTH') return;
      setEmbeddedToken(event.data.token);
      setSession({ username: event.data.username || '', origin: event.origin });
    }
    window.addEventListener('message', onMessage);
    ALLOWED.forEach(origin => {
      try { window.parent.postMessage({ type: 'BREATHE_EXTRACTION_READY' }, origin); } catch { /* origin mismatch */ }
    });
    return () => window.removeEventListener('message', onMessage);
  }, []);

  return session;
}
