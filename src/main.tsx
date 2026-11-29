import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { Gate } from './components/Gate';
import './styles.css';

const root = document.getElementById('root');
if (root) {
  createRoot(root).render(
    <StrictMode>
      <Gate />
    </StrictMode>,
  );
}

// The website is installable; the Android shell ships its own copy of the app
// and cannot register a service worker, so it skips this.
if ('serviceWorker' in navigator && import.meta.env.PROD && !import.meta.env.VITE_API_BASE) {
  window.addEventListener('load', () => {
    // Never trust a cached copy of the worker itself, or a deploy could take
    // hours to reach people who already have the app installed.
    navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' }).catch(() => undefined);
  });
}
