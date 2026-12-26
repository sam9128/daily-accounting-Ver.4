import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { watchForUpdates } from './lib/updates.js';
import App from './App.jsx';
import './styles.css';
import './logic.css';
import './mobile.css';

// Desktop browsers turn the wheel into a change of the focused number. Letting go
// of the field until the next frame scrolls the page instead.
window.addEventListener('wheel', ({ target }) => {
  if (target.type !== 'number' || target !== document.activeElement) return;
  target.blur();
  requestAnimationFrame(() => target.focus({ preventScroll: true }));
}, { passive: true });

if (import.meta.env.PROD) watchForUpdates(() => window.dispatchEvent(new Event('book-update-ready')));
createRoot(document.getElementById('root')).render(<StrictMode><App /></StrictMode>);
