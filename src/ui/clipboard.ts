// D-08: a copied seed phrase or key does not stay in the clipboard. After the delay, or
// when the wallet window goes away, the clipboard is emptied if it still holds the secret
// (or if the browser will not let us read it back to check).
export const SECRET_CLIPBOARD_MS = 30_000;

interface ClipboardLike { writeText(text: string): Promise<void>; readText?(): Promise<string> }

export async function clearIfStillSecret(clipboard: ClipboardLike, secret: string): Promise<void> {
  let current: string | undefined;
  try { current = await clipboard.readText?.(); } catch { current = undefined; }
  if (current !== undefined && current !== secret) return;
  try { await clipboard.writeText(''); } catch { /* the window lost focus; nothing more we can do */ }
}

export async function copySecretTemporarily(
  clipboard: ClipboardLike,
  secret: string,
  schedule: (run: () => void, ms: number) => unknown = (run, ms) => setTimeout(run, ms),
  onLeave: (run: () => void) => void = run => window.addEventListener('pagehide', run, { once: true })
): Promise<void> {
  await clipboard.writeText(secret);
  let done = false;
  const clear = () => { if (!done) { done = true; void clearIfStillSecret(clipboard, secret); } };
  schedule(clear, SECRET_CLIPBOARD_MS);
  onLeave(clear);
}
