import type { MfcNetwork } from '../shared/accounts';

// D-10: a Main Net build and a Testnet 2 build can both be installed in one browser and
// both see every request a page posts. A request tagged with a network is answered only
// by the build for that network. Untagged requests (older pages) belong to Main Net; the
// test build still answers mfc_getNetwork so pages can detect that it is switched on.
export function shouldAnswer(buildNetwork: MfcNetwork, requestNetwork: unknown, method: string): boolean {
  if (requestNetwork === 'mainnet' || requestNetwork === 'testnet') return requestNetwork === buildNetwork;
  if (requestNetwork !== undefined) return false;
  return buildNetwork === 'mainnet' || method === 'mfc_getNetwork';
}

// The Main Net build always owns window.mfcoin; a test build takes it only when no
// other wallet has, and always exposes window.mfcoinTestnet.
export function providerNames(buildNetwork: MfcNetwork, mfcoinTaken: boolean): string[] {
  if (buildNetwork === 'mainnet') return ['mfcoin'];
  return mfcoinTaken ? ['mfcoinTestnet'] : ['mfcoin', 'mfcoinTestnet'];
}
