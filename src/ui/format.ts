import { encodeAddress } from '../lib/mfc-address';
import { isBurn, type HistoryEntry, type ProvenAssetView } from '../shared/chain';
import { ADDRESS_HRP } from '../shared/network';
import { cleanText } from '../shared/text';

const UNIT = 1_000_000_000_000n;

export function formatMfc(value: string): string {
  if (!/^\d+$/.test(value)) return 'Invalid amount';
  const units = BigInt(value);
  const whole = (units / UNIT).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const fraction = (units % UNIT).toString().padStart(12, '0').replace(/0+$/, '');
  return `${whole.toString()}${fraction ? `.${fraction}` : ''} MFC`;
}

/** 412345 → 412,345 */
export function blockNumber(block: number): string {
  return String(block).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

export function formatMfcExact(value: string): string {
  if (!/^\d+$/.test(value)) return 'Invalid amount';
  const units = BigInt(value);
  const whole = (units / UNIT).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const fraction = (units % UNIT).toString().padStart(12, '0');
  return `${whole}.${fraction} MFC`;
}

export function formatMfcBalance(value: string): { whole: string; fraction: string; exact: string } {
  if (!/^\d+$/.test(value)) return { whole: 'Invalid amount', fraction: '', exact: 'Invalid amount' };
  const units = BigInt(value);
  const whole = (units / UNIT).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const fraction = (units % UNIT).toString().padStart(12, '0').slice(0, 7);
  return { whole, fraction, exact: formatMfc(value) };
}

/** Short balance for lists: thousands separators and exactly three decimals, cut (never rounded up). */
export function formatMfcShort(value: string, symbol = 'MFC'): string {
  if (!/^\d+$/.test(value)) return '—';
  const units = BigInt(value);
  const whole = (units / UNIT).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const fraction = (units % UNIT).toString().padStart(12, '0').slice(0, 3);
  return `${whole}.${fraction} ${symbol}`;
}

/** An asset balance counts as empty when it is missing or zero; an unreadable one stays visible. */
export function isEmptyAssetBalance(value: string | undefined | null): boolean {
  if (!value) return true;
  return /^\d+$/.test(value) && BigInt(value) === 0n;
}

// D-06: token names and symbols are chosen by anyone who creates an asset. Control
// characters, bidirectional overrides and zero-width characters are removed so a name
// cannot reorder or hide text in a confirmation, and runs of spaces are collapsed.
export function tokenText(value: string | undefined): string {
  return cleanText(value);
}

/** Anyone can call a token "MFC": the ID and the word tell it from the native coin. */
export function tokenTabLabel(assetId: number, symbol: string | undefined): string {
  const text = tokenText(symbol);
  return `${text ? `${text} · ` : ''}#${assetId}`;
}

/** What a batch pays with, in the head of its review. */
export function batchAssetTitle(assetId: number | null, symbol: string | undefined): string {
  if (assetId === null) return 'MFC (native coin)';
  const text = tokenText(symbol);
  return `TOKEN #${assetId}${text ? ` · ${text}` : ''} · UNVERIFIED`;
}

export function formatAsset(value: string, decimals: number, symbol: string): string {
  symbol = tokenText(symbol);
  if (!/^\d+$/.test(value) || !Number.isInteger(decimals) || decimals < 0 || decimals > 18) return 'Unsupported asset';
  const units = BigInt(value);
  const base = 10n ** BigInt(decimals);
  const whole = (units / base).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const fraction = decimals ? (units % base).toString().padStart(decimals, '0').replace(/0+$/, '') : '';
  return `${whole.toString()}${fraction ? `.${fraction}` : ''}${symbol ? ` ${symbol}` : ''}`;
}

/** `shown` is the amount beside it, from the Explorer. Decimals and symbol are compared as well. */
export function assetProofText(proof: ProvenAssetView | undefined, shown: string): string {
  if (!proof) return 'Checking the balance…';
  if (proof.status === 'unavailable') return '';
  if (proof.status !== 'proven') return 'Not proven: this is only what the Explorer says';
  const proven = formatAsset(proof.balance, proof.decimals, proof.symbol);
  return `Proven by the validators at block ${blockNumber(proof.block)}${proven === shown ? '' : `: ${proven}`}`;
}

export function shortHash(hash: string): string {
  return `${hash.slice(0, 10)}…${hash.slice(-8)}`;
}

// D-03: recipients are shown as the address users know, never as a raw hex AccountId,
// and a transfer to the all-zero account is shown as an explicit burn.
/** The address itself, also of the zero account: for a field that is read again as an address. */
export const accountAddress = (accountId: string): string => encodeAddress(ADDRESS_HRP, accountId);

export function recipientDisplay(accountId: string): { burn: boolean; label: string; address: string } {
  if (isBurn(accountId)) {
    return { burn: true, label: 'Burn (destroyed for good)', address: 'Unspendable all-zero account — nobody can ever move these units' };
  }
  try {
    return { burn: false, label: 'Recipient', address: encodeAddress(ADDRESS_HRP, accountId) };
  } catch {
    return { burn: false, label: 'Recipient (unreadable)', address: accountId };
  }
}

/** For a place where the full address is not needed to decide anything. */
export const shortAddress = (address: string): string => `${address.slice(0, 10)}…${address.slice(-6)}`;

/** The first word of a line in History. «Burned» only for what is final; until then the status says the rest. */
export function historyTitle(entry: HistoryEntry, accountId: string): string {
  if (entry.kind === 'deposit') return 'Reward';
  if (entry.kind === 'withdraw') return 'Fee / withdrawal';
  if (entry.kind === 'reserved') return 'Reserved';
  if (entry.kind === 'unreserved') return 'Unreserved';
  if (entry.kind === 'dustLost') return 'Dust lost';
  if (entry.kind === 'slashed') return 'Slashed';
  if (entry.kind === 'multisend') return `Batch to ${entry.recipients ?? 'many'}`;
  if (entry.kind && entry.kind !== 'transfer') return `Other: ${cleanText(entry.kind)}`;
  if (entry.sender !== accountId) return entry.recipient === accountId ? 'Received' : 'Transaction';
  if (isBurn(entry.recipient)) return entry.status === 'finalized' ? 'Burned' : 'Burn';
  return 'Sent';
}
