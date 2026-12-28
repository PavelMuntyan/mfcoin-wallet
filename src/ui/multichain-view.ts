/**
 * UI logic of the multi-chain view (phase 1, view only). Pure functions, so the rules the owner set are
 * tested without a browser: the switcher only for seed accounts, no balance request before the opt-in,
 * one network at a time by default, and an error never shows an old number.
 */
import type { PublicAccount } from '../shared/accounts';
import type { ChainAddress, ExternalChain, MultichainSettings, NativeBalance } from '../shared/multichain';
import { CHAIN_INFO, EXTERNAL_CHAINS } from '../shared/multichain';

/** What the network bar has selected: this build's MFC network, the overview, or one other chain. */
export type NetworkView = 'mfc' | 'all' | ExternalChain;

export type ChainGroup = 'BITCOIN FAMILY' | 'EVM' | 'OTHER L1S' | 'POLKADOT';
export type IconShape = 'circle' | 'square' | 'hex' | 'diamond';

export interface ChainMeta {
  group: ChainGroup;
  shape: IconShape;
  /** Text inside the placeholder icon (the native ticker, or the chain where the ticker is ETH). */
  mono: string;
  explorerName: string;
  explorerUrl(address: string): string;
  /** The wallets this address matches, shown next to the path under Advanced. */
  compat: string;
}

const enc = encodeURIComponent;

export const CHAIN_META: Record<ExternalChain, ChainMeta> = {
  bitcoin: { group: 'BITCOIN FAMILY', shape: 'circle', mono: 'BTC', explorerName: 'mempool.space', explorerUrl: (a) => `https://mempool.space/address/${enc(a)}`, compat: 'Native SegWit · same as Trust Wallet, Ledger Live, Electrum' },
  litecoin: { group: 'BITCOIN FAMILY', shape: 'circle', mono: 'LTC', explorerName: 'litecoinspace.org', explorerUrl: (a) => `https://litecoinspace.org/address/${enc(a)}`, compat: 'Native SegWit · same as Trust Wallet, Ledger Live' },
  dogecoin: { group: 'BITCOIN FAMILY', shape: 'circle', mono: 'DOGE', explorerName: 'blockchair.com', explorerUrl: (a) => `https://blockchair.com/dogecoin/address/${enc(a)}`, compat: 'same as Trust Wallet, Ledger Live, Dogecoin Core' },
  ethereum: { group: 'EVM', shape: 'square', mono: 'ETH', explorerName: 'etherscan.io', explorerUrl: (a) => `https://etherscan.io/address/${enc(a)}`, compat: 'same as MetaMask, Trust Wallet, Rabby' },
  bsc: { group: 'EVM', shape: 'square', mono: 'BNB', explorerName: 'bscscan.com', explorerUrl: (a) => `https://bscscan.com/address/${enc(a)}`, compat: 'same as MetaMask, Trust Wallet, Rabby' },
  polygon: { group: 'EVM', shape: 'square', mono: 'POL', explorerName: 'polygonscan.com', explorerUrl: (a) => `https://polygonscan.com/address/${enc(a)}`, compat: 'same as MetaMask, Trust Wallet, Rabby' },
  arbitrum: { group: 'EVM', shape: 'square', mono: 'ARB', explorerName: 'arbiscan.io', explorerUrl: (a) => `https://arbiscan.io/address/${enc(a)}`, compat: 'same as MetaMask, Trust Wallet, Rabby' },
  base: { group: 'EVM', shape: 'square', mono: 'BASE', explorerName: 'basescan.org', explorerUrl: (a) => `https://basescan.org/address/${enc(a)}`, compat: 'same as MetaMask, Trust Wallet, Rabby' },
  avalanche: { group: 'EVM', shape: 'square', mono: 'AVAX', explorerName: 'snowtrace.io', explorerUrl: (a) => `https://snowtrace.io/address/${enc(a)}`, compat: 'same as MetaMask, Trust Wallet, Rabby' },
  solana: { group: 'OTHER L1S', shape: 'hex', mono: 'SOL', explorerName: 'solscan.io', explorerUrl: (a) => `https://solscan.io/account/${enc(a)}`, compat: 'same as Phantom, Solflare, Backpack' },
  cosmos: { group: 'OTHER L1S', shape: 'hex', mono: 'ATOM', explorerName: 'mintscan.io', explorerUrl: (a) => `https://www.mintscan.io/cosmos/address/${enc(a)}`, compat: 'same as Keplr, Leap, Trust Wallet' },
  tron: { group: 'OTHER L1S', shape: 'hex', mono: 'TRX', explorerName: 'tronscan.org', explorerUrl: (a) => `https://tronscan.org/#/address/${enc(a)}`, compat: 'same as TronLink, Trust Wallet' },
  ton: { group: 'OTHER L1S', shape: 'hex', mono: 'TON', explorerName: 'tonviewer.com', explorerUrl: (a) => `https://tonviewer.com/${enc(a)}`, compat: 'same as Trust Wallet, Ledger' },
  near: { group: 'OTHER L1S', shape: 'hex', mono: 'NEAR', explorerName: 'nearblocks.io', explorerUrl: (a) => `https://nearblocks.io/address/${enc(a)}`, compat: 'implicit account · same as NEAR wallets, Trust Wallet' },
  aptos: { group: 'OTHER L1S', shape: 'hex', mono: 'APT', explorerName: 'explorer.aptoslabs.com', explorerUrl: (a) => `https://explorer.aptoslabs.com/account/${enc(a)}?network=mainnet`, compat: 'same as Petra, Trust Wallet' },
  sui: { group: 'OTHER L1S', shape: 'hex', mono: 'SUI', explorerName: 'suiscan.xyz', explorerUrl: (a) => `https://suiscan.xyz/mainnet/account/${enc(a)}`, compat: 'same as Slush, Suiet, Trust Wallet' },
  hedera: { group: 'OTHER L1S', shape: 'hex', mono: 'HBAR', explorerName: 'hashscan.io', explorerUrl: (id) => `https://hashscan.io/mainnet/account/${enc(id)}`, compat: 'Ed25519 · same as HashPack, Hedera SDK' },
  polkadot: { group: 'POLKADOT', shape: 'diamond', mono: 'DOT', explorerName: 'assethub-polkadot.subscan.io', explorerUrl: (a) => `https://assethub-polkadot.subscan.io/account/${enc(a)}`, compat: 'same as Polkadot.js, Talisman, SubWallet, Nova' }
};

export const CHAIN_GROUPS: readonly ChainGroup[] = ['BITCOIN FAMILY', 'EVM', 'OTHER L1S', 'POLKADOT'];
export const GROUP_NOTE: Record<ChainGroup, string> = {
  'BITCOIN FAMILY': 'view only',
  EVM: 'one address · view only',
  'OTHER L1S': 'view only',
  POLKADOT: 'view only'
};

/**
 * Owner rule: addresses on other networks come only from the phrase of an MFC seed account. Private-key,
 * watch-only and any future hardware account get no network switcher at all.
 */
export function showsNetworkSwitcher(account?: Pick<PublicAccount, 'kind'>): boolean {
  return account?.kind === 'seed';
}

/** The view to show for this account: anything but MFC falls back to MFC when the switcher is hidden. */
export function effectiveView(account: Pick<PublicAccount, 'kind'> | undefined, view: NetworkView): NetworkView {
  return showsNetworkSwitcher(account) ? view : 'mfc';
}

/** Search by chain name or ticker, as in the preview; MFC matches «mfc» and «mfcoin». */
export function matchesSearch(chain: ExternalChain | 'mfc', query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  if (chain === 'mfc') return 'mfcoin mfc'.includes(q) || 'mfcoin 2.0'.includes(q);
  const info = CHAIN_INFO[chain];
  return info.name.toLowerCase().includes(q) || info.symbol.toLowerCase().includes(q) || chain.includes(q);
}

/**
 * Which balances may be requested now. Nothing before the opt-in. With «one network at a time» (the
 * default) only the network the user opened; otherwise the opened list or overview asks for all. A
 * click on «Check all» in the overview is an explicit request and asks for all.
 */
export function balancesToFetch(
  settings: MultichainSettings | undefined,
  view: NetworkView,
  context: { menuOpen?: boolean; checkAll?: boolean } = {}
): ExternalChain[] {
  if (!settings?.balancesOptIn) return [];
  if (view !== 'mfc' && view !== 'all') return [view];
  if (context.checkAll && view === 'all') return [...EXTERNAL_CHAINS];
  if (settings.oneAtATime) return [];
  if (view === 'all' || context.menuOpen) return [...EXTERNAL_CHAINS];
  return [];
}

/** The privacy question opens before the first balance request on another network, once. */
export function needsPrivacyPrompt(settings: MultichainSettings | undefined, view: NetworkView): boolean {
  return Boolean(settings && !settings.prompted && !settings.balancesOptIn && view !== 'mfc');
}

export type BalanceState =
  | { status: 'off' }
  | { status: 'loading' }
  | { status: 'ok'; balance: NativeBalance }
  | { status: 'error'; error: string };

/** How long a balance read in this session may still be listed next to a network in the switcher. */
export const LIST_FRESH_MS = 60_000;

/** A balance is shown only when the last request for it succeeded; loading or failing never shows the old one. */
export function shownBalance(state: BalanceState | undefined, now = Date.now(), maxAgeMs?: number): NativeBalance | undefined {
  if (state?.status !== 'ok') return undefined;
  if (maxAgeMs !== undefined && now - state.balance.fetchedAt > maxAgeMs) return undefined;
  return state.balance;
}

/** The text of the honest error state: which network failed, and that no number is shown. */
export function balanceErrorText(chain: ExternalChain, error: string): string {
  const name = CHAIN_INFO[chain].name;
  if (/turned off/i.test(error)) return 'Balances on other networks are off. Turn them on in Settings → Networks.';
  if (/locked/i.test(error)) return 'The wallet is locked. Unlock it to check the balance.';
  return `${name}: no public service answered. The balance is not shown, so an old number is never taken for the current one.`;
}

function trimZeros(value: string): string {
  return value.replace(/0+$/, '');
}

/** Exact integer base units → decimal string with BigInt only (never floats). `maxFraction` truncates. */
export function formatUnits(amount: string, decimals: number, maxFraction?: number): { whole: string; fraction: string; truncated: boolean } {
  if (!/^-?\d+$/.test(amount) || !Number.isInteger(decimals) || decimals < 0) throw new Error('Bad amount');
  const negative = amount.startsWith('-');
  const digits = (negative ? amount.slice(1) : amount).replace(/^0+(?=\d)/, '');
  const padded = digits.padStart(decimals + 1, '0');
  const wholeRaw = padded.slice(0, padded.length - decimals) || '0';
  let fraction = trimZeros(padded.slice(padded.length - decimals));
  let truncated = false;
  if (maxFraction !== undefined && fraction.length > maxFraction) {
    fraction = trimZeros(fraction.slice(0, maxFraction));
    truncated = true;
  }
  const whole = BigInt(wholeRaw).toLocaleString('en-US');
  return { whole: negative ? `-${whole}` : whole, fraction, truncated };
}

export function formatAmount(amount: string, decimals: number, symbol: string, maxFraction?: number): string {
  const { whole, fraction, truncated } = formatUnits(amount, decimals, maxFraction);
  return `${truncated ? '≈' : ''}${whole}${fraction ? `.${fraction}` : ''} ${symbol}`;
}

export function isZero(amount: string): boolean {
  return /^-?0+$/.test(amount);
}

/**
 * The address to receive on, always derived on this device. Hedera has none: its account ID is only what a public
 * service says and cannot be checked here, so it is shown as information, without Copy, QR or explorer link.
 */
export function receiveAddress(entry: ChainAddress): string | undefined {
  return entry.chain === 'hedera' ? undefined : entry.address;
}

export function shortChainAddress(address: string, head = 8, tail = 6): string {
  return address.length > head + tail + 1 ? `${address.slice(0, head)}…${address.slice(-tail)}` : address;
}

/** Errors from `multichain.addresses` that mean «confirm with the password first». */
export function needsPasswordToDerive(error: string): boolean {
  return /Confirm with your password|Incorrect password|Too many incorrect attempts/i.test(error);
}
