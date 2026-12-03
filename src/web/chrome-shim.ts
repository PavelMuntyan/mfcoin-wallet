type MessageListener = (request: unknown, sender: { id: string; url: string }, sendResponse: (response: unknown) => void) => boolean | void;

const listeners = new Set<MessageListener>();
let lastError: { message: string } | undefined;

function readValue(key: string): unknown {
  const value = localStorage.getItem(key);
  return value === null ? undefined : JSON.parse(value);
}

function callbackWithError(callback: () => void): void {
  queueMicrotask(() => {
    try {
      lastError = undefined;
      callback();
    } catch (error) {
      lastError = { message: error instanceof Error ? error.message : 'Storage operation failed' };
      callback();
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
      return { version: process.env.MFCOIN_WALLET_VERSION || '0.7.15' };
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
      if (listeners.size === 0) throw new Error('Фоновый процесс кошелька не инициализирован');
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
    get(key: string, callback: (values: Record<string, unknown>) => void) {
      const value = sessionValues.get(key);
      callbackWithError(() => callback({ [key]: value === undefined ? undefined : JSON.parse(value) }));
    },
    set(values: Record<string, unknown>, callback: () => void) {
      callbackWithError(() => {
        for (const [key, value] of Object.entries(values)) sessionValues.set(key, JSON.stringify(value));
        callback();
      });
    },
    remove(key: string, callback: () => void) {
      callbackWithError(() => {
        sessionValues.delete(key);
        callback();
      });
    }
  };

  const chrome = {
    runtime,
    storage: {
      local: {
        get(key: string, callback: (values: Record<string, unknown>) => void) {
          callbackWithError(() => callback({ [key]: readValue(key) }));
        },
        set(values: Record<string, unknown>, callback: () => void) {
          callbackWithError(() => {
            for (const [key, value] of Object.entries(values)) localStorage.setItem(key, JSON.stringify(value));
            callback();
          });
        },
        remove(key: string, callback: () => void) {
          callbackWithError(() => {
            localStorage.removeItem(key);
            callback();
          });
        }
      },
      session
    }
  };

  Object.assign(globalThis, { chrome });
}
