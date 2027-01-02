import { ApiPromise, WsProvider } from '@polkadot/api';
import Keyring from '@polkadot/keyring';
import { u8aToHex } from '@polkadot/util';
import type { AccountInfo, RuntimeDispatchInfo } from '@polkadot/types/interfaces';
import { waitReady } from '@polkadot/wasm-crypto';
import { decodeAddress, encodeAddress } from '../lib/mfc-address.js';
import { isBurn, provesPayment } from '../shared/chain';
import { assertBurnConfirmed, issueReview, openReview, type OpenReview } from './reviews';
import type { BalanceView, BurnConfirmation, HistoryDirection, HistoryEntry, HistoryPage, RefusedCheck, ReviewStamp, TransferPreview, TransferResult, TransferStatus } from '../shared/chain';
import { getAccountById, getState } from './accounts';
import { assertNoAlarm } from './proven';
import { readSecret } from './vault';
import { acquireAccountLock, hasPendingTransaction } from './transaction-lock';
import { validateHistoryPage } from './explorer-validation';
import { awaitsReconciliation } from './reconcile';
import { lifetime, lookUp, MORTALITY_BLOCKS, readResult } from './lookup';
import { ADDRESS_HRP, assertWalletNetwork, GENESIS_HASH, NETWORK_LABEL, networkStorageKey, WALLET_NETWORK } from '../shared/network';
import { submissionFailure, submissionGivenUp } from './submission';
import { assertStartBlock } from './start-block';
import { readFinalBlock, rowStatusFromEvents, submissionOutcome, type FinalBlockRead, type FinalOutcome } from './settlement';
import { normalizeAmountInput } from '../shared/amount';
import { CONNECTION_BROKEN } from '../shared/node-error';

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
const endpoints = new WeakMap<object, string>();

/** The endpoint the wallet is connected to now (undefined while disconnected). */
export function currentRpcEndpoint(): string | undefined {
  return activeEndpoint;
}
/** The endpoint of one connection. */
export function endpointOf(api: object): string | undefined {
  return endpoints.get(api);
}
const EXPLORER_URL = process.env.MFCOIN_EXPLORER_URL || 'https://mf.life/api/explorer';
const FINALITY_TIMEOUT_MS = Number(process.env.MFCOIN_FINALITY_TIMEOUT_MS || 90_000);
const UNIT = 1_000_000_000_000n;
const HISTORY_KEY = networkStorageKey('mfcoin.history.v1');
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

/** The header of this block and no other: its own hash is computed here, so its number is the one the chain gave it. */
async function headerOf(api: ApiPromise, hash: { toHex(): string }) {
  const header = await api.rpc.chain.getHeader(hash as any);
  if (header.hash.toHex() !== hash.toHex()) throw new Error('The RPC node returned another block header');
  return header;
}

// As polkadot.js: the last final block, or the parent of the best one when finality is further behind than this.
const MAX_FINALITY_LAG = 5;
/**
 * The block a signature starts from. The signature and the stored lifetime use the same checked header: with a number the
 * node only claims, the blocks looked through later could be other ones than those that can include the transaction.
 * The nonce is read here too: with it signAsync asks the node nothing, so everything that needs the node is over before
 * a review is used up.
 */
export async function signingStart(api: ApiPromise, accountId: string): Promise<{ signingNumber: number; options: Record<string, unknown> }> {
  assertSigningGenesis(api);
  let header = await headerOf(api, await api.rpc.chain.getFinalizedHead());
  const best = await api.rpc.chain.getHeader();
  if (best.number.toNumber() - header.number.toNumber() > MAX_FINALITY_LAG) header = await headerOf(api, best.parentHash);
  const signingNumber = header.number.toNumber();
  assertStartBlock(signingNumber, best.number.toNumber());
  const era = api.registry.createType('ExtrinsicEra', { current: signingNumber, period: MORTALITY_BLOCKS });
  const { nonce } = await api.query.system!.account!(accountId) as AccountInfo;
  return { signingNumber, options: { ...signingOptions(api, header.hash), era, nonce } };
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
    endpoints.set(api, endpoint);
    return api;
  } catch (error) {
    await provider.disconnect().catch(() => undefined);
    throw error;
  }
}

async function connectFirst(except: string[] = []): Promise<{ api: ApiPromise; index: number; endpoint: string }> {
  let lastError: unknown;
  for (let step = 0; step < RPC_ENDPOINTS.length; step += 1) {
    const index = (preferredEndpoint + step) % RPC_ENDPOINTS.length;
    const endpoint = RPC_ENDPOINTS[index]!;
    if (except.includes(endpoint)) continue;
    try {
      return { api: await connectEndpoint(endpoint), index, endpoint };
    } catch (error) {
      lastError = error;
      if (RPC_ENDPOINTS.length > 1) console.warn('MFCoin RPC endpoint skipped', endpoint, String((error as { message?: unknown } | undefined)?.message ?? error));
    }
  }
  throw lastError instanceof Error ? lastError : new Error(`${NETWORK_LABEL} RPC did not respond. Try again in a moment.`);
}

async function connectApi(): Promise<ApiPromise> {
  activeEndpoint = undefined;
  const { api, index, endpoint } = await connectFirst();
  preferredEndpoint = index;
  activeEndpoint = endpoint;
  return api;
}

/** A separate connection with metadata loaded now, for reading a block the shared connection could not. The caller closes it. */
export async function openFreshApi(): Promise<ApiPromise> {
  return (await connectFirst()).api;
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

/**
 * A new connection to another node than the one that refused a transaction. A build with one endpoint has no other: there
 * the same address is asked again over a new connection, so that the check can end. `read` is the connection that was just
 * read: with a third endpoint that one is asked, so that the two answers come from two nodes.
 */
export async function openSecondApi(refusedBy?: string, read?: ApiPromise): Promise<ApiPromise> {
  if (RPC_ENDPOINTS.length < 2) return (await connectFirst()).api;
  const used = [refusedBy, read && endpointOf(read)].filter((endpoint): endpoint is string => Boolean(endpoint));
  if (!used.length && activeEndpoint) used.push(activeEndpoint);
  if (RPC_ENDPOINTS.some((endpoint) => !used.includes(endpoint))) {
    try {
      return (await connectFirst(used)).api;
    } catch (error) {
      if (used.length < 2) throw error;
    }
  }
  // No third node answers: the one that refused is still another node than this one.
  return (await connectFirst(used.slice(0, 1))).api;
}

/**
 * The outcome of a submission that polkadot.js could not read (`seen` undefined) or that failed: read from the block over a
 * new connection, a failure always from another node too. Undefined when it cannot be read now: the transaction stays
 * pending with its block and reconcilePending reads it again.
 */
export async function readSubmitted(api: ApiPromise, seen: FinalOutcome | undefined, blockHash: string, hash: string): Promise<FinalBlockRead | undefined> {
  const read = seen ? readFinalBlock(() => openSecondApi(undefined, api), blockHash, hash) : readResult(openFreshApi, openSecondApi, blockHash, hash);
  return read.catch(() => undefined);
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

/** For reading only: when the connection breaks half-way, the same question is asked once more over a new one. */
async function readChain<T>(read: (api: ApiPromise) => Promise<T>): Promise<T> {
  try {
    return await read(await getApi());
  } catch (error) {
    if (!CONNECTION_BROKEN.test(String((error as { message?: unknown } | undefined)?.message ?? error))) throw error;
    return read(await getApi());
  }
}

export async function getBalance(accountId: string): Promise<BalanceView> {
  return readChain((api) => balanceOf(api, accountId));
}

async function balanceOf(api: ApiPromise, accountId: string): Promise<BalanceView> {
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
  const accounts = await readChain((api) => api.query.system!.account!.multi!(ids)) as unknown as AccountInfo[];
  return Object.fromEntries(ids.map((id, index) => [id, spendableBalance(accounts[index]!).toString()]));
}

/**
 * The first payment to an account without MFC must reach the existential deposit: below it the chain
 * refuses the transfer and still takes the fee. Same rule as in Multisend.
 */
export function assertRecipientCanReceive(recipient: AccountInfo, amount: bigint, existentialDeposit: bigint): void {
  const held = BigInt(recipient.data.free.toString()) + BigInt(recipient.data.reserved.toString());
  if (held === 0n && amount < existentialDeposit) throw new Error(`A new account needs at least ${formatMfc(existentialDeposit)} MFC`);
}

async function createPreview(sender: string, recipient: string, amount: string): Promise<TransferPreview> {
  const decodedRecipient = decodeAddress(recipient);
  if (decodedRecipient.network !== WALLET_NETWORK) throw new Error(`Recipient address is not a ${NETWORK_LABEL} address`);
  const amountBase = parseMfcAmount(amount);
  const api = await getApi();
  const [account, recipientAccount, extrinsic] = await Promise.all([
    api.query.system!.account!(sender) as Promise<AccountInfo>,
    api.query.system!.account!(decodedRecipient.accountId) as Promise<AccountInfo>,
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
  assertRecipientCanReceive(recipientAccount, amountBase, existentialDeposit);

  return {
    ...(isBurn(decodedRecipient.accountId) ? { burn: true as const } : {}),
    recipient: decodedRecipient.accountId,
    amount: amountBase.toString(),
    fee: fee.toString(),
    total: total.toString(),
    free: free.toString(),
    remaining: remaining.toString()
  };
}

/** The largest payment that leaves the fee and the existential deposit on the account, in base units. */
export function maxAmount(free: bigint, fee: bigint, existentialDeposit: bigint): bigint {
  const amount = free - fee - existentialDeposit;
  if (amount <= 0n) throw new Error('Insufficient MFC for the fee and the existential deposit');
  return amount;
}

/**
 * The fee comes from the node, for the same call with the whole balance as the amount: a smaller amount never makes the
 * transaction longer, and neither does another recipient. The review calculates and checks everything again.
 */
export async function maxTransfer(sender: string): Promise<string> {
  return readChain(async (api) => {
    const free = spendableBalance(await api.query.system!.account!(sender) as AccountInfo);
    const info = await api.tx.balances!.transferKeepAlive!(sender, free).paymentInfo(sender) as RuntimeDispatchInfo;
    return maxAmount(free, BigInt(info.partialFee.toString()), BigInt(api.consts.balances!.existentialDeposit!.toString())).toString();
  });
}

export async function previewTransfer(sender: string, recipient: string, amount: string): Promise<TransferPreview & ReviewStamp> {
  return issueReview('payment', sender, await createPreview(sender, recipient, amount));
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

export async function readHistory(): Promise<HistoryEntry[]> {
  return (await storageGet<HistoryEntry[]>(HISTORY_KEY)) || [];
}

// One change at a time: a check of the blocks and a payment may both be writing.
let writing: Promise<unknown> = Promise.resolve();
function changeHistory(change: (history: HistoryEntry[]) => HistoryEntry[] | undefined): Promise<void> {
  const next = writing.then(async () => {
    const history = change(await readHistory());
    if (history) await storageSet({ [HISTORY_KEY]: history });
  });
  writing = next.catch(() => undefined);
  return next;
}

export async function upsertHistory(entry: HistoryEntry): Promise<void> {
  await changeHistory((history) => {
    const index = history.findIndex((candidate) => candidate.hash === entry.hash);
    if (index >= 0 && history[index]!.status !== 'pending' && entry.status === 'pending') return undefined;
    if (index >= 0) history[index] = entry;
    else history.unshift(entry);
    history.sort((a, b) => b.timestamp - a.timestamp);
    return history.slice(0, 100);
  });
}

/** Changes an entry as it is stored now, unless it was settled meanwhile. */
export async function patchHistory(hash: string, status: HistoryEntry['status'], patch: (entry: HistoryEntry) => Partial<HistoryEntry>): Promise<void> {
  await changeHistory((history) => history.map((entry) => entry.hash === hash && entry.status === status ? { ...entry, ...patch(entry) } : entry));
}

/** Transactions whose blocks could not be read at the last try. */
const unreadable = new Set<string>();
export function isUnreadable(hash: string): boolean {
  return unreadable.has(hash);
}
export function markUnreadable(hash: string, failed: boolean): void {
  failed ? unreadable.add(hash) : unreadable.delete(hash);
}

async function reconcileEntry(api: ApiPromise, entry: HistoryEntry, connectFresh: () => Promise<ApiPromise>, connectSecond: typeof openSecondApi): Promise<void> {
  const patch = (change: (current: HistoryEntry) => Partial<HistoryEntry>) => patchHistory(entry.hash, entry.status, change);
  const result = await lookUp(api, entry, { fresh: connectFresh, second: connectSecond }, (lastCheckedNumber) => patch(() => ({ lastCheckedNumber })));
  if (result.state === 'missing') {
    await patch(({ refused }) => ({ status: 'dropped', ...(refused ? { refused: { ...refused, state: 'notIncluded', rowStatus: refused.rows?.map(() => 'notPaid') } } : {}) }));
  } else if (result.state === 'read') {
    const { blockHash, blockNumber, status, fee, error, at, events } = result.read;
    const rowStatus = (current: HistoryEntry) => current.refused?.rows && (status === 'failed'
      ? current.refused.rows.map((): 'notPaid' => 'notPaid')
      : rowStatusFromEvents(at, events, current.sender!, current.assetId ?? null, current.refused.rows.map((row) => ({ accountId: row.accountId, amount: BigInt(row.amount) }))).rowStatus);
    await patch((current) => ({
      blockHash, blockNumber, status, fee: fee || current.fee, error, lastCheckedNumber: blockNumber,
      ...(current.refused ? { refused: { ...current.refused, state: status === 'failed' ? 'failed' : 'included', rowStatus: rowStatus(current) } } : {})
    }));
  }
}

export async function reconcilePending(connect: () => Promise<ApiPromise> = getApi, connectFresh: () => Promise<ApiPromise> = openFreshApi, connectSecond: typeof openSecondApi = openSecondApi): Promise<void> {
  if (reconciling) return;
  reconciling = true;
  let pending: HistoryEntry[] = [];
  try {
    pending = awaitsReconciliation(await readHistory());
    if (!pending.length) return;
    const api = await connect();
    // One entry that cannot be read yet stays as it is and does not hold up the others.
    for (const entry of pending) {
      await reconcileEntry(api, entry, connectFresh, connectSecond).then(() => markUnreadable(entry.hash, false), () => markUnreadable(entry.hash, true));
    }
  } catch {
    for (const entry of pending) markUnreadable(entry.hash, true);
  } finally {
    reconciling = false;
  }
}

/**
 * The payment that is signed is the one on the review card: same recipient, same amount in base units.
 * MFC goes to the zero account only from the burn review, with the word typed there, and a burn goes nowhere else.
 */
function assertTransferReviewed(confirmed: TransferPreview & ReviewStamp, recipient: string, amount: string, burn?: BurnConfirmation): void {
  if (confirmed.recipient !== decodeAddress(recipient).accountId || confirmed.amount !== parseMfcAmount(amount).toString()) {
    throw new Error('The recipient or amount changed after review; review the payment again');
  }
  if (!isBurn(confirmed.recipient)) {
    if (confirmed.burn || burn) throw new Error('This payment is not a burn; review the payment again');
    return;
  }
  if (confirmed.burn !== true || !burn) throw new Error('This is the zero (burn) address. MFC sent there is destroyed for good; review the burn first');
  assertBurnConfirmed(confirmed, burn);
}

async function transferUnlocked(accountId: string, recipient: string, amount: string, maxFee: string, review: OpenReview<TransferPreview>): Promise<TransferResult> {
  const account = await getAccountById(accountId);
  if (!account) throw new Error('Account not found');
  if (account.kind === 'watchOnly') throw new Error('Watch-only accounts cannot sign');
  assertWalletNetwork(account.network);

  const preview = await createPreview(account.accountId, recipient, amount);
  if (Boolean(preview.burn) !== Boolean(review.preview.burn)) throw new Error('The burn was not confirmed; review it again');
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
  const transaction = api.tx.balances!.transferKeepAlive!(recipientAccountId, amountBase);
  const { signingNumber, options } = await signingStart(api, account.accountId);
  // Nothing may be awaited between these two lines.
  review.take(account.accountId, api.genesisHash.toHex());
  const extrinsic = await transaction.signAsync(pair, options);
  const entry: HistoryEntry = {
    sender: account.accountId,
    recipient: recipientAccountId,
    amount: preview.amount,
    fee: preview.fee,
    hash: extrinsic.hash.toHex(),
    blockHash: null,
    status: 'pending',
    timestamp: Date.now(),
    ...lifetime(extrinsic, signingNumber)
  };
  await upsertHistory(entry);

  let unreadBlock: string | undefined;
  let seen: FinalOutcome | undefined;
  let outcome = await new Promise<{ status: TransferStatus; blockHash: string | null; fee: string; error?: string; refused?: RefusedCheck }>((resolve) => {
    let unsubscribe: (() => void) | undefined;
    let settled = false;
    const finish = (value: { status: TransferStatus; blockHash: string | null; fee: string; error?: string; refused?: RefusedCheck }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      unsubscribe?.();
      resolve(value);
    };
    const timeout = setTimeout(() => finish({ status: 'pending', blockHash: null, fee: preview.fee }), FINALITY_TIMEOUT_MS);

    void extrinsic.send((submission) => {
      if (submission.isError) {
        finish({ ...submissionGivenUp(submission.status.type, endpointOf(api)), blockHash: null, fee: preview.fee });
        return;
      }
      if (!submission.isFinalized) return;
      const blockHash = submission.status.asFinalized.toHex();
      const result = submissionOutcome(api, submission);
      if (result?.status !== 'finalized') {
        unreadBlock = blockHash;
        seen = result;
        finish({ status: 'pending', blockHash: null, fee: preview.fee });
        return;
      }
      finish({ ...result, blockHash, fee: result.fee || preview.fee });
    }).then((stop) => {
      unsubscribe = stop;
      if (settled) stop();
    }).catch((error: unknown) => finish({ ...submissionFailure(error, endpointOf(api)), blockHash: null, fee: preview.fee }));
  });

  if (unreadBlock) {
    const read = await readSubmitted(api, seen, unreadBlock, entry.hash);
    if (read) outcome = { status: read.status, blockHash: read.blockHash, fee: read.fee || preview.fee, error: read.error };
  }
  // Still unread: the entry keeps the block, stays pending and is read again by reconcilePending.
  await upsertHistory({ ...entry, ...outcome, blockHash: outcome.blockHash ?? unreadBlock ?? null });
  return {
    ...preview,
    hash: entry.hash,
    blockHash: outcome.blockHash,
    status: outcome.status,
    fee: outcome.fee,
    error: outcome.error
  };
}

export async function transfer(accountId: string, recipient: string, amount: string, maxFee: string, confirmedPreview: ReviewStamp, burn?: BurnConfirmation): Promise<TransferResult> {
  const review = openReview<TransferPreview>('payment', confirmedPreview, maxFee);
  assertTransferReviewed(review.preview, recipient, amount, burn);
  const release = acquireAccountLock(accountId);
  try {
    const account = await getAccountById(accountId);
    if (!account) throw new Error('Account not found');
    review.assertFor(account.accountId);
    if (await hasPendingTransaction(accountId, account.accountId)) throw new Error('A transaction is already pending for this account');
    return await transferUnlocked(accountId, recipient, amount, maxFee, review);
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

/**
 * The Explorer lists movements, and some transactions have only the one of their fee: a failed one, a payment to the own
 * address and a batch of tokens. The entry of this device takes the place of that row, on whatever page it is. An open
 * entry stays until its own movement is there.
 */
function joinHistory(events: HistoryEntry[], local: HistoryEntry[], accountId: string, hasOlder: boolean): { rows: HistoryEntry[]; localOnly: HistoryEntry[] } {
  let rows = events;
  const oldest = events.at(-1)?.timestamp ?? 0;
  const localOnly = local.filter((entry) => {
    const same = entry.hash ? events.filter((event) => event.hash === entry.hash) : [];
    const proofs = same.filter((event) => provesPayment(event, entry));
    if (entry.status === 'failed') {
      // Versions before 0.7.33 could call a paid transaction failed when its block had a network upgrade. A failed one moves nothing.
      if (entry.blockHash && proofs.some((event) => event.blockHash === entry.blockHash)) return false;
    } else if (entry.status !== 'finalized' || proofs.length) {
      return !proofs.length;
    } else if (entry.sender !== entry.recipient && (entry.kind !== 'multisend' || entry.assetId === undefined)) {
      return !same.length;
    }
    const fee = same.find((event) => event.kind === 'withdraw' && event.sender === entry.sender && (!entry.blockHash || event.blockHash === entry.blockHash));
    // Its fee is on an older page, and there it stands.
    if (!fee) return entry.sender !== accountId || !hasOlder || entry.timestamp >= oldest;
    const paid = BigInt(fee.fee) > 0n ? fee.fee : fee.amount;
    const own = { ...entry, fee: paid, ...(entry.kind === 'withdraw' ? { amount: paid } : {}), blockNumber: fee.blockNumber, timestamp: fee.timestamp };
    // A payment says its fee itself (historyDetail), and a signature is stored as its fee. Beside anything else the row stays.
    const saysFee = !entry.kind || ['transfer', 'multisend', 'withdraw'].includes(entry.kind);
    rows = rows.flatMap((row) => row === fee ? saysFee ? [own] : [own, fee] : [row]);
    return false;
  });
  return { rows, localOnly };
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
    const { rows, localOnly } = joinHistory(events, localHistory, accountId, page.hasOlder);
    const balanceEvents = direction ? rows : [...rows, ...localOnly].sort((a, b) => b.timestamp - a.timestamp);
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

/** After the account was removed. What another account of this wallet sent to it stays: it may still hold that account. */
export async function deleteHistoryForAccount(accountId: string): Promise<void> {
  const own = new Set((await getState()).accounts.map((account) => account.accountId));
  await changeHistory((history) => history.filter((entry) => entry.sender !== accountId && (entry.recipient !== accountId || own.has(entry.sender || ''))));
}

setInterval(() => {
  void reconcilePending();
}, 15_000);
