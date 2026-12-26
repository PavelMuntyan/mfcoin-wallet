// D-08: a copied seed phrase or key does not stay in the clipboard. After the delay, or
// when the wallet window goes away, the clipboard is emptied if it still holds the secret
// (or if the browser will not let us read it back to check).
export const SECRET_CLIPBOARD_MS = 30_000;

interface ClipboardLike { writeText(text: string): Promise<void>; readText?(): Promise<string> }

// The Android app copies through its own bridge: the clip is marked sensitive (keyboards and
// the clipboard preview do not show or keep it) and the app empties it after the delay, also
// when it comes back from sleep. See AndroidShell.java.
export interface NativeClipboard { copySensitive(text: string): void; clearSensitive(): void }

declare global {
  var MFCoinAndroid: (NativeClipboard & { setTheme?(theme: string): void }) | undefined;
}

export async function clearIfStillSecret(clipboard: ClipboardLike, secret: string): Promise<void> {
  let current: string | undefined;
  try { current = await clipboard.readText?.(); } catch { current = undefined; }
  if (current !== undefined && current !== secret) return;
  try { await clipboard.writeText(''); } catch { /* the window lost focus; nothing more we can do */ }
}

const onPageReturn = (run: () => void) => typeof document !== 'undefined' && document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') run();
});

export async function copySecretTemporarily(
  clipboard: ClipboardLike,
  secret: string,
  schedule: (run: () => void, ms: number) => unknown = (run, ms) => setTimeout(run, ms),
  onLeave: (run: () => void) => void = run => window.addEventListener('pagehide', run, { once: true }),
  // Timers sleep with a backgrounded tab or phone, so the delay is checked again on return.
  onReturn: (run: () => void) => void = onPageReturn,
  now: () => number = () => Date.now()
): Promise<void> {
  await clipboard.writeText(secret);
  let done = false;
  const expiresAt = now() + SECRET_CLIPBOARD_MS;
  const clear = () => { if (!done) { done = true; void clearIfStillSecret(clipboard, secret); } };
  schedule(clear, SECRET_CLIPBOARD_MS);
  onLeave(clear);
  onReturn(() => { if (now() >= expiresAt) clear(); });
}

export async function copySecret(
  secret: string,
  native: NativeClipboard | undefined = globalThis.MFCoinAndroid,
  clipboard: ClipboardLike = navigator.clipboard,
  onLeave: (run: () => void) => void = run => window.addEventListener('pagehide', run, { once: true })
): Promise<void> {
  if (native && typeof native.copySensitive === 'function') {
    native.copySensitive(secret);
    onLeave(() => native.clearSensitive());
    return;
  }
  await copySecretTemporarily(clipboard, secret);
}
