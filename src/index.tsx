import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import ErrorBoundary from './ui/ErrorBoundary';
import { manageServiceWorker } from './web/service-worker';

const container = document.getElementById('root');

if (document.documentElement.classList.contains('side-panel')) {
  const fitSidePanel = () => {
    const scale = Math.min(1, window.innerWidth / 320);
    document.documentElement.style.setProperty('--side-panel-scale', scale.toString());
  };
  fitSidePanel();
  window.addEventListener('resize', fitSidePanel);
}

void manageServiceWorker(
  window.location,
  'serviceWorker' in navigator ? navigator.serviceWorker : undefined,
  typeof caches === 'undefined' ? undefined : caches
).catch(() => undefined);

if (!container) {
  throw new Error('Wallet root is missing');
}

createRoot(container).render(
  <StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </StrictMode>
);
