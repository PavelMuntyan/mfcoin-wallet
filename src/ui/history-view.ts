import type { HistoryEntry } from '../shared/chain';
import { historyStatus } from './CheckCard';
import { blockNumber, formatMfc, recipientDisplay, shortAddress } from './format';

const isPayment = (entry: HistoryEntry) => !entry.kind || entry.kind === 'transfer' || entry.kind === 'multisend';
/** Movements that only take from the free balance. A reserve stays with its account, so it has no sign. */
const TAKEN = ['withdraw', 'dustLost', 'slashed'];

/** + or − only when the data says which way the amount went. A failed or dropped payment moved nothing. */
export function historySign(entry: HistoryEntry, accountId: string): '+' | '−' | '' {
  if (entry.status === 'failed' || entry.status === 'dropped') return '';
  const from = entry.sender === accountId;
  const to = entry.recipient === accountId;
  if (from === to) return '';
  if (isPayment(entry)) return from ? '−' : '+';
  if (entry.kind === 'deposit') return to ? '+' : '';
  return from && TAKEN.includes(entry.kind!) ? '−' : '';
}

function party(accountId: string): { shown: string; full: string } | undefined {
  const { burn, label, address } = recipientDisplay(accountId);
  if (burn) return { shown: 'the burn address', full: address };
  return label === 'Recipient' ? { shown: shortAddress(address), full: address } : undefined;
}

/** The line under the title: who, and what it cost this account; otherwise the block. */
export function historyDetail(entry: HistoryEntry, accountId: string): { text: string; address?: string } {
  const parts: string[] = [];
  let address: string | undefined;
  if (isPayment(entry)) {
    const sent = entry.sender === accountId;
    const other = sent ? entry.recipient : entry.recipient === accountId ? entry.sender : null;
    const who = other ? party(other) : undefined;
    if (who) {
      parts.push(`${sent ? 'To' : 'From'} ${who.shown}`);
      address = who.full;
    }
    // While it waits the fee is not known yet; a dropped payment has none.
    if (sent && (entry.status === 'finalized' || entry.status === 'failed') && /^0*[1-9]\d*$/.test(entry.fee)) parts.push(`Fee ${formatMfc(entry.fee)}`);
  }
  if (!parts.length && entry.blockNumber !== undefined) parts.push(`Block ${blockNumber(entry.blockNumber)}`);
  return { text: parts.join(' · '), address };
}

const STATES: Record<string, string> = {
  pending: 'Waiting for the network',
  checking: 'Being checked. Do not send it again yet.',
  failed: 'Failed',
  dropped: 'Expired or dropped',
  'not included': 'Not included in any block'
};

/** Nothing for a final entry; every other status is said, also one this version does not know. */
export function historyState(entry: HistoryEntry): string {
  const status = historyStatus(entry);
  return status === 'finalized' ? '' : STATES[status] || status;
}

/** In the time zone of the device; undefined when the data has no usable time. */
function dateOf(entry: HistoryEntry): Date | undefined {
  const date = typeof entry.timestamp === 'number' && entry.timestamp > 0 ? new Date(entry.timestamp) : undefined;
  return date && !Number.isNaN(date.getTime()) ? date : undefined;
}

export function historyTime(entry: HistoryEntry): string {
  return dateOf(entry)?.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }) || '';
}

/**
 * The Explorer lists the fee of a payment as a movement of its own. One payment says its fee itself, so that row goes.
 * Several payments of one transaction share one fee: there the row stays and the payments do not repeat it.
 */
export function historyRows(entries: HistoryEntry[], accountId: string): HistoryEntry[] {
  const payments = new Map<string, HistoryEntry[]>();
  for (const entry of entries) {
    if (entry.hash && entry.sender === accountId && isPayment(entry)) payments.set(entry.hash, [...(payments.get(entry.hash) || []), entry]);
  }
  const rows: HistoryEntry[] = [];
  for (const entry of entries) {
    const same = payments.get(entry.hash) || [];
    const [only] = same;
    const feeRow = entry.kind === 'withdraw' && entry.sender === accountId && entry.status === 'finalized' && entry.amount === entry.fee;
    if (feeRow && same.length === 1 && only?.status === 'finalized' && only.fee === entry.amount) continue;
    rows.push(same.length > 1 && same.includes(entry) ? { ...entry, fee: '0' } : entry);
  }
  return rows;
}

const startOfDay = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();

/** Newest day first; the order inside a day stays. Entries without a time come last, under their own heading. */
export function historyDays(entries: HistoryEntry[], now: number): { title: string; entries: HistoryEntry[] }[] {
  const days = new Map<number, HistoryEntry[]>();
  for (const entry of entries) {
    const date = dateOf(entry);
    const day = date ? startOfDay(date) : -Infinity;
    days.set(day, [...(days.get(day) || []), entry]);
  }
  const today = startOfDay(new Date(now));
  return [...days].sort(([a], [b]) => (a < b ? 1 : -1)).map(([day, list]) => ({
    title: day === -Infinity ? 'Date unknown' : day === today ? 'Today' : new Date(day).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' }),
    entries: list
  }));
}
