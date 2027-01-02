type MessageListener = (request: unknown, sender: { id: string; url: string }, sendResponse: (response: unknown) => void) => boolean | void;

const listeners = new Set<MessageListener>();
let lastError: { message: string } | undefined;

function readValue(key: string): unknown {
  const value = localStorage.getItem(key);
  // Versions up to 0.7.34 could store the word "undefined", which is not JSON: it means "no value".
  return value === null || value === 'undefined' ? undefined : JSON.parse(value);
}

/** Like Chrome: a key whose value is undefined is left as it is. Everything is turned into text before the first write. */
function serialized(values: Record<string, unknown>): Array<[string, string]> {
  return Object.entries(values).filter(([, value]) => value !== undefined).map(([key, value]) => [key, JSON.stringify(value)]);
}

/** Does the work once and answers once; an error is in chrome.runtime.lastError during the answer, as in Chrome. */
function answer<T>(work: () => T, callback: (result?: T) => void): void {
  queueMicrotask(() => {
    let result: T | undefined;
    lastError = undefined;
    try {
      result = work();
    } catch (error) {
      lastError = { message: error instanceof Error ? error.message : 'Storage operation failed' };
    }
    try {
      callback(result);
    } finally {
      lastError = undefined;
    }
  });
}

export function installWebChrome(): void {
  const runtime = {
    id: 'mfcoin-wallet-web',
    get lastError() {
      return lastError;
    },
    getManifest() {
      return { version: process.env.MFCOIN_WALLET_VERSION || '0.7.35.1' };
    },
    getURL(path: string) {
      return new URL(path, globalThis.location?.href || 'https://appassets.androidplatform.net/assets/index.html').href;
    },
    onMessage: {
      addListener(next: MessageListener) {
        listeners.add(next);
      },
      removeListener(next: MessageListener) {
        listeners.delete(next);
      }
    },
    async sendMessage(request: unknown): Promise<unknown> {
      if (listeners.size === 0) throw new Error('Wallet background is not initialized');
      return new Promise((resolve, reject) => {
        let responded = false;
        let asynchronous = false;
        let caught: unknown;
        for (const next of [...listeners]) {
          try {
            const result = next(request, { id: runtime.id, url: runtime.getURL('index.html') }, (response) => {
              if (responded) return;
              responded = true;
              resolve(response);
            });
            if (result === true) asynchronous = true;
          } catch (error) {
            caught ||= error;
          }
        }
        if (!responded && !asynchronous) reject(caught || new Error('Wallet background did not respond'));
      });
    }
  };

  const sessionValues = new Map<string, string>();
  const session = {
    get(key: string, callback: (values?: Record<string, unknown>) => void) {
      answer(() => {
        const value = sessionValues.get(key);
        return { [key]: value === undefined ? undefined : JSON.parse(value) };
      }, callback);
    },
    set(values: Record<string, unknown>, callback: () => void) {
      answer(() => {
        for (const [key, value] of serialized(values)) sessionValues.set(key, value);
      }, () => callback());
    },
    remove(key: string, callback: () => void) {
      answer(() => {
        sessionValues.delete(key);
      }, () => callback());
    }
  };

  const chrome = {
    runtime,
    storage: {
      local: {
        get(key: string, callback: (values?: Record<string, unknown>) => void) {
          answer(() => ({ [key]: readValue(key) }), callback);
        },
        set(values: Record<string, unknown>, callback: () => void) {
          answer(() => {
            for (const [key, value] of serialized(values)) localStorage.setItem(key, value);
          }, () => callback());
        },
        remove(key: string, callback: () => void) {
          answer(() => localStorage.removeItem(key), () => callback());
        }
      },
      session
    }
  };

  Object.assign(globalThis, { chrome });
}
