import { decodeAddress, encodeAddress } from '../lib/mfc-address.js';
import type { MfcNetwork } from './accounts';
import { normalizeAmountInput } from './amount';

// Roadmap item 14: one utility.batchAll transaction that pays many recipients.
//
// Cap: measured on Main Net (runtime 125) on 2026-12-25 with real metadata and paymentInfo.
//   100 MFC transfers   = 4,407 bytes,  17.5 G refTime (1.3% of the per-extrinsic limit), fee ≈ 0.045 MFC
//   100 token transfers = 4,807 bytes,  55.8 G refTime (4.3% of the per-extrinsic limit), fee ≈ 0.050 MFC
//   500 token transfers = 24,009 bytes, 277 G refTime (21%), fee ≈ 0.244 MFC
// The chain allows 10,922 calls per batch and 3.9 MB per block, so 100 keeps a wide margin and
// a review screen that a person can still read row by row.
export const MULTISEND_MAX_RECIPIENTS = 100;
// Absolute ceiling for one batch fee, independent of the preview: 100 token transfers cost about
// 0.05 MFC today, so 1 MFC is a 20x margin. Above it the wallet refuses to sign.
export const MULTISEND_MAX_FEE = 1_000_000_000_000n;
export const MFC_DECIMALS = 12;
const MAX_U128 = (1n << 128n) - 1n;
const ZERO_ACCOUNT = `0x${'00'.repeat(32)}`;

export interface MultisendRowInput {
  address: string;
  amount: string;
  /** Optional third CSV column: "MFC" or a token ID. Every row must match the selected asset. */
  asset?: string;
  /** 1-based CSV line, for error messages. */
  line?: number;
}

export interface MultisendRowCheck {
  index: number;
  line?: number;
  address: string;
  accountId?: string;
  amount?: string;
  error?: string;
  warning?: string;
}

export interface MultisendValidation {
  rows: MultisendRowCheck[];
  total: string;
  errors: string[];
  warnings: string[];
  valid: boolean;
}

export interface MultisendValidationOptions {
  network: MfcNetwork;
  /** Sender account ID (0x hex); a batch never pays the sender itself. */
  sender: string;
  /** null = MFC, otherwise the token ID of the whole batch. */
  assetId: number | null;
  decimals: number;
  maxRecipients?: number;
}

export interface CsvParseResult {
  rows: MultisendRowInput[];
  errors: string[];
}

/** Parses "address,amount[,asset]" lines. Accepts comma, semicolon or tab, skips blank lines, # comments and one header line. */
export function parseMultisendCsv(text: string): CsvParseResult {
  const rows: MultisendRowInput[] = [];
  const errors: string[] = [];
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
  lines.forEach((raw, index) => {
    const line = index + 1;
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith('#')) return;
    const cells = trimmed.split(/[,;\t]/).map((cell) => cell.trim().replace(/^"(.*)"$/, '$1').trim());
    if (!rows.length && !errors.length && /^(address|recipient|to)$/i.test(cells[0] || '')) return;
    if (cells.length < 2 || cells.length > 3 || !cells[0] || !cells[1]) {
      errors.push(`Line ${line}: expected address,amount or address,amount,asset`);
      return;
    }
    rows.push({ address: cells[0], amount: cells[1], ...(cells[2] ? { asset: cells[2] } : {}), line });
  });
  return { rows, errors };
}

/** Exact decimal to base units. No exponent notation, no thousands separators, no rounding. */
export function parseUnits(value: string, decimals: number): bigint {
  const normalized = normalizeAmountInput(value);
  const pattern = decimals ? new RegExp(`^\\d+(?:\\.\\d{1,${decimals}})?$`) : /^\d+$/;
  if (!pattern.test(normalized)) {
    throw new Error(decimals ? `Amount must be a positive number with at most ${decimals} decimal places` : 'Amount must be a whole number');
  }
  const [whole = '0', fraction = ''] = normalized.split('.');
  const amount = BigInt(whole) * (10n ** BigInt(decimals)) + BigInt(fraction.padEnd(decimals, '0') || '0');
  if (amount <= 0n) throw new Error('Amount must be greater than zero');
  if (amount > MAX_U128) throw new Error('Amount is too large');
  return amount;
}

export function formatUnits(value: bigint | string, decimals: number): string {
  const amount = BigInt(value);
  if (!decimals) return amount.toString();
  const base = 10n ** BigInt(decimals);
  const fraction = (amount % base).toString().padStart(decimals, '0').replace(/0+$/, '');
  return fraction ? `${amount / base}.${fraction}` : (amount / base).toString();
}

function assetMatches(asset: string | undefined, assetId: number | null): boolean {
  if (asset === undefined || asset === '') return true;
  if (/^mfc$/i.test(asset)) return assetId === null;
  return /^\d{1,10}$/.test(asset) && assetId !== null && Number(asset) === assetId;
}

/**
 * Offline checks for every row. The background repeats them before signing and adds the chain
 * checks (balances, existential deposit, token rules). Errors block signing; warnings are shown.
 */
export function validateMultisendRows(input: MultisendRowInput[], options: MultisendValidationOptions): MultisendValidation {
  const maxRecipients = options.maxRecipients ?? MULTISEND_MAX_RECIPIENTS;
  const hrp = options.network === 'mainnet' ? 'mfcx' : 'tmfcx';
  const errors: string[] = [];
  const warnings: string[] = [];
  const seen = new Map<string, number>();
  let total = 0n;
  const rows = input.map((row, index): MultisendRowCheck => {
    const check: MultisendRowCheck = { index, line: row.line, address: row.address.trim() };
    const label = row.line ? `Line ${row.line}` : `Row ${index + 1}`;
    try {
      const decoded = decodeAddress(check.address);
      if (decoded.network !== options.network) throw new Error(`not a ${options.network === 'mainnet' ? 'Main Net' : 'Testnet'} address (expected ${hrp}…)`);
      const accountId = decoded.accountId.toLowerCase();
      if (accountId === ZERO_ACCOUNT) throw new Error('the zero (burn) address is not allowed here');
      if (accountId === options.sender.toLowerCase()) throw new Error('this is your own address');
      check.accountId = accountId;
      check.address = encodeAddress(hrp, accountId);
    } catch (error) {
      check.error = `${label}: ${error instanceof Error ? error.message.replace(/^[A-Z]/, (c) => c.toLowerCase()) : 'invalid address'}`;
    }
    if (!check.error) {
      if (!assetMatches(row.asset, options.assetId)) {
        check.error = `${label}: asset "${row.asset}" differs from the batch asset ${options.assetId === null ? 'MFC' : `#${options.assetId}`}; one batch carries one asset`;
      } else {
        try {
          const amount = parseUnits(row.amount, options.decimals);
          check.amount = amount.toString();
          total += amount;
        } catch (error) {
          check.error = `${label}: ${error instanceof Error ? error.message.replace(/^[A-Z]/, (c) => c.toLowerCase()) : 'invalid amount'}`;
        }
      }
    }
    if (check.accountId) {
      const first = seen.get(check.accountId);
      if (first !== undefined) check.warning = `${label}: same address as row ${first + 1}; it will be paid twice`;
      else seen.set(check.accountId, index);
    }
    if (check.error) errors.push(check.error);
    if (check.warning) warnings.push(check.warning);
    return check;
  });
  if (!rows.length) errors.unshift('Add at least one recipient');
  if (rows.length > maxRecipients) errors.unshift(`At most ${maxRecipients} recipients per batch (${rows.length} given); split the list`);
  if (total > MAX_U128) errors.unshift('Total amount is too large');
  return { rows, total: total.toString(), errors, warnings, valid: errors.length === 0 };
}

/**
 * A recipient with no balance yet is "new" only for its first payment in the batch: the calls run
 * in order, so a repeated address already holds the first payment when its later rows execute.
 * Only the first payment then has to reach the existential deposit (or the token minimum).
 */
export function markNewAccounts(accountIds: string[], emptyBefore: boolean[]): boolean[] {
  const seen = new Set<string>();
  return accountIds.map((accountId, index) => {
    const first = !seen.has(accountId);
    seen.add(accountId);
    return first && Boolean(emptyBefore[index]);
  });
}

export interface MultisendTransfer {
  accountId: string;
  amount: bigint;
}

type TxFactory = {
  utility: { batchAll(calls: unknown[]): any };
  balances: { transferKeepAlive(dest: string, value: bigint): unknown };
  assets?: { transfer(id: number, target: string, amount: bigint): unknown };
};

/**
 * Builds the batch call. Arguments are 0x account IDs and BigInt amounts: never bare Uint8Arrays,
 * which polkadot.js may read as SCALE-encoded bytes (the 0.7.22 remark bug).
 * MFC uses transferKeepAlive (as the single send does), tokens use assets.transfer (as the token send does).
 */
export function buildMultisendCall(tx: TxFactory, assetId: number | null, transfers: MultisendTransfer[]): any {
  if (!transfers.length) throw new Error('Add at least one recipient');
  if (transfers.length > MULTISEND_MAX_RECIPIENTS) throw new Error(`At most ${MULTISEND_MAX_RECIPIENTS} recipients per batch`);
  if (!tx.utility?.batchAll) throw new Error('This runtime does not support batch transactions');
  const calls = transfers.map(({ accountId, amount }) => {
    if (!/^0x[0-9a-f]{64}$/.test(accountId)) throw new Error('Recipient account ID must be 32-byte hex');
    if (typeof amount !== 'bigint' || amount <= 0n) throw new Error('Amount must be greater than zero');
    if (assetId === null) return tx.balances.transferKeepAlive(accountId, amount);
    if (!tx.assets?.transfer) throw new Error('Community assets are not supported by this runtime yet');
    return tx.assets.transfer(assetId, accountId, amount);
  });
  return tx.utility.batchAll(calls);
}

/** The fee rule: never above the reviewed fee, never above the absolute batch ceiling. */
export function assertMultisendFee(fee: bigint, maxFee: string): void {
  if (!/^\d+$/.test(maxFee)) throw new Error('A valid maximum fee is required');
  if (fee > MULTISEND_MAX_FEE) throw new Error(`Batch fee ${formatUnits(fee, MFC_DECIMALS)} MFC is above the ${formatUnits(MULTISEND_MAX_FEE, MFC_DECIMALS)} MFC limit; send fewer recipients`);
  if (fee > BigInt(maxFee)) throw new Error('Fee increased after preview; review the new fee before signing');
}
