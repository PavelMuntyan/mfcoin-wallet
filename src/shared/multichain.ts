/**
 * Multi-chain «view only» (phase 1): addresses derived from the seed phrase of an MFC seed account
 * and native balances read from public endpoints. Nothing here signs or sends on other chains.
 * See ENGINE.md for the API, the derivation paths and the endpoints.
 */

export type ExternalChain =
  | 'bitcoin'
  | 'litecoin'
  | 'dogecoin'
  | 'ethereum'
  | 'bsc'
  | 'polygon'
  | 'arbitrum'
  | 'base'
  | 'avalanche'
  | 'solana'
  | 'cosmos'
  | 'tron'
  | 'ton'
  | 'near'
  | 'aptos'
  | 'sui'
  | 'hedera'
  | 'polkadot';

export const EXTERNAL_CHAINS: readonly ExternalChain[] = [
  'bitcoin', 'litecoin', 'dogecoin',
  'ethereum', 'bsc', 'polygon', 'arbitrum', 'base', 'avalanche',
  'solana', 'cosmos', 'tron', 'ton', 'near', 'aptos', 'sui', 'hedera',
  'polkadot'
];

export interface ChainInfo {
  name: string;
  symbol: string;
  decimals: number;
}

export const CHAIN_INFO: Record<ExternalChain, ChainInfo> = {
  bitcoin: { name: 'Bitcoin', symbol: 'BTC', decimals: 8 },
  litecoin: { name: 'Litecoin', symbol: 'LTC', decimals: 8 },
  dogecoin: { name: 'Dogecoin', symbol: 'DOGE', decimals: 8 },
  ethereum: { name: 'Ethereum', symbol: 'ETH', decimals: 18 },
  bsc: { name: 'BNB Chain', symbol: 'BNB', decimals: 18 },
  polygon: { name: 'Polygon', symbol: 'POL', decimals: 18 },
  arbitrum: { name: 'Arbitrum One', symbol: 'ETH', decimals: 18 },
  base: { name: 'Base', symbol: 'ETH', decimals: 18 },
  avalanche: { name: 'Avalanche C-Chain', symbol: 'AVAX', decimals: 18 },
  solana: { name: 'Solana', symbol: 'SOL', decimals: 9 },
  cosmos: { name: 'Cosmos Hub', symbol: 'ATOM', decimals: 6 },
  tron: { name: 'Tron', symbol: 'TRX', decimals: 6 },
  ton: { name: 'TON', symbol: 'TON', decimals: 9 },
  near: { name: 'NEAR', symbol: 'NEAR', decimals: 24 },
  aptos: { name: 'Aptos', symbol: 'APT', decimals: 8 },
  sui: { name: 'Sui', symbol: 'SUI', decimals: 9 },
  hedera: { name: 'Hedera', symbol: 'HBAR', decimals: 8 },
  polkadot: { name: 'Polkadot', symbol: 'DOT', decimals: 10 }
};

/** Another address the same phrase gives in other popular wallets («also check»). */
export interface AlternateAddress {
  label: string;
  path: string;
  address: string;
}

export interface ChainAddress {
  chain: ExternalChain;
  /** The string to show and to pass to getNativeBalance. Hedera: the hex ed25519 public key (the account ID is looked up). */
  address: string;
  /** BIP-32/SLIP-0010 path, or `sr25519 (no path)` for Polkadot. */
  path: string;
  curve: 'secp256k1' | 'ed25519' | 'sr25519';
  alternates?: AlternateAddress[];
  /** Other forms of the same address (TON raw `0:…`, Hedera DER alias). */
  forms?: Record<string, string>;
}

export type MultichainAddresses =
  | { supported: true; accountId: string; derivationVersion: number; addresses: ChainAddress[] }
  | { supported: false; accountId: string; reason: 'notSeedAccount' | 'unsupportedSeed' };

export interface NativeBalance {
  chain: ExternalChain;
  address: string;
  /** Exact integer in base units (satoshi, wei, lamports …) as a decimal string. */
  amount: string;
  /** UTXO chains: unconfirmed change in base units, may be negative. */
  pending?: string;
  decimals: number;
  symbol: string;
  /** Origin of the endpoint that answered. */
  source: string;
  fetchedAt: number;
  /** Hedera: the account IDs found for the key (empty: no account yet). */
  accountIds?: string[];
  /** Integer base-unit details that are not part of `amount` (Polkadot reserved/frozen, NEAR locked). */
  details?: Record<string, string>;
}

export interface MultichainSettings {
  /** The user allowed the wallet to ask third-party endpoints about these addresses. */
  balancesOptIn: boolean;
  /** Ask one network at a time, only for the network the user opened (default on). */
  oneAtATime: boolean;
  /** The privacy question was answered once (Show balances or Not now). */
  prompted: boolean;
}

export type MultichainRequest =
  | { type: 'multichain.settings' }
  | { type: 'multichain.setBalancesOptIn'; request: { enabled: boolean; oneAtATime?: boolean } }
  | { type: 'multichain.addresses'; request: { id: string; password?: string } }
  | { type: 'multichain.balance'; request: { chain: ExternalChain; address: string } };

export type MultichainResponse<T> = { ok: true; data: T } | { ok: false; error: string };
