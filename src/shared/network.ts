import type { MfcNetwork } from './accounts';

const configuredNetwork = process.env.MFCOIN_NETWORK || 'testnet';
if (configuredNetwork !== 'testnet' && configuredNetwork !== 'mainnet') throw new Error('Unsupported wallet network');

export const WALLET_NETWORK: MfcNetwork = configuredNetwork;
export const NETWORK_LABEL = WALLET_NETWORK === 'mainnet' ? 'Main Net' : 'Testnet 115';
export const ADDRESS_HRP = WALLET_NETWORK === 'mainnet' ? 'mfcx' : 'tmfcx';
export const GENESIS_HASH = process.env.MFCOIN_GENESIS_HASH || '0xdb6842ad250eddde81a55be24cd1ef203bce74515ecca97eaac70fed44039092';
export const EXPLORER_WEB_URL = (process.env.MFCOIN_EXPLORER_WEB_URL || 'https://mf.life/explorer').replace(/\/$/, '');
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
