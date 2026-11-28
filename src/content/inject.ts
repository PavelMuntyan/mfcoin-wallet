interface PendingCall {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
}

const pending = new Map<string, PendingCall>();
let nextId = 0;

window.addEventListener('message', (event) => {
  if (event.source !== window || event.origin !== window.location.origin) return;
  const message = event.data;
  if (!message || message.source !== 'mfcoin-wallet-response' || typeof message.id !== 'string') return;
  const call = pending.get(message.id);
  if (!call) return;
  pending.delete(message.id);
  if (message.error) call.reject(new Error(message.error));
  else call.resolve(message.result);
});

Object.assign(globalThis, {
  mfcoin: Object.freeze({
    request({ method, params }: { method: string; params?: unknown }): Promise<unknown> {
      return new Promise((resolve, reject) => {
        nextId += 1;
        const id = `${Date.now().toString(36)}-${nextId.toString(36)}`;
        pending.set(id, { resolve, reject });
        window.postMessage({ source: 'mfcoin-wallet-request', id, method, params }, window.location.origin);
      });
    }
  })
});
