/**
 * The Back button of Android closes the open view first. The app is one page, and its activity asks the WebView to go
 * back while there is a page to go back to: so every open view is one step in the history of the page.
 */
type Page = Pick<Window, 'addEventListener'> & { history: Pick<History, 'state' | 'pushState' | 'go'> };

export function createSystemBack(page: Page) {
  const open: Array<() => boolean | void> = [];
  let moving = false;
  const step = (): number => Number((page.history.state as { walletStep?: number } | null)?.walletStep) || 0;

  /** Makes the history as deep as the open views. */
  function sync(): void {
    if (moving) return;
    if (step() > open.length) {
      moving = true;
      page.history.go(open.length - step());
    }
    while (!moving && step() < open.length) page.history.pushState({ walletStep: step() + 1 }, '');
  }

  page.addEventListener('popstate', () => {
    while (!moving && open.length > step()) {
      const close = open.pop()!;
      if (close() !== false) continue;
      open.push(close);
      break;
    }
    moving = false;
    sync();
  });
  // A reload (the background lock) keeps the steps of views that are gone.
  sync();

  return {
    /** `close` answers false when the view cannot close now: its step comes back. Returns what ends it, for a view that closes in another way. */
    opened(close: () => boolean | void): () => void {
      open.push(close);
      sync();
      return () => {
        const at = open.indexOf(close);
        if (at < 0) return;
        open.splice(at, 1);
        queueMicrotask(sync);
      };
    }
  };
}
