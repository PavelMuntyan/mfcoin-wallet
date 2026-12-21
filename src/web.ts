import { installWebChrome } from './web/chrome-shim';
import { installBackgroundLock } from './web/background-lock';

document.documentElement.classList.add('web-wallet');
installWebChrome();
installBackgroundLock({
  now: () => Date.now(),
  hidden: () => document.visibilityState === 'hidden',
  onVisibilityChange: run => document.addEventListener('visibilitychange', run),
  schedule: (run, ms) => { const timer = setTimeout(run, ms); return () => clearTimeout(timer); },
  // Reloading drops the in-memory vault key; skip it when there is nothing unlocked to protect.
  lock: () => { void import('./background/vault').then(vault => { if (vault.isUnlocked()) window.location.reload(); }); }
});
void import('./background').then(() => import('./index')).catch((error: unknown) => {
  document.body.textContent = error instanceof Error ? error.message : 'Unable to initialize wallet';
});
