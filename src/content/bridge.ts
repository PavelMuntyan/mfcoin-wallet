import { WALLET_NETWORK } from '../shared/network';
import { shouldAnswer } from './routing';

const METHODS = new Set(['mfc_getNetwork', 'mfc_requestAccounts', 'mfc_getAccounts', 'mfc_disconnect', 'mfc_previewTokenOperation', 'mfc_submitTokenOperation', 'mfc_submitTokenMetadata', 'mfc_proveAccounts', 'mfc_requestSignatureCertificate', 'mfc_signDocument']);

window.addEventListener('message', (event) => {
  if (event.source !== window || event.origin !== window.location.origin) return;
  const message = event.data;
  if (!message || message.source !== 'mfcoin-wallet-request' || typeof message.id !== 'string' || !METHODS.has(message.method)) return;
  if (!shouldAnswer(WALLET_NETWORK, message.network, message.method)) return;
  void chrome.runtime.sendMessage({ type: 'dapp.request', request: { origin: window.location.origin, method: message.method, params: message.params } }).then(response => {
    window.postMessage({ source: 'mfcoin-wallet-response', id: message.id, network: WALLET_NETWORK, result: response?.ok ? response.data : undefined, error: response?.ok ? undefined : response?.error || 'Wallet request failed' }, window.location.origin);
  }).catch(error => {
    window.postMessage({ source: 'mfcoin-wallet-response', id: message.id, network: WALLET_NETWORK, error: error instanceof Error ? error.message : 'Wallet request failed' }, window.location.origin);
  });
});
