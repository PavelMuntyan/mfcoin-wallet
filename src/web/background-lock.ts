// D-09: the Android (and web) wallet runs the vault in the page itself. When the app is
// in the background for longer than the grace period, the page reloads on return, which
// drops the in-memory vault key and shows the unlock screen. A timer also locks while
// hidden, in case the WebView keeps running scripts in the background.
export const BACKGROUND_LOCK_MS = 60_000;

export interface BackgroundLockHooks {
  now(): number;
  hidden(): boolean;
  onVisibilityChange(run: () => void): void;
  schedule(run: () => void, ms: number): () => void;
  lock(): void;
}

export function installBackgroundLock(hooks: BackgroundLockHooks): void {
  let hiddenAt: number | undefined;
  let cancel: (() => void) | undefined;
  hooks.onVisibilityChange(() => {
    if (hooks.hidden()) {
      hiddenAt = hooks.now();
      cancel?.();
      cancel = hooks.schedule(hooks.lock, BACKGROUND_LOCK_MS);
      return;
    }
    cancel?.();
    cancel = undefined;
    if (hiddenAt !== undefined && hooks.now() - hiddenAt >= BACKGROUND_LOCK_MS) hooks.lock();
    hiddenAt = undefined;
  });
}
