import { ApiPromise, WsProvider } from '@polkadot/api';
import Keyring from '@polkadot/keyring';
import { u8aToHex } from '@polkadot/util';
import type { Vec } from '@polkadot/types-codec';
import type { AccountInfo, EventRecord, RuntimeDispatchInfo } from '@polkadot/types/interfaces';
import { waitReady } from '@polkadot/wasm-crypto';
import { decodeAddress, encodeAddress } from '../lib/mfc-address.js';
import type { BalanceView, HistoryDirection, HistoryEntry, HistoryPage, TransferPreview, TransferResult, TransferStatus } from '../shared/chain';
import { getAccountById } from './accounts';
import { assertNoAlarm } from './proven';
import { readSecret } from './vault';
import { acquireAccountLock, hasPendingTransaction } from './transaction-lock';
import { validateHistoryPage } from './explorer-validation';
import { awaitsReconciliation, reconciliationExpired, reconciliationScanUntil } from './reconcile';
import { ADDRESS_HRP, assertWalletNetwork, GENESIS_HASH, NETWORK_LABEL, networkStorageKey, WALLET_NETWORK } from '../shared/network';
import { submissionFailure } from './submission';
import { normalizeAmountInput } from '../shared/amount';

// Roadmap 27, step 1: a build may list several RPC endpoints (comma-separated). They are tried in
// order, starting from the last one that worked; every endpoint must report the genesis pinned in
// this build, otherwise it is skipped and never used for reading or signing.
export function parseRpcEndpoints(raw: string): string[] {
  const endpoints = [...new Set(raw.split(/[\s,]+/).map((value) => value.trim()).filter(Boolean))];
  if (!endpoints.length) throw new Error('No RPC endpoint configured');
  for (const endpoint of endpoints) {
    if (!/^wss?:\/\/[^\s/]+/.test(endpoint)) throw new Error(`Invalid RPC endpoint: ${endpoint}`);
  }
  return endpoints;
}
const RPC_ENDPOINTS = parseRpcEndpoints(process.env.MFCOIN_RPC_URL || 'wss://mf.life/ws');
let preferredEndpoint = 0;
let activeEndpoint: string | undefined;

/** The endpoint the wallet is connected to now (undefined while disconnected). */
export function currentRpcEndpoint(): string | undefined {
  return activeEndpoint;
}
const EXPLORER_URL = process.env.MFCOIN_EXPLORER_URL || 'https://mf.life/api/explorer';
const FINALITY_TIMEOUT_MS = Number(process.env.MFCOIN_FINALITY_TIMEOUT_MS || 90_000);
const UNIT = 1_000_000_000_000n;
const HISTORY_KEY = networkStorageKey('mfcoin.history.v1');
const MORTALITY_BLOCKS = 64;
let apiPromise: Promise<ApiPromise> | undefined;
let reconciling = false;

async function assertGenesis(api: ApiPromise): Promise<void> {
  assertSigningGenesis(api);
  const genesis = await api.rpc.chain.getBlockHash(0);
  if (genesis.toHex() !== GENESIS_HASH) throw new Error('RPC genesis mismatch');
}

// D-01: the genesis that goes into the signed payload (CheckGenesis) is api.genesisHash, read once when
// the API was created. It must equal the network pinned in this build; a separate getBlockHash(0)
// answer proves nothing about it. Every signature also passes the pinned genesis explicitly.
export function assertSigningGenesis(api: Pick<ApiPromise, 'genesisHash'>): void {
  if (api.genesisHash.toHex() !== GENESIS_HASH) throw new Error('RPC genesis mismatch');
}

export function signingOptions(api: Pick<ApiPromise, 'genesisHash'>, blockHash: { toHex(): string } | string) {
  assertSigningGenesis(api);
  return { blockHash: typeof blockHash === 'string' ? blockHash : blockHash.toHex(), era: MORTALITY_BLOCKS, genesisHash: GENESIS_HASH };
}

// The runtime carries frame_system::AuthorizeCall (empty in the extrinsic and the payload).
// Registering it keeps polkadot.js from warning about an unknown signed extension.
// CheckPqcSignature (hybrid post-quantum accounts, roadmap stage 11) carries Option<PqcSignature> in
// every signed extrinsic once a runtime has it. Without this registration polkadot.js treats it as
// empty and builds transactions that runtime cannot decode. On a runtime without it (Main Net today)
// the entry is unused, so this wallet keeps working before and after such an upgrade. This wallet
// always sends None (one 0x00 byte): it signs only with the classical key.
export const SIGNED_EXTENSIONS = {
  AuthorizeCall: { extrinsic: {}, payload: {} },
  CheckPqcSignature: { extrinsic: { pqcSignature: 'Option<PqcSignatureEnc>' }, payload: {} }
};
/** Mirrors pallet_pqc_keys::PqcSignature: enum { MlDsa65(BoundedVec<u8, 3309>) }. */
export const CHAIN_TYPES = { PqcSignatureEnc: { _enum: { MlDsa65: 'Bytes' } } };
const CONNECT_TIMEOUT_MS = 30_000;
// With several endpoints a dead one must not hold the wallet for the full 30 seconds.
const ENDPOINT_TIMEOUT_MS = RPC_ENDPOINTS.length > 1 ? 10_000 : CONNECT_TIMEOUT_MS;

function withTimeout<T>(promise: Promise<T>, milliseconds: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(message)), milliseconds); })
  ]).finally(() => clearTimeout(timer));
}

async function connectEndpoint(endpoint: string): Promise<ApiPromise> {
  const provider = new WsProvider(endpoint, 2_500, {}, 10_000);
  // Without throwOnConnect, ApiPromise.create stays pending forever when the RPC does not answer
  // during initialization, and every later chain request would wait on that promise.
  const creation = ApiPromise.create({ provider, types: CHAIN_TYPES, signedExtensions: SIGNED_EXTENSIONS, throwOnConnect: true });
  creation.catch(() => undefined); // a late failure after the timeout must not become an unhandled rejection
  try {
    const api = await withTimeout(creation, ENDPOINT_TIMEOUT_MS, `${NETWORK_LABEL} RPC did not respond. Try again in a moment.`);
    // Later RPC failures (for example after a reconnect) are reported here instead of as uncaught errors.
    api.on('error', (error: unknown) => console.warn('MFCoin RPC error', error instanceof Error ? error.message : error));
    await assertGenesis(api);
    return api;
  } catch (error) {
    await provider.disconnect().catch(() => undefined);
    throw error;
  }
}

async function connectApi(): Promise<ApiPromise> {
  let lastError: unknown;
  for (let step = 0; step < RPC_ENDPOINTS.length; step += 1) {
    const index = (preferredEndpoint + step) % RPC_ENDPOINTS.length;
    const endpoint = RPC_ENDPOINTS[index]!;
    try {
      const api = await connectEndpoint(endpoint);
      preferredEndpoint = index;
      activeEndpoint = endpoint;
      return api;
    } catch (error) {
      lastError = error;
      if (RPC_ENDPOINTS.length > 1) console.warn('MFCoin RPC endpoint skipped', endpoint, String((error as { message?: unknown } | undefined)?.message ?? error));
    }
  }
  activeEndpoint = undefined;
  throw lastError instanceof Error ? lastError : new Error(`${NETWORK_LABEL} RPC did not respond. Try again in a moment.`);
}

export async function getApi(retry = true): Promise<ApiPromise> {
  if (!apiPromise) {
    apiPromise = connectApi().catch((error) => {
      apiPromise = undefined;
      throw error;
    });
  }
  const pending = apiPromise;
  const api = await pending;
  try {
    if (!api.isConnected) throw new Error(`${NETWORK_LABEL} RPC connection was lost`);
    await assertGenesis(api);
    return api;
  } catch (error) {
    // A dropped or unresponsive connection: forget it so the next request reconnects.
    if (apiPromise === pending) {
      apiPromise = undefined;
      activeEndpoint = undefined;
      // Start the next attempt from the following endpoint, so a dead one is not retried first.
      if (RPC_ENDPOINTS.length > 1) preferredEndpoint = (preferredEndpoint + 1) % RPC_ENDPOINTS.length;
    }
    await api.disconnect().catch(() => undefined);
    // 2026-12-22: after the Android app sleeps for minutes the old socket is dead and every
    // refresh failed with "WebSocket is not connected". One fresh connection before giving up.
    if (retry) return getApi(false);
    throw error;
  }
}

export function formatMfc(value: bigint): string {
  const whole = value / UNIT;
  const fraction = (value % UNIT).toString().padStart(12, '0').replace(/0+$/, '');
  return fraction ? `${whole}.${fraction}` : whole.toString();
}

export function parseMfcAmount(value: string): bigint {
  const normalized = normalizeAmountInput(value);
  if (!/^\d+(?:\.\d{1,12})?$/.test(normalized)) {
    throw new Error('Amount must be a positive decimal with at most 12 decimal places');
  }
  const [whole = '0', fraction = ''] = normalized.split('.');
  const amount = BigInt(whole) * UNIT + BigInt(fraction.padEnd(12, '0'));
  if (amount <= 0n) throw new Error('Amount must be greater than zero');
  return amount;
}

export function spendableBalance(account: AccountInfo): bigint {
  const data = account.data as AccountInfo['data'] & { frozen?: { toString(): string } };
  const free = BigInt(data.free.toString());
  const frozen = data.frozen
    ? BigInt(data.frozen.toString())
    : [data.miscFrozen, data.feeFrozen]
      .map((value) => BigInt(value.toString()))
      .reduce((maximum, value) => value > maximum ? value : maximum, 0n);
  return free > frozen ? free - frozen : 0n;
}

export async function getBalance(accountId: string): Promise<BalanceView> {
  const api = await getApi();
  const account = await api.query.system!.account!(accountId) as AccountInfo;
  // After the balance, not together with it: the block must not be older than the balance.
  const block = await api.rpc.chain.getHeader().then((header) => header.number.toNumber()).catch(() => undefined);
  return {
    free: spendableBalance(account).toString(),
    existentialDeposit: api.consts.balances!.existentialDeposit!.toString(),
    ...(block === undefined ? {} : { block })
  };
}

/** Spendable balances of the wallet's own accounts, one storage query for all of them. */
export async function getBalances(accountIds: string[]): Promise<Record<string, string>> {
  const ids = [...new Set(accountIds)].slice(0, 100);
  if (!ids.length) return {};
  const api = await getApi();
  const accounts = await api.query.system!.account!.multi!(ids) as unknown as AccountInfo[];
  return Object.fromEntries(ids.map((id, index) => [id, spendableBalance(accounts[index]!).toString()]));
}

async function createPreview(sender: string, recipient: string, amount: string): Promise<TransferPreview> {
  const decodedRecipient = decodeAddress(recipient);
  if (decodedRecipient.network !== WALLET_NETWORK) throw new Error(`Recipient address is not a ${NETWORK_LABEL} address`);
  const amountBase = parseMfcAmount(amount);
  const api = await getApi();
  const [account, extrinsic] = await Promise.all([
    api.query.system!.account!(sender) as Promise<AccountInfo>,
    api.tx.balances!.transferKeepAlive!(decodedRecipient.accountId, amountBase)
  ]);
  const dispatchInfo = await extrinsic.paymentInfo(sender) as RuntimeDispatchInfo;
  const existentialDeposit = BigInt(api.consts.balances!.existentialDeposit!.toString());
  const free = spendableBalance(account);
  const fee = BigInt(dispatchInfo.partialFee.toString());
  const total = amountBase + fee;
  const remaining = free - total;

  if (remaining < existentialDeposit) {
    throw new Error(`Insufficient balance for amount, fee and the ${formatMfc(existentialDeposit)} MFC existential deposit`);
  }

  return {
    recipient: decodedRecipient.accountId,
    amount: amountBase.toString(),
    fee: fee.toString(),
    total: total.toString(),
    free: free.toString(),
    remaining: remaining.toString()
  };
}

export async function previewTransfer(sender: string, recipient: string, amount: string): Promise<TransferPreview> {
  return createPreview(sender, recipient, amount);
}

function storageGet<T>(key: string): Promise<T | undefined> {
  return new Promise((resolve, reject) => {
    chrome.storage.local.get(key, (values: Record<string, unknown>) => {
      const error = chrome.runtime.lastError;
      error ? reject(new Error(error.message)) : resolve(values[key] as T | undefined);
    });
  });
}

function storageSet(values: Record<string, unknown>): Promise<void> {
  return new Promise((resolve, reject) => {
    chrome.storage.local.set(values, () => {
      const error = chrome.runtime.lastError;
      error ? reject(new Error(error.message)) : resolve();
    });
  });
}

async function readHistory(): Promise<HistoryEntry[]> {
  return (await storageGet<HistoryEntry[]>(HISTORY_KEY)) || [];
}

export async function upsertHistory(entry: HistoryEntry): Promise<void> {
  const history = await readHistory();
  const index = history.findIndex((candidate) => candidate.hash === entry.hash);
  if (index >= 0 && history[index]!.status !== 'pending' && entry.status === 'pending') return;
  if (index >= 0) history[index] = entry;
  else history.unshift(entry);
  history.sort((a, b) => b.timestamp - a.timestamp);
  await storageSet({ [HISTORY_KEY]: history.slice(0, 100) });
}

export function dispatchErrorText(api: ApiPromise, error: { isModule: boolean; asModule: unknown; toString(): string }): string {
  if (error.isModule) {
    const meta = api.registry.findMetaError(error.asModule as Parameters<ApiPromise['registry']['findMetaError']>[0]);
    return `${meta.section}.${meta.name}`;
  }
  return error.toString();
}

async function reconcileEntry(api: ApiPromise, entry: HistoryEntry): Promise<void> {
  const finalizedHash = await api.rpc.chain.getFinalizedHead();
  const finalizedHeader = await api.rpc.chain.getHeader(finalizedHash);
  const finalizedNumber = finalizedHeader.number.toNumber();
  let checked = entry.lastCheckedNumber ?? 0;
  const scanUntil = reconciliationScanUntil(finalizedNumber, entry.expiresAfter);
  for (let number = checked + 1; number <= scanUntil; number += 1) {
    const blockHash = await api.rpc.chain.getBlockHash(number);
    const block = await api.rpc.chain.getBlock(blockHash);
    const extrinsicIndex = block.block.extrinsics.findIndex((item) => item.hash.toHex() === entry.hash);
    if (extrinsicIndex >= 0) {
      const at = await api.at(blockHash);
      const records = await at.query.system!.events!() as unknown as Vec<EventRecord>;
      const related = records.filter(({ phase }) => phase.isApplyExtrinsic && Number(phase.asApplyExtrinsic.toString()) === extrinsicIndex);
      const failed = related.find(({ event }) => api.events.system!.ExtrinsicFailed!.is(event));
      const feeEvent = related.find(({ event }) => api.events.transactionPayment!.TransactionFeePaid!.is(event));
      await upsertHistory({
        ...entry,
        blockHash: blockHash.toHex(),
        status: failed ? 'failed' : 'finalized',
        fee: feeEvent?.event.data[1]?.toString() || entry.fee,
        error: failed ? dispatchErrorText(api, failed.event.data[0] as never) : undefined,
        lastCheckedNumber: number
      });
      return;
    }
    checked = number;
    if (checked % 8 === 0) await upsertHistory({ ...entry, lastCheckedNumber: checked });
  }
  const status = reconciliationExpired(finalizedNumber, entry.expiresAfter) ? 'dropped' : entry.status;
  await upsertHistory({ ...entry, status, lastCheckedNumber: checked });
}

export async function reconcilePending(connect: () => Promise<ApiPromise> = getApi): Promise<void> {
  if (reconciling) return;
  const pending = awaitsReconciliation(await readHistory());
  if (!pending.length) return;
  reconciling = true;
  try {
    const api = await connect();
    for (const entry of pending) await reconcileEntry(api, entry);
  } catch {
    return;
  } finally {
    reconciling = false;
  }
}

/** The payment that is signed is the one on the review card: same recipient, same amount in base units. */
function assertTransferReviewed(confirmed: TransferPreview | undefined, recipient: string, amount: string): void {
  if (!confirmed) throw new Error('Review the payment before signing');
  if (confirmed.recipient !== decodeAddress(recipient).accountId || confirmed.amount !== parseMfcAmount(amount).toString()) {
    throw new Error('The recipient or amount changed after review; review the payment again');
  }
}

async function transferUnlocked(accountId: string, recipient: string, amount: string, maxFee: string): Promise<TransferResult> {
  const account = await getAccountById(accountId);
  if (!account) throw new Error('Account not found');
  if (account.kind === 'watchOnly') throw new Error('Watch-only accounts cannot sign');
  assertWalletNetwork(account.network);

  const preview = await createPreview(account.accountId, recipient, amount);
  if (!/^\d+$/.test(maxFee)) throw new Error('A valid maximum fee is required');
  if (BigInt(preview.fee) > BigInt(maxFee)) throw new Error('Fee increased after preview; review the new fee before signing');

  await assertNoAlarm();
  const secret = await readSecret(account.id, account.accountId);
  await waitReady();
  const pair = new Keyring({ ss58Format: 42, type: 'sr25519' }).addFromUri(secret);
  if (u8aToHex(pair.publicKey) !== account.accountId) throw new Error('Decrypted key does not match the selected account');

  const api = await getApi();
  const recipientAccountId = decodeAddress(recipient).accountId;
  const amountBase = BigInt(preview.amount);
  const signingHash = await api.rpc.chain.getBlockHash();
  const signingHeader = await api.rpc.chain.getHeader(signingHash);
  const signingNumber = signingHeader.number.toNumber();
  const extrinsic = await api.tx.balances!.transferKeepAlive!(recipientAccountId, amountBase).signAsync(pair, signingOptions(api, signingHash));
  const entry: HistoryEntry = {
    sender: account.accountId,
    recipient: recipientAccountId,
    amount: preview.amount,
    fee: preview.fee,
    hash: extrinsic.hash.toHex(),
    blockHash: null,
    status: 'pending',
    timestamp: Date.now(),
    expiresAfter: signingNumber + MORTALITY_BLOCKS,
    lastCheckedNumber: signingNumber - 1
  };
  await upsertHistory(entry);

  const outcome = await new Promise<{ status: TransferStatus; blockHash: string | null; fee: string; error?: string }>((resolve) => {
    let unsubscribe: (() => void) | undefined;
    let settled = false;
    const finish = (value: { status: TransferStatus; blockHash: string | null; fee: string; error?: string }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      unsubscribe?.();
      resolve(value);
    };
    const timeout = setTimeout(() => finish({ status: 'pending', blockHash: null, fee: preview.fee }), FINALITY_TIMEOUT_MS);

    void extrinsic.send((submission) => {
      if (submission.isError) {
        finish({ status: 'dropped', blockHash: null, fee: preview.fee, error: `Transaction submission failed: ${submission.status.type}` });
        return;
      }
      if (!submission.isFinalized) return;
      if (submission.dispatchError) {
        finish({
          status: 'failed',
          blockHash: submission.status.asFinalized.toHex(),
          fee: preview.fee,
          error: dispatchErrorText(api, submission.dispatchError)
        });
        return;
      }
      if (!submission.events.some(({ event }) => api.events.system!.ExtrinsicSuccess!.is(event))) {
        finish({ status: 'failed', blockHash: submission.status.asFinalized.toHex(), fee: preview.fee, error: 'Finalized transaction has no success event' });
        return;
      }
      const feeEvent = submission.events.find(({ event }) => api.events.transactionPayment!.TransactionFeePaid!.is(event));
      finish({
        status: 'finalized',
        blockHash: submission.status.asFinalized.toHex(),
        fee: feeEvent?.event.data[1]?.toString() || preview.fee
      });
    }).then((stop) => {
      unsubscribe = stop;
      if (settled) stop();
    }).catch((error: unknown) => finish({ ...submissionFailure(error), blockHash: null, fee: preview.fee }));
  });

  const finalEntry = { ...entry, ...outcome };
  await upsertHistory(finalEntry);
  return {
    ...preview,
    hash: entry.hash,
    blockHash: outcome.blockHash,
    status: outcome.status,
    fee: outcome.fee,
    error: outcome.error
  };
}

export async function transfer(accountId: string, recipient: string, amount: string, maxFee: string, confirmedPreview: TransferPreview): Promise<TransferResult> {
  assertTransferReviewed(confirmedPreview, recipient, amount);
  const release = acquireAccountLock(accountId);
  try {
    const account = await getAccountById(accountId);
    if (!account) throw new Error('Account not found');
    if (await hasPendingTransaction(accountId, account.accountId)) throw new Error('A transaction is already pending for this account');
    return await transferUnlocked(accountId, recipient, amount, maxFee);
  } finally {
    release();
  }
}

interface ExplorerMovement {
  id: string;
  blockNumber: number;
  blockHash: string;
  extrinsicHash: string | null;
  kind: string;
  fromAccount: string | null;
  toAccount: string | null;
  amount: string;
  fee: string | null;
  timestamp: string;
}

interface ExplorerHistoryPage {
  balanceEvents: ExplorerMovement[];
  nextCursor: string | null;
  previousCursor: string | null;
  hasOlder: boolean;
  hasNewer: boolean;
}

function mapExplorerMovement(movement: ExplorerMovement): HistoryEntry {
  return {
    id: movement.id,
    sender: movement.fromAccount,
    recipient: movement.toAccount,
    amount: movement.amount,
    fee: movement.fee || '0',
    hash: movement.extrinsicHash || '',
    blockHash: movement.blockHash,
    blockNumber: movement.blockNumber,
    kind: movement.kind,
    status: 'finalized',
    timestamp: Date.parse(movement.timestamp)
  };
}

export async function getHistory(accountId: string, direction?: HistoryDirection, cursor?: string): Promise<HistoryPage> {
  void reconcilePending();
  const localHistory = (await readHistory()).filter((entry) => entry.sender === accountId || entry.recipient === accountId);
  const params = new URLSearchParams({ limit: '30' });
  if (direction && cursor) params.set(direction, cursor);
  const address = encodeAddress(ADDRESS_HRP, accountId);

  try {
    const response = await fetch(`${EXPLORER_URL}/accounts/${address}/activity?${params}`, {
      headers: { Accept: 'application/json' },
      signal: (AbortSignal as unknown as { timeout(milliseconds: number): AbortSignal }).timeout(10_000)
    });
    if (!response.ok) throw new Error('Explorer history is unavailable');
    const page = validateHistoryPage(await response.json()) as ExplorerHistoryPage;
    const events = page.balanceEvents.map(mapExplorerMovement);
    const localOnly = localHistory.filter((local) => !local.hash || !events.some((event) => event.hash === local.hash));
    const balanceEvents = direction ? events : [...events, ...localOnly].sort((a, b) => b.timestamp - a.timestamp);
    return {
      balanceEvents,
      nextCursor: page.nextCursor,
      previousCursor: page.previousCursor,
      hasOlder: page.hasOlder,
      hasNewer: page.hasNewer,
      source: 'explorer'
    };
  } catch {
    return {
      balanceEvents: localHistory.sort((a, b) => b.timestamp - a.timestamp),
      nextCursor: null,
      previousCursor: null,
      hasOlder: false,
      hasNewer: false,
      source: 'local'
    };
  }
}

export async function deleteHistoryForAccount(accountId: string): Promise<void> {
  const history = await readHistory();
  await storageSet({
    [HISTORY_KEY]: history.filter((entry) => entry.sender !== accountId && entry.recipient !== accountId)
  });
}

setInterval(() => {
  void reconcilePending();
}, 15_000);
