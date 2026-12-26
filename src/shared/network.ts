import type { MfcNetwork } from './accounts';

const configuredNetwork = process.env.MFCOIN_NETWORK || 'testnet';
if (configuredNetwork !== 'testnet' && configuredNetwork !== 'mainnet') throw new Error('Unsupported wallet network');

export const WALLET_NETWORK: MfcNetwork = configuredNetwork;
// Testnet 2 (live since 2026-12-09, wss://mf.life/ws) is the default test network; Testnet 115
// is stopped. A Main Net build always names its genesis (scripts/build.mjs refuses otherwise).
export const TESTNET_2_GENESIS = '0xfb9eb1e056d815df2090d33f049d1e823430eb7d700cc12eb6949acac470382a';
export const TESTNET_115_GENESIS = '0xdb6842ad250eddde81a55be24cd1ef203bce74515ecca97eaac70fed44039092';
export const GENESIS_HASH = process.env.MFCOIN_GENESIS_HASH || TESTNET_2_GENESIS;

/** The name shown in the wallet: test builds are named after the genesis they are pinned to. */
export function networkLabel(network: MfcNetwork, genesis: string): string {
  if (network === 'mainnet') return 'Main Net';
  switch (genesis.toLowerCase()) {
    case TESTNET_2_GENESIS: return 'Testnet 2';
    case TESTNET_115_GENESIS: return 'Testnet 115';
    default: return 'Testnet';
  }
}

export const NETWORK_LABEL = networkLabel(WALLET_NETWORK, GENESIS_HASH);
export const ADDRESS_HRP = WALLET_NETWORK === 'mainnet' ? 'mfcx' : 'tmfcx';
export const EXPLORER_WEB_URL = (process.env.MFCOIN_EXPLORER_WEB_URL
  || (GENESIS_HASH.toLowerCase() === TESTNET_2_GENESIS ? 'https://mf.life/testnet-explorer' : 'https://mf.life/explorer')).replace(/\/$/, '');
export const EXPLORER_API_URL = (process.env.MFCOIN_EXPLORER_URL || 'https://mf.life/api/explorer').replace(/\/$/, '');

export function networkStorageKey(key: string): string {
  return WALLET_NETWORK === 'testnet' ? key : `${key}.${WALLET_NETWORK}`;
}

export function assertWalletNetwork(network: MfcNetwork): void {
  if (network !== WALLET_NETWORK) throw new Error('Account network does not match this wallet build');
}
// D-04: the certificate fee goes only to the Treasury this build was released for.
// A node reporting another Treasury gets no signature; a governance change of the
// Treasury therefore needs a wallet update.
export const TREASURY_ACCOUNT = (process.env.MFCOIN_TREASURY_ACCOUNT
  || (WALLET_NETWORK === 'mainnet' ? '0x00b50243647e8bbb0b9a1517b2193748884ed9b15fcbfdb5dc69110f34af3c2d' : '')).toLowerCase();
