import { WALLET_NETWORK } from '../shared/network';
import { providerNames } from './routing';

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
  if (message.network !== undefined && message.network !== WALLET_NETWORK) return;
  const call = pending.get(message.id);
  if (!call) return;
  pending.delete(message.id);
  if (message.error) call.reject(new Error(message.error));
  else call.resolve(message.result);
});

const provider = Object.freeze({
  network: WALLET_NETWORK,
  request({ method, params }: { method: string; params?: unknown }): Promise<unknown> {
    return new Promise((resolve, reject) => {
      nextId += 1;
      const id = `${WALLET_NETWORK}-${Date.now().toString(36)}-${nextId.toString(36)}`;
      pending.set(id, { resolve, reject });
      window.postMessage({ source: 'mfcoin-wallet-request', id, network: WALLET_NETWORK, method, params }, window.location.origin);
    });
  }
});

for (const name of providerNames(WALLET_NETWORK, 'mfcoin' in globalThis)) {
  Object.defineProperty(globalThis, name, { value: provider, writable: true, configurable: true, enumerable: false });
}
