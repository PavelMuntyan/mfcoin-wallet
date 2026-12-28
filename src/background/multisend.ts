import { assertDecimalsShown } from './asset-confirmation';
import Keyring from '@polkadot/keyring';
import type { ApiPromise } from '@polkadot/api';
import type { AccountInfo, RuntimeDispatchInfo } from '@polkadot/types/interfaces';
import { u8aToHex } from '@polkadot/util';
import { waitReady } from '@polkadot/wasm-crypto';
import type { HistoryEntry, MultisendPreview, MultisendPreviewRow, MultisendRequestInput, MultisendResult, MultisendRowStatus, TransferStatus } from '../shared/chain';
import { assertMultisendFee, buildMultisendCall, formatUnits, markNewAccounts, MFC_DECIMALS, MULTISEND_MAX_RECIPIENTS, validateMultisendRows } from '../shared/multisend';
import { assertWalletNetwork, WALLET_NETWORK } from '../shared/network';
import { getAccountById } from './accounts';
import { getApi, openFreshApi, signingOptions, spendableBalance, upsertHistory } from './chain';
import { assertNoAlarm } from './proven';
import { readSecret } from './vault';
import { acquireAccountLock, hasPendingTransaction } from './transaction-lock';
import { submissionFailure } from './submission';
import { readFinalBlock, submissionOutcome, type EventsApi, type FinalOutcome } from './settlement';

const FINALITY_TIMEOUT_MS = Number(process.env.MFCOIN_FINALITY_TIMEOUT_MS || 90_000);
const MORTALITY_BLOCKS = 64;

function parseBatchAssetId(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1 || value > 4_294_967_295) throw new Error('Asset ID is outside the supported range');
  return value;
}

interface BatchPlan {
  preview: MultisendPreview;
  transfers: Array<{ accountId: string; amount: bigint }>;
}

async function tokenInfo(api: ApiPromise, assetId: number) {
  const assets = api.query.assets as any;
  if (!assets?.asset || !(api.tx.assets as any)?.transfer) throw new Error('Community assets are not supported by this runtime yet');
  const [details, metadata] = await Promise.all([assets.asset(assetId), assets.metadata(assetId)]);
  if (details.isNone) throw new Error('Token does not exist');
  const asset = details.unwrap();
  return {
    symbol: metadata.symbol.toUtf8() || `#${assetId}`,
    decimals: metadata.decimals.toNumber() as number,
    status: asset.status.toString() as string,
    isSufficient: asset.isSufficient.isTrue as boolean,
    minBalance: BigInt(asset.minBalance.toString())
  };
}

async function planBatch(api: ApiPromise, sender: string, input: MultisendRequestInput): Promise<BatchPlan> {
  const assetId = parseBatchAssetId(input.assetId);
  if (!Array.isArray(input.rows)) throw new Error('Recipient list is missing');
  if (input.rows.length > MULTISEND_MAX_RECIPIENTS) throw new Error(`At most ${MULTISEND_MAX_RECIPIENTS} recipients per batch`);
  if (!(api.tx.utility as any)?.batchAll) throw new Error('This runtime does not support batch transactions');
  const token = assetId === null ? null : await tokenInfo(api, assetId);
  if (token?.status === 'Frozen') throw new Error('This token is frozen: transfers are disabled');
  if (token && token.status !== 'Live') throw new Error('This token is not live: transfers are disabled');
  if (token) assertDecimalsShown(token.decimals);
  const decimals = token ? token.decimals : MFC_DECIMALS;
  const checked = validateMultisendRows(input.rows.map((row) => ({ address: String(row.address ?? ''), amount: String(row.amount ?? ''), asset: row.asset === undefined ? undefined : String(row.asset), line: typeof row.line === 'number' ? row.line : undefined })), {
    network: WALLET_NETWORK, sender, assetId, decimals
  });
  if (!checked.valid) throw new Error(checked.errors.slice(0, 3).join('; ') + (checked.errors.length > 3 ? ` (+${checked.errors.length - 3} more)` : ''));

  const transfers = checked.rows.map((row) => ({ accountId: row.accountId!, amount: BigInt(row.amount!) }));
  const total = BigInt(checked.total);
  const accountIds = transfers.map((row) => row.accountId);
  const extrinsic = buildMultisendCall(api.tx as any, assetId, transfers);
  const [senderAccount, recipientAccounts, info] = await Promise.all([
    api.query.system!.account!(sender) as Promise<AccountInfo>,
    (api.query.system!.account as any).multi(accountIds) as Promise<AccountInfo[]>,
    extrinsic.paymentInfo(sender) as Promise<RuntimeDispatchInfo>
  ]);
  const fee = BigInt(info.partialFee.toString());
  const existentialDeposit = BigInt(api.consts.balances!.existentialDeposit!.toString());
  const free = spendableBalance(senderAccount);
  const rowErrors: string[] = [];
  const label = (index: number) => input.rows[index]?.line ? `Line ${input.rows[index]!.line}` : `Row ${index + 1}`;
  // MFC: no MFC balance yet, so the first payment must reach the existential deposit.
  // Tokens: no provider reference (same rule as the single token send).
  // A repeated address is new only for its first row: the earlier payment has landed by then.
  const emptyBefore = checked.rows.map((_row, index) => {
    const account = recipientAccounts[index]!;
    return assetId === null
      ? BigInt(account.data.free.toString()) + BigInt(account.data.reserved.toString()) === 0n
      : Number(account.providers.toString()) === 0;
  });
  const isNew = markNewAccounts(accountIds, emptyBefore);
  const rows: MultisendPreviewRow[] = checked.rows.map((row, index) => (
    { address: row.address, accountId: row.accountId!, amount: row.amount!, ...(isNew[index] ? { newAccount: true } : {}) }
  ));

  let tokenBalance: bigint | undefined;
  if (assetId === null) {
    // batchAll is all-or-nothing: one payment below the existential deposit to an empty account fails the whole batch.
    rows.forEach((row, index) => {
      if (row.newAccount && BigInt(row.amount) < existentialDeposit) rowErrors.push(`${label(index)}: a new account needs at least ${formatUnits(existentialDeposit, MFC_DECIMALS)} MFC`);
    });
  } else {
    const assets = api.query.assets as any;
    const [senderAsset, recipientAssets] = await Promise.all([
      assets.account(assetId, sender),
      assets.account.multi(accountIds.map((accountId) => [assetId, accountId]))
    ]);
    if (senderAsset.isNone) throw new Error('You hold none of this token');
    const own = senderAsset.unwrap();
    if (own.status && own.status.toString() !== 'Liquid') throw new Error('Your balance of this token is frozen');
    tokenBalance = BigInt(own.balance.toString());
    const firstRow = new Map<string, number>();
    rows.forEach((row, index) => { if (!firstRow.has(row.accountId)) firstRow.set(row.accountId, index); });
    rows.forEach((row, index) => {
      const holding = recipientAssets[index];
      // A repeated address is checked once, on its first row; later rows add to that holding.
      if (firstRow.get(row.accountId) !== index) return;
      if (holding.isSome) {
        if (holding.unwrap().status?.toString() === 'Blocked') rowErrors.push(`${label(index)}: this recipient is blocked for the token`);
        return;
      }
      if (BigInt(row.amount) < token!.minBalance) rowErrors.push(`${label(index)}: below the token minimum balance ${formatUnits(token!.minBalance, decimals)} for a new holder`);
      if (!token!.isSufficient && row.newAccount) rowErrors.push(`${label(index)}: the recipient has no MFC yet, so it cannot hold this token; send them a little MFC first`);
    });
  }
  if (rowErrors.length) throw new Error(rowErrors.slice(0, 3).join('; ') + (rowErrors.length > 3 ? ` (+${rowErrors.length - 3} more)` : ''));

  const nativeTotal = assetId === null ? total + fee : fee;
  const remaining = free - nativeTotal;
  if (remaining < existentialDeposit) {
    throw new Error(assetId === null
      ? `Insufficient balance for the total, the fee and the ${formatUnits(existentialDeposit, MFC_DECIMALS)} MFC existential deposit`
      : 'Insufficient MFC for the fee and the existential deposit');
  }
  if (tokenBalance !== undefined && tokenBalance < total) throw new Error('Insufficient token balance for the total');

  return {
    transfers,
    preview: {
      assetId,
      symbol: token ? token.symbol : 'MFC',
      decimals,
      count: rows.length,
      total: total.toString(),
      fee: fee.toString(),
      nativeTotal: nativeTotal.toString(),
      free: free.toString(),
      remaining: remaining.toString(),
      ...(tokenBalance !== undefined ? { tokenBalance: tokenBalance.toString(), tokenRemaining: (tokenBalance - total).toString() } : {}),
      encodedLength: extrinsic.encodedLength,
      weight: info.weight.refTime ? info.weight.refTime.toString() : String(info.weight),
      rows,
      warnings: checked.warnings
    }
  };
}

export async function previewMultisend(sender: string, input: MultisendRequestInput): Promise<MultisendPreview> {
  const api = await getApi();
  return (await planBatch(api, sender, input)).preview;
}

/** The signed batch must be exactly what was reviewed: same asset, recipients and amounts. */
export function assertMultisendMatches(confirmed: MultisendPreview | undefined, current: MultisendPreview): void {
  if (!confirmed) throw new Error('Review the batch before signing');
  const key = (preview: MultisendPreview) => JSON.stringify([preview.assetId, preview.decimals, preview.total, preview.rows.map((row) => [row.accountId, row.amount])]);
  if (key(confirmed) !== key(current)) throw new Error('The batch changed after review; review it again before signing');
}

interface Outcome {
  status: TransferStatus;
  blockHash: string | null;
  fee: string;
  error?: string;
  itemsCompleted: number;
  rowStatus: MultisendRowStatus[];
}

async function multisendUnlocked(accountId: string, input: MultisendRequestInput, maxFee: string, confirmedPreview?: MultisendPreview): Promise<MultisendResult> {
  const account = await getAccountById(accountId);
  if (!account) throw new Error('Account not found');
  if (account.kind === 'watchOnly') throw new Error('Watch-only accounts cannot sign');
  assertWalletNetwork(account.network);

  const api = await getApi();
  const { preview, transfers } = await planBatch(api, account.accountId, input);
  assertMultisendMatches(confirmedPreview, preview);
  assertMultisendFee(BigInt(preview.fee), maxFee);

  await assertNoAlarm();
  const secret = await readSecret(account.id, account.accountId);
  await waitReady();
  const pair = new Keyring({ ss58Format: 42, type: 'sr25519' }).addFromUri(secret);
  if (u8aToHex(pair.publicKey) !== account.accountId) throw new Error('Decrypted key does not match the selected account');

  const signingHash = await api.rpc.chain.getBlockHash();
  const signingHeader = await api.rpc.chain.getHeader(signingHash);
  const signingNumber = signingHeader.number.toNumber();
  const extrinsic = await buildMultisendCall(api.tx as any, preview.assetId, transfers).signAsync(pair, signingOptions(api, signingHash));
  const entry: HistoryEntry = {
    sender: account.accountId,
    recipient: null,
    amount: preview.assetId === null ? preview.total : '0',
    fee: preview.fee,
    hash: extrinsic.hash.toHex(),
    blockHash: null,
    kind: 'multisend',
    status: 'pending',
    timestamp: Date.now(),
    expiresAfter: signingNumber + MORTALITY_BLOCKS,
    lastCheckedNumber: signingNumber - 1,
    recipients: preview.count,
    ...(preview.assetId !== null ? { assetId: preview.assetId, assetAmount: preview.total, assetSymbol: preview.symbol, assetDecimals: preview.decimals } : {})
  };
  await upsertHistory(entry);

  const unknown = (): MultisendRowStatus[] => transfers.map(() => 'unknown');
  // batchAll is atomic: when any payment fails the whole batch is reverted, nobody is paid
  // and only the fee is charged. The error is the one of the failing payment.
  const outcomeFrom = (at: EventsApi, { status, fee, error }: FinalOutcome, blockHash: string, events: Array<{ event: any }>): Outcome => ({
    status, blockHash, fee: fee || preview.fee, error,
    ...(status === 'failed' ? { itemsCompleted: 0, rowStatus: transfers.map((): MultisendRowStatus => 'notPaid') } : rowStatusFromEvents(at, events, account.accountId, preview.assetId, transfers))
  });
  let unreadBlock: string | undefined;
  let outcome = await new Promise<Outcome>((resolve) => {
    let unsubscribe: (() => void) | undefined;
    let settled = false;
    const finish = (value: Outcome) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      unsubscribe?.();
      resolve(value);
    };
    const timeout = setTimeout(() => finish({ status: 'pending', blockHash: null, fee: preview.fee, itemsCompleted: 0, rowStatus: unknown() }), FINALITY_TIMEOUT_MS);

    void extrinsic.send((submission: any) => {
      if (submission.isError) {
        finish({ status: 'dropped', blockHash: null, fee: preview.fee, error: `Transaction submission failed: ${submission.status.type}`, itemsCompleted: 0, rowStatus: transfers.map(() => 'notPaid') });
        return;
      }
      if (!submission.isFinalized) return;
      const blockHash = submission.status.asFinalized.toHex();
      const result = submissionOutcome(api, submission);
      if (!result) {
        unreadBlock = blockHash;
        finish({ status: 'pending', blockHash: null, fee: preview.fee, itemsCompleted: 0, rowStatus: unknown() });
        return;
      }
      finish(outcomeFrom(api, result, blockHash, submission.events));
    }).then((stop: () => void) => {
      unsubscribe = stop;
      if (settled) stop();
    }).catch((error: unknown) => {
      const failure = submissionFailure(error);
      finish({ ...failure, blockHash: null, fee: preview.fee, itemsCompleted: 0, rowStatus: failure.status === 'dropped' ? transfers.map((): MultisendRowStatus => 'notPaid') : unknown() });
    });
  });

  if (unreadBlock) {
    const read = await readFinalBlock(openFreshApi, unreadBlock, entry.hash).catch(() => undefined);
    if (read) outcome = outcomeFrom(read.at, read, read.blockHash, read.events);
  }
  // Still unread: the entry keeps the block, stays pending and is read again by reconcilePending.
  await upsertHistory({ ...entry, status: outcome.status, blockHash: outcome.blockHash ?? unreadBlock ?? null, fee: outcome.fee, error: outcome.error });
  return { ...preview, hash: entry.hash, ...outcome };
}

/** Each row is marked paid only when its own Transfer event (same sender, recipient and amount) is in the block. */
export function rowStatusFromEvents(api: Pick<ApiPromise, 'events'>, events: Array<{ event: any }>, sender: string, assetId: number | null, transfers: Array<{ accountId: string; amount: bigint }>): { itemsCompleted: number; rowStatus: MultisendRowStatus[] } {
  const itemsCompleted = events.filter(({ event }) => (api.events as any).utility?.ItemCompleted?.is(event)).length;
  const paid: string[] = [];
  for (const { event } of events) {
    if (assetId === null && (api.events as any).balances?.Transfer?.is(event)) {
      const [from, to, amount] = event.data;
      if (from.toHex() === sender) paid.push(`${to.toHex()}:${amount.toString()}`);
    } else if (assetId !== null && (api.events as any).assets?.Transferred?.is(event)) {
      const [id, from, to, amount] = event.data;
      if (Number(id.toString()) === assetId && from.toHex() === sender) paid.push(`${to.toHex()}:${amount.toString()}`);
    }
  }
  const rowStatus = transfers.map(({ accountId, amount }): MultisendRowStatus => {
    const index = paid.indexOf(`${accountId}:${amount.toString()}`);
    if (index < 0) return 'unknown';
    paid.splice(index, 1);
    return 'paid';
  });
  return { itemsCompleted, rowStatus };
}

export async function multisend(accountId: string, input: MultisendRequestInput, maxFee: string, confirmedPreview?: MultisendPreview): Promise<MultisendResult> {
  const release = acquireAccountLock(accountId);
  try {
    const account = await getAccountById(accountId);
    if (!account) throw new Error('Account not found');
    if (await hasPendingTransaction(accountId, account.accountId)) throw new Error('A transaction is already pending for this account');
    return await multisendUnlocked(accountId, input, maxFee, confirmedPreview);
  } finally {
    release();
  }
}
