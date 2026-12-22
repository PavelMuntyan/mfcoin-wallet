import { installWebChrome } from './web/chrome-shim';
import { installBackgroundLock } from './web/background-lock';

document.documentElement.classList.add('web-wallet');
installWebChrome();
// Reloading drops the in-memory vault key; skip it when there is nothing unlocked to protect.
const lockWallet = () => { void import('./background/vault').then(vault => { if (vault.isUnlocked()) window.location.reload(); }); };
// The Android app calls this itself after a minute in the background: the WebView does not
// always see the page hidden (2026-12-22, the wallet stayed open after minutes asleep).
(window as unknown as { mfcoinBackgroundLock?: () => void }).mfcoinBackgroundLock = lockWallet;
installBackgroundLock({
  now: () => Date.now(),
  hidden: () => document.visibilityState === 'hidden',
  onVisibilityChange: run => document.addEventListener('visibilitychange', run),
  schedule: (run, ms) => { const timer = setTimeout(run, ms); return () => clearTimeout(timer); },
  lock: lockWallet
});
void import('./background').then(() => import('./index')).catch((error: unknown) => {
  document.body.textContent = error instanceof Error ? error.message : 'Unable to initialize wallet';
});
