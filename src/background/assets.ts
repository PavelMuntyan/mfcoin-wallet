import Keyring from '@polkadot/keyring';
import type { ApiPromise } from '@polkadot/api';
import type { RuntimeDispatchInfo } from '@polkadot/types/interfaces';
import { u8aToHex } from '@polkadot/util';
import { waitReady } from '@polkadot/wasm-crypto';
import { decodeAddress, encodeAddress } from '../lib/mfc-address.js';
import type { AssetBalances, AssetHistoryEntry, AssetHistoryPage, AssetOperation, AssetOperationInput, AssetPreview, AssetResult, CommunityAsset, HistoryDirection, RefusedCheck, TransferStatus } from '../shared/chain';
import { getAccountById } from './accounts';
import { endpointOf, getApi, getBalance, markUnreadable, openFreshApi, openSecondApi, readSubmitted, signingStart } from './chain';
import { assertNoAlarm } from './proven';
import type { OpenReview } from './reviews';
import { readSecret } from './vault';
import { acquireAccountLock, hasPendingTransaction, isAccountActive } from './transaction-lock';
import { validateAssetBalances, validateAssetHistoryPage } from './explorer-validation';
import { awaitsReconciliation } from './reconcile';
import { lifetime, lookUp } from './lookup';
import { normalizeAssetHistory } from './asset-history';
import { assertCanClearMetadata, assertCanLockMint, assertDecimalsShown, assertPreviewMatches } from './asset-confirmation';
import { assertProjectLinks } from '../shared/text';
import { ADDRESS_HRP, assertWalletNetwork, NETWORK_LABEL, networkStorageKey, WALLET_NETWORK } from '../shared/network';
import { submissionFailure, submissionGivenUp } from './submission';
import { submissionOutcome, type FinalOutcome } from './settlement';
import { normalizeAmountInput } from '../shared/amount';

const EXPLORER_URL = process.env.MFCOIN_EXPLORER_URL || 'https://mf.life/api/explorer';
const HISTORY_KEY = networkStorageKey('mfcoin.assets.history.v1');
const FINALITY_TIMEOUT_MS = Number(process.env.MFCOIN_FINALITY_TIMEOUT_MS || 90_000);
const MAX_U128 = (1n << 128n) - 1n;
let reconciling = false;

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

export async function readAssetHistory(): Promise<AssetHistoryEntry[]> {
  const history = (await storageGet<AssetHistoryEntry[]>(HISTORY_KEY)) || [];
  return normalizeAssetHistory(history);
}
const readHistory = readAssetHistory;

// One change at a time: a check of the blocks and an operation may both be writing.
let writing: Promise<unknown> = Promise.resolve();
function changeHistory(change: (history: AssetHistoryEntry[]) => AssetHistoryEntry[] | undefined): Promise<void> {
  const next = writing.then(async () => {
    const history = change(await readHistory());
    if (history) await storageSet({ [HISTORY_KEY]: history });
  });
  writing = next.catch(() => undefined);
  return next;
}

async function upsertHistory(entry: AssetHistoryEntry): Promise<void> {
  await changeHistory((history) => {
    const index = history.findIndex((candidate) => candidate.id === entry.id);
    if (index >= 0 && history[index]!.status !== 'pending' && entry.status === 'pending'
      && history[index]!.stage === entry.stage && history[index]!.hash === entry.hash) return undefined;
    if (index >= 0) history[index] = entry;
    else history.unshift(entry);
    history.sort((a, b) => b.timestamp - a.timestamp);
    return history.slice(0, 100);
  });
}

/** Changes an entry as it is stored now, unless it was settled or went on to its next transaction meanwhile. */
export async function patchAssetHistory(hash: string, status: AssetHistoryEntry['status'], patch: (entry: AssetHistoryEntry) => Partial<AssetHistoryEntry>): Promise<void> {
  await changeHistory((history) => history.map((entry) => entry.hash === hash && entry.status === status ? { ...entry, ...patch(entry) } : entry));
}

function parseAssetId(value: string | undefined): number {
  if (!value || !/^\d{1,10}$/.test(value)) throw new Error('Asset ID must be an integer');
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id < 1 || id > 4_294_967_295) throw new Error('Asset ID is outside the supported range');
  return id;
}

export function parseAssetAmount(value: string, decimals: number): bigint {
  const normalized = normalizeAmountInput(value);
  const pattern = decimals ? new RegExp(`^\\d+(?:\\.\\d{1,${decimals}})?$`) : /^\d+$/;
  if (!pattern.test(normalized)) throw new Error(`Amount must have at most ${decimals} decimal places`);
  const [whole = '0', fraction = ''] = normalized.split('.');
  const amount = BigInt(whole) * (10n ** BigInt(decimals)) + BigInt(fraction.padEnd(decimals, '0') || '0');
  if (amount <= 0n) throw new Error('Amount must be greater than zero');
  if (amount > MAX_U128) throw new Error('Amount exceeds the asset balance range');
  return amount;
}

function metadataText(value: string | undefined, label: string, maximum: number): string {
  const text = value?.trim() || '';
  const length = new TextEncoder().encode(text).length;
  if (!length || length > maximum) throw new Error(`${label} must contain between 1 and ${maximum} UTF-8 bytes`);
  return text;
}

function assertSupported(api: ApiPromise): void {
  if (!(api.tx.assets as any)?.create || !(api.query.assets as any)?.nextAssetId) throw new Error('Community assets are not supported by this runtime yet');
}

async function assetMetadata(api: ApiPromise, assetId: number): Promise<{ name: string; symbol: string; decimals: number; owner: string; issuer: string; admin: string; freezer: string; status: string; supply: bigint; isSufficient: boolean; balance?: bigint }> {
  assertSupported(api);
  const [details, metadata] = await Promise.all([
    (api.query.assets as any).asset!(assetId),
    (api.query.assets as any).metadata!(assetId)
  ]);
  if (details.isNone) throw new Error('Asset does not exist');
  const asset = details.unwrap();
  return {
    name: metadata.name.toUtf8(),
    symbol: metadata.symbol.toUtf8(),
    decimals: metadata.decimals.toNumber(),
    owner: asset.owner.toHex(),
    issuer: asset.issuer.toHex(),
    admin: asset.admin.toHex(),
    freezer: asset.freezer.toHex(),
    status: asset.status.toString(),
    supply: BigInt(asset.supply.toString()),
    isSufficient: asset.isSufficient.isTrue
  };
}

async function nativePreview(sender: string, fee: bigint, deposit = 0n): Promise<{ nativeTotal: string; remaining: string }> {
  const balance = await getBalance(sender);
  const free = BigInt(balance.free);
  const nativeTotal = fee + deposit;
  const remaining = free - nativeTotal;
  if (remaining < BigInt(balance.existentialDeposit)) throw new Error('Insufficient MFC for fees, deposits and the existential deposit');
  return { nativeTotal: nativeTotal.toString(), remaining: remaining.toString() };
}

async function paymentFee(extrinsic: { paymentInfo(account: string): Promise<unknown> }, sender: string): Promise<bigint> {
  const info = await extrinsic.paymentInfo(sender) as RuntimeDispatchInfo;
  return BigInt(info.partialFee.toString());
}

const ZERO_ACCOUNT = `0x${"00".repeat(32)}`;

async function zeroTransferPlan(api: ApiPromise, assetId: number, amount: bigint, sender: string) {
  const zeroAccount = await (api.query.assets as any).account!(assetId, ZERO_ACCOUNT);
  const transfer = (api.tx.assets as any).transfer!(assetId, ZERO_ACCOUNT, amount);
  const transferFee = await paymentFee(transfer, sender);
  if (zeroAccount.isSome) return { transfer, transferFee, touch: null, touchFee: 0n, fee: transferFee, deposit: 0n, zeroTouchRequired: false };
  const touch = (api.tx.assets as any).touchOther!(assetId, ZERO_ACCOUNT);
  const touchFee = await paymentFee(touch, sender);
  return {
    transfer,
    transferFee,
    touch,
    touchFee,
    fee: touchFee + transferFee,
    deposit: BigInt((api.consts.assets as any).assetAccountDeposit!.toString()),
    zeroTouchRequired: true
  };
}

function bytesFromBase64(value: string): Uint8Array {
  const binary = atob(value);
  return Uint8Array.from(binary, character => character.charCodeAt(0));
}

export async function previewAssetOperation(sender: string, input: AssetOperationInput): Promise<AssetPreview> {
  const api = await getApi();
  assertSupported(api);
  if (input.operation === 'create') {
    const name = metadataText(input.name, 'Asset name', 64);
    const symbol = metadataText(input.symbol, 'Asset symbol', 16);
    if (!Number.isInteger(input.decimals) || input.decimals! < 0 || input.decimals! > 18) throw new Error('Decimals must be an integer between 0 and 18');
    const decimals = input.decimals!;
    const nextId = await (api.query.assets as any).nextAssetId!();
    if (!nextId.isSome) throw new Error('Automatic asset IDs are not initialized');
    const assetId = nextId.unwrap().toNumber();
    if (assetId < 1) throw new Error('Invalid next asset ID');
    const create = (api.tx.assets as any).create!(assetId, sender, 1);
    const setMetadata = (api.tx.assets as any).setMetadata!(assetId, name, symbol, decimals);
    const [createFee, metadataFee] = await Promise.all([paymentFee(create, sender), paymentFee(setMetadata, sender)]);
    const byteLength = BigInt(new TextEncoder().encode(name).length + new TextEncoder().encode(symbol).length);
    const deposit = BigInt((api.consts.assets as any)!.assetDeposit!.toString())
      + BigInt((api.consts.assets as any)!.metadataDepositBase!.toString())
      + BigInt((api.consts.assets as any)!.metadataDepositPerByte!.toString()) * byteLength;
    const native = await nativePreview(sender, createFee + metadataFee, deposit);
    return { operation: 'create', assetId, amount: '0', fee: (createFee + metadataFee).toString(), ...native, name, symbol, decimals, projectMetadataSupported: Boolean((api.tx as any).mfcAssetsMeta?.setProjectMetadata) };
  }

  const assetId = parseAssetId(input.assetId);
  const metadata = await assetMetadata(api, assetId);
  if (input.operation === 'projectMetadata') {
    const setProjectMetadata = (api.tx as any).mfcAssetsMeta?.setProjectMetadata;
    if (!setProjectMetadata) throw new Error('This network cannot store a project website, X handle or logo on chain yet');
    const logoMime = input.logoMime || '';
    const logoData = bytesFromBase64(input.logoData || '');
    const website = input.website || '';
    const xHandle = input.xHandle || '';
    if (logoMime !== 'image/png' && logoMime !== 'image/jpeg') throw new Error('Logo must be PNG or JPEG');
    if (!logoData.length || logoData.length > 65_536) throw new Error('Logo must contain between 1 and 65536 bytes');
    assertProjectLinks(website, xHandle);
    if (metadata.issuer !== sender) throw new Error('Only the asset issuer can set project metadata');
    const extrinsic = setProjectMetadata(assetId, new TextEncoder().encode(logoMime), logoData, new TextEncoder().encode(website), new TextEncoder().encode(xHandle));
    const fee = await paymentFee(extrinsic, sender);
    const native = await nativePreview(sender, fee);
    return { operation: 'projectMetadata', assetId, amount: '0', fee: fee.toString(), ...native, name: metadata.name, symbol: metadata.symbol, decimals: metadata.decimals, logoMime, logoData: input.logoData, website, xHandle };
  }
  if (input.operation === 'lockMint') {
    assertCanLockMint(metadata, sender);
    // set_team replaces all three roles, so the current admin and freezer are passed on unchanged.
    const { admin, freezer } = metadata;
    const extrinsic = (api.tx.assets as any).setTeam!(assetId, new Uint8Array(32), admin, freezer);
    const fee = await paymentFee(extrinsic, sender);
    const native = await nativePreview(sender, fee);
    return { operation: 'lockMint', assetId, amount: '0', fee: fee.toString(), ...native, name: metadata.name, symbol: metadata.symbol, decimals: metadata.decimals, admin, freezer };
  }
  if (input.operation === 'freeze' || input.operation === 'thaw') {
    // Asset-wide freeze: while frozen no holder can transfer the token. Thaw restores transfers.
    const freezing = input.operation === 'freeze';
    if (freezing && metadata.freezer !== sender) throw new Error('Only the asset freezer can freeze it');
    if (!freezing && metadata.admin !== sender) throw new Error('Only the asset admin can unfreeze it');
    if (freezing && metadata.status !== 'Live') throw new Error('This token is already frozen');
    if (!freezing && metadata.status !== 'Frozen') throw new Error('This token is not frozen');
    const extrinsic = freezing ? (api.tx.assets as any).freezeAsset!(assetId) : (api.tx.assets as any).thawAsset!(assetId);
    const fee = await paymentFee(extrinsic, sender);
    const native = await nativePreview(sender, fee);
    return { operation: input.operation, assetId, amount: '0', fee: fee.toString(), ...native, name: metadata.name, symbol: metadata.symbol, decimals: metadata.decimals };
  }
  if (input.operation === 'destroy') {
    assertCanClearMetadata(metadata, sender);
    const extrinsic = (api.tx.assets as any).clearMetadata!(assetId);
    const fee = await paymentFee(extrinsic, sender);
    const native = await nativePreview(sender, fee);
    return { operation: 'destroy', assetId, amount: '0', fee: fee.toString(), ...native, name: metadata.name, symbol: metadata.symbol, decimals: metadata.decimals };
  }
  assertDecimalsShown(metadata.decimals);
  const amount = parseAssetAmount(input.amount || '', metadata.decimals);
  if (input.operation === 'burn') {
    const [account, plan] = await Promise.all([
      (api.query.assets as any).account!(assetId, sender),
      zeroTransferPlan(api, assetId, amount, sender)
    ]);
    const balance = account.isSome ? BigInt(account.unwrap().balance.toString()) : 0n;
    if (balance < amount) throw new Error('Insufficient asset balance');
    const native = await nativePreview(sender, plan.fee, plan.deposit);
    return { operation: 'burn', assetId, amount: amount.toString(), fee: plan.fee.toString(), ...native, name: metadata.name, symbol: metadata.symbol, decimals: metadata.decimals, recipient: ZERO_ACCOUNT, zeroTouchRequired: plan.zeroTouchRequired };
  }
  if (input.operation === 'mint') {
    if (metadata.issuer !== sender) throw new Error('Only the asset issuer can mint');
    if (metadata.supply + amount > MAX_U128) throw new Error('Mint exceeds the asset supply range');
    const extrinsic = (api.tx.assets as any).mint!(assetId, sender, amount);
    const fee = await paymentFee(extrinsic, sender);
    const native = await nativePreview(sender, fee);
    return { operation: 'mint', assetId, amount: amount.toString(), fee: fee.toString(), ...native, name: metadata.name, symbol: metadata.symbol, decimals: metadata.decimals };
  }

  if (input.operation !== 'transfer') throw new Error('Unsupported asset operation');
  if (metadata.status === 'Frozen') throw new Error('This token is frozen: transfers are disabled');
  const decoded = decodeAddress(input.recipient || '');
  if (decoded.network !== WALLET_NETWORK) throw new Error(`Recipient address is not a ${NETWORK_LABEL} address`);
  const [account, extrinsic, recipientAsset, recipientSystem] = await Promise.all([
    (api.query.assets as any).account!(assetId, sender),
    (api.tx.assets as any).transfer!(assetId, decoded.accountId, amount),
    (api.query.assets as any).account!(assetId, decoded.accountId),
    (api.query.system as any).account!(decoded.accountId)
  ]);
  const balance = account.isSome ? BigInt(account.unwrap().balance.toString()) : 0n;
  if (balance < amount) throw new Error('Insufficient asset balance');
  const fee = await paymentFee(extrinsic, sender);
  // A recipient with no MFC cannot open a balance for a non-sufficient asset by itself.
  // The asset admin or freezer can open it for them (touchOther) with a small refundable deposit.
  if (!metadata.isSufficient && recipientAsset.isNone && recipientSystem.providers.toNumber() === 0) {
    if (metadata.admin !== sender && metadata.freezer !== sender) {
      throw new Error('The recipient has no MFC yet, so it cannot hold this token. Ask them to receive a little MFC first, or ask the token admin to send it');
    }
    const touch = (api.tx.assets as any).touchOther!(assetId, decoded.accountId);
    const touchFee = await paymentFee(touch, sender);
    const deposit = BigInt((api.consts.assets as any).assetAccountDeposit!.toString());
    const native = await nativePreview(sender, touchFee + fee, deposit);
    return { operation: 'transfer', assetId, amount: amount.toString(), fee: (touchFee + fee).toString(), ...native, name: metadata.name, symbol: metadata.symbol, decimals: metadata.decimals, recipient: decoded.accountId, recipientTouchRequired: true };
  }
  const native = await nativePreview(sender, fee);
  return { operation: 'transfer', assetId, amount: amount.toString(), fee: fee.toString(), ...native, name: metadata.name, symbol: metadata.symbol, decimals: metadata.decimals, recipient: decoded.accountId };
}

async function signingPair(accountId: string) {
  const account = await getAccountById(accountId);
  if (!account) throw new Error('Account not found');
  if (account.kind === 'watchOnly') throw new Error('Watch-only accounts cannot sign');
  assertWalletNetwork(account.network);
  await assertNoAlarm();
  const secret = await readSecret(account.id, account.accountId);
  await waitReady();
  const pair = new Keyring({ ss58Format: 42, type: 'sr25519' }).addFromUri(secret);
  if (u8aToHex(pair.publicKey) !== account.accountId) throw new Error('Decrypted key does not match the selected account');
  return { account, pair };
}

interface StageOutcome {
  status: TransferStatus;
  blockHash: string | null;
  blockNumber?: number;
  fee: string;
  error?: string;
  refused?: RefusedCheck;
}

async function sendStage(api: ApiPromise, extrinsic: any, entry: AssetHistoryEntry, estimatedFee: bigint, previousFee = 0n): Promise<StageOutcome> {
  await upsertHistory({ ...entry, fee: (previousFee + estimatedFee).toString() });
  let unreadBlock: string | undefined;
  let seen: FinalOutcome | undefined;
  let outcome = await new Promise<StageOutcome>((resolve) => {
    let unsubscribe: (() => void) | undefined;
    let settled = false;
    const finish = (value: StageOutcome) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      unsubscribe?.();
      resolve(value);
    };
    const timeout = setTimeout(() => finish({ status: 'pending', blockHash: null, fee: estimatedFee.toString() }), FINALITY_TIMEOUT_MS);
    void extrinsic.send((submission: any) => {
      if (submission.isError) {
        finish({ ...submissionGivenUp(submission.status.type, endpointOf(api)), blockHash: null, fee: estimatedFee.toString() });
        return;
      }
      if (!submission.isFinalized) return;
      const blockHash = submission.status.asFinalized.toHex();
      const result = submissionOutcome(api, submission);
      if (result?.status !== 'finalized') {
        unreadBlock = blockHash;
        seen = result;
        finish({ status: 'pending', blockHash: null, fee: estimatedFee.toString() });
        return;
      }
      finish({ ...result, blockHash, fee: result.fee || estimatedFee.toString() });
    }).then((stop: () => void) => {
      unsubscribe = stop;
      if (settled) stop();
    }).catch((error: unknown) => finish({ ...submissionFailure(error, endpointOf(api)), blockHash: null, fee: estimatedFee.toString() }));
  });
  if (unreadBlock) {
    const read = await readSubmitted(api, seen, unreadBlock, entry.hash);
    if (read) outcome = { status: read.status, blockHash: read.blockHash, fee: read.fee || estimatedFee.toString(), error: read.error };
  }
  const fee = (previousFee + BigInt(outcome.fee)).toString();
  let blockNumber: number | undefined;
  if (outcome.blockHash) blockNumber = (await api.rpc.chain.getHeader(outcome.blockHash)).number.toNumber();
  // Still unread: the entry keeps the block, stays pending and is read again by reconcilePending.
  // A finalized first step is not the operation: the entry is finalized only by the second one, even if that is never signed.
  const status = entry.preparatory && outcome.status === 'finalized' ? 'dropped' : outcome.status;
  const finalEntry = { ...entry, ...outcome, status, blockHash: outcome.blockHash ?? unreadBlock ?? null, fee, blockNumber, lastCheckedNumber: blockNumber ?? entry.lastCheckedNumber };
  await upsertHistory(finalEntry);
  return { ...outcome, fee, blockNumber };
}

/** `review` comes with the first transaction of an operation and is used up right before it is signed. */
async function signStage(api: ApiPromise, pair: ReturnType<Keyring['addFromUri']>, extrinsic: any, entry: AssetHistoryEntry, estimatedFee: bigint, previousFee = 0n, review?: OpenReview<AssetPreview>): Promise<StageOutcome> {
  const signer = u8aToHex(pair.publicKey);
  const { signingNumber, options } = await signingStart(api, signer);
  // Nothing may be awaited between these two lines.
  review?.take(signer, api.genesisHash.toHex());
  const signed = await extrinsic.signAsync(pair, options);
  const stageEntry = {
    ...entry,
    hash: signed.hash.toHex(),
    createHash: entry.operation === 'create' && entry.stage === 'create' ? signed.hash.toHex() : entry.createHash,
    status: 'pending' as const,
    refused: undefined,
    ...lifetime(signed, signingNumber)
  };
  return sendStage(api, signed, stageEntry, estimatedFee, previousFee);
}

async function submitMetadata(api: ApiPromise, entry: AssetHistoryEntry, review?: OpenReview<AssetPreview>): Promise<StageOutcome> {
  const { account, pair } = await signingPair(entry.walletId || entry.accountId);
  const name = metadataText(entry.name, 'Asset name', 64);
  const symbol = metadataText(entry.symbol, 'Asset symbol', 16);
  const decimals = entry.decimals!;
  const extrinsic = (api.tx.assets as any).setMetadata!(entry.assetId, name, symbol, decimals);
  const fee = await paymentFee(extrinsic, account.accountId);
  const remainingFee = BigInt(entry.maxFee) - BigInt(entry.fee);
  if (remainingFee < 0n || fee > remainingFee) throw new Error('Metadata fee increased after preview; asset exists without metadata');
  const deposit = BigInt((api.consts.assets as any)!.metadataDepositBase!.toString())
    + BigInt((api.consts.assets as any)!.metadataDepositPerByte!.toString()) * BigInt(new TextEncoder().encode(name).length + new TextEncoder().encode(symbol).length);
  await nativePreview(account.accountId, fee, deposit);
  return signStage(api, pair, extrinsic, {
    ...entry,
    stage: 'metadata',
    recipient: account.accountId,
    previousFee: entry.fee,
    blockHash: null,
    blockNumber: undefined,
    status: 'pending',
    error: undefined,
    timestamp: Date.now()
  }, fee, BigInt(entry.fee), review);
}

async function submitAssetOperationUnlocked(accountId: string, input: AssetOperationInput, maxFee: string, confirmedPreview?: AssetPreview, review?: OpenReview<AssetPreview>): Promise<AssetResult> {
  if (!/^\d+$/.test(maxFee)) throw new Error('A valid maximum fee is required');
  const { account, pair } = await signingPair(accountId);
  const preview = await previewAssetOperation(account.accountId, input);
  assertPreviewMatches(confirmedPreview, preview);
  if (BigInt(preview.fee) > BigInt(maxFee)) throw new Error('Fee increased after preview; review the new fee before signing');
  const api = await getApi();
  const id = `local-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const base: AssetHistoryEntry = {
    id,
    walletId: account.id,
    accountId: account.accountId,
    operation: preview.operation,
    stage: preview.operation === 'create' ? 'create' : 'operation',
    assetId: preview.assetId,
    recipient: preview.recipient,
    amount: preview.amount,
    name: preview.name,
    symbol: preview.symbol,
    decimals: preview.decimals,
    fee: preview.fee,
    maxFee,
    hash: '',
    blockHash: null,
    status: 'pending',
    timestamp: Date.now()
  };
  if (preview.operation === 'create') {
    const create = (api.tx.assets as any).create!(preview.assetId, account.accountId, 1);
    const createFee = await paymentFee(create, account.accountId);
    const createOutcome = await signStage(api, pair, create, base, createFee, 0n, review);
    const current = (await readHistory()).find((entry) => entry.id === id)!;
    if (createOutcome.status !== 'finalized') return { operation: 'create', assetId: preview.assetId, historyId: id, hash: current.hash, blockHash: createOutcome.blockHash, status: createOutcome.status, fee: createOutcome.fee, error: createOutcome.error, stage: 'create' };
    // The reviewed preview already covers both transactions (name, symbol, decimals and the create + metadata fee),
    // so metadata is signed in the same approval. If it cannot be sent, the entry stays metadataRequired for a retry.
    const created = (await readHistory()).find((entry) => entry.id === id)!;
    const metadataRequired = { operation: 'create' as const, assetId: preview.assetId, historyId: id, hash: current.hash, blockHash: createOutcome.blockHash, status: 'metadataRequired' as const, fee: createOutcome.fee, stage: 'create' as const };
    if (created.status !== 'metadataRequired') return metadataRequired;
    try {
      const metadataOutcome = await submitMetadata(api, { ...created, maxFee });
      const final = (await readHistory()).find((entry) => entry.id === id)!;
      const status = metadataOutcome.status === 'finalized' || metadataOutcome.status === 'pending' ? metadataOutcome.status : 'metadataRequired';
      return { operation: 'create', assetId: preview.assetId, historyId: id, hash: final.hash, blockHash: metadataOutcome.blockHash, status, fee: metadataOutcome.fee, error: metadataOutcome.error, stage: 'metadata' };
    } catch (caught) {
      return { ...metadataRequired, error: caught instanceof Error ? caught.message : 'Metadata was not sent' };
    }
  }
  if (preview.operation === 'burn') {
    const plan = await zeroTransferPlan(api, preview.assetId, BigInt(preview.amount), account.accountId);
    if (plan.zeroTouchRequired) {
      const touchOutcome = await signStage(api, pair, plan.touch, { ...base, preparatory: true }, plan.touchFee, 0n, review);
      if (touchOutcome.status !== 'finalized') return { operation: 'burn', assetId: preview.assetId, hash: (await readHistory()).find((entry) => entry.id === id)!.hash, blockHash: touchOutcome.blockHash, status: touchOutcome.status, fee: touchOutcome.fee, error: touchOutcome.error, stage: 'operation' };
      const outcome = await signStage(api, pair, plan.transfer, base, plan.transferFee, BigInt(touchOutcome.fee));
      return { operation: 'burn', assetId: preview.assetId, hash: (await readHistory()).find((entry) => entry.id === id)!.hash, blockHash: outcome.blockHash, status: outcome.status, fee: outcome.fee, error: outcome.error, stage: 'operation' };
    }
    const outcome = await signStage(api, pair, plan.transfer, base, plan.transferFee, 0n, review);
    return { operation: 'burn', assetId: preview.assetId, hash: (await readHistory()).find((entry) => entry.id === id)!.hash, blockHash: outcome.blockHash, status: outcome.status, fee: outcome.fee, error: outcome.error, stage: 'operation' };
  }
  if (preview.operation === 'transfer' && preview.recipientTouchRequired) {
    const touch = (api.tx.assets as any).touchOther!(preview.assetId, preview.recipient!);
    const touchFee = await paymentFee(touch, account.accountId);
    const touchOutcome = await signStage(api, pair, touch, { ...base, preparatory: true }, touchFee, 0n, review);
    if (touchOutcome.status !== 'finalized') return { operation: 'transfer', assetId: preview.assetId, hash: (await readHistory()).find((entry) => entry.id === id)!.hash, blockHash: touchOutcome.blockHash, status: touchOutcome.status, fee: touchOutcome.fee, error: touchOutcome.error, stage: 'operation' };
    const transfer = (api.tx.assets as any).transfer!(preview.assetId, preview.recipient!, BigInt(preview.amount));
    const transferFee = await paymentFee(transfer, account.accountId);
    const outcome = await signStage(api, pair, transfer, base, transferFee, BigInt(touchOutcome.fee));
    return { operation: 'transfer', assetId: preview.assetId, hash: (await readHistory()).find((entry) => entry.id === id)!.hash, blockHash: outcome.blockHash, status: outcome.status, fee: outcome.fee, error: outcome.error, stage: 'operation' };
  }
  const extrinsic = preview.operation === 'mint'
    ? (api.tx.assets as any).mint!(preview.assetId, account.accountId, BigInt(preview.amount))
    : preview.operation === 'destroy'
        ? (api.tx.assets as any).clearMetadata!(preview.assetId)
        : preview.operation === 'freeze'
          ? (api.tx.assets as any).freezeAsset!(preview.assetId)
          : preview.operation === 'thaw'
            ? (api.tx.assets as any).thawAsset!(preview.assetId)
        : preview.operation === 'lockMint'
          ? (api.tx.assets as any).setTeam!(preview.assetId, new Uint8Array(32), preview.admin!, preview.freezer!)
          : preview.operation === 'projectMetadata'
            ? (api.tx as any).mfcAssetsMeta.setProjectMetadata!(preview.assetId, new TextEncoder().encode(preview.logoMime), bytesFromBase64(preview.logoData!), new TextEncoder().encode(preview.website || ''), new TextEncoder().encode(preview.xHandle || ''))
            : (api.tx.assets as any).transfer!(preview.assetId, preview.recipient!, BigInt(preview.amount));
  const outcome = await signStage(api, pair, extrinsic, base, BigInt(preview.fee), 0n, review);
  return { operation: preview.operation, assetId: preview.assetId, hash: (await readHistory()).find((entry) => entry.id === id)!.hash, blockHash: outcome.blockHash, status: outcome.status, fee: outcome.fee, error: outcome.error, stage: 'operation' };
}

/** A site's request is taken once by its own number (dapp.ts); an operation of the wallet page comes with its review. */
export async function submitAssetOperation(accountId: string, input: AssetOperationInput, maxFee: string, confirmedPreview?: AssetPreview, review?: OpenReview<AssetPreview>): Promise<AssetResult> {
  const release = acquireAccountLock(accountId);
  try {
    const account = await getAccountById(accountId);
    if (!account) throw new Error('Account not found');
    review?.assertFor(account.accountId);
    if (await hasPendingTransaction(accountId, account.accountId)) throw new Error('An asset transaction is already pending for this account');
    return await submitAssetOperationUnlocked(accountId, input, maxFee, confirmedPreview, review);
  } finally {
    release();
  }
}

async function metadataEntry(accountId: string, historyId: string): Promise<AssetHistoryEntry> {
  const entry = (await readHistory()).find((candidate) => candidate.id === historyId && candidate.walletId === accountId);
  if (!entry || entry.status !== 'metadataRequired') throw new Error('Asset metadata is not awaiting confirmation');
  return entry;
}

export async function previewPendingMetadata(accountId: string, historyId: string): Promise<AssetPreview> {
  const entry = await metadataEntry(accountId, historyId);
  const account = await getAccountById(accountId);
  if (!account) throw new Error('Account not found');
  const api = await getApi();
  const name = metadataText(entry.name, 'Asset name', 64);
  const symbol = metadataText(entry.symbol, 'Asset symbol', 16);
  const decimals = entry.decimals!;
  const extrinsic = (api.tx.assets as any).setMetadata!(entry.assetId, name, symbol, decimals);
  const metadataFee = await paymentFee(extrinsic, account.accountId);
  const deposit = BigInt((api.consts.assets as any)!.metadataDepositBase!.toString())
    + BigInt((api.consts.assets as any)!.metadataDepositPerByte!.toString()) * BigInt(new TextEncoder().encode(name).length + new TextEncoder().encode(symbol).length);
  const native = await nativePreview(account.accountId, metadataFee, deposit);
  return {
    operation: 'create',
    assetId: entry.assetId,
    amount: '0',
    fee: (BigInt(entry.fee) + metadataFee).toString(),
    ...native,
    name,
    symbol,
    decimals
  };
}

export async function submitPendingMetadata(accountId: string, historyId: string, maxFee: string, review?: OpenReview<AssetPreview>): Promise<AssetResult> {
  const release = acquireAccountLock(accountId);
  try {
    if (!/^\d+$/.test(maxFee)) throw new Error('A valid maximum fee is required');
    const account = await getAccountById(accountId);
    if (!account) throw new Error('Account not found');
    review?.assertFor(account.accountId);
    if (await hasPendingTransaction(accountId, account.accountId)) throw new Error('A transaction is already pending for this account');
    const entry = await metadataEntry(accountId, historyId);
    const api = await getApi();
    const outcome = await submitMetadata(api, { ...entry, maxFee }, review);
    const final = (await readHistory()).find((candidate) => candidate.id === historyId)!;
    return { operation: 'create', assetId: entry.assetId, hash: final.hash, blockHash: outcome.blockHash, status: outcome.status, fee: outcome.fee, error: outcome.error, stage: 'metadata' };
  } finally {
    release();
  }
}

async function reconcileEntry(api: ApiPromise, entry: AssetHistoryEntry): Promise<void> {
  const patch = (change: (current: AssetHistoryEntry) => Partial<AssetHistoryEntry>) => patchAssetHistory(entry.hash, entry.status, change);
  const result = await lookUp(api, entry, { fresh: openFreshApi, second: openSecondApi }, (lastCheckedNumber) => patch(() => ({ lastCheckedNumber })));
  if (result.state === 'missing') {
    await patch(({ refused, stage, previousFee, fee }) => ({
      // The asset exists; its metadata can be signed again.
      ...(stage === 'metadata' ? { status: 'metadataRequired', fee: previousFee || fee } : { status: 'dropped' }),
      ...(refused ? { refused: { ...refused, state: 'notIncluded' } } : {})
    }));
  } else if (result.state === 'read') {
    const { read } = result;
    const failed = read.status === 'failed';
    await patch((current) => ({
      blockHash: read.blockHash,
      blockNumber: read.blockNumber,
      // A finalized first transaction is not the whole operation: a created asset still needs its metadata, and after
      // opening the recipient's balance the transfer itself was never sent.
      status: failed ? 'failed' : current.preparatory ? 'dropped' : current.operation === 'create' && current.stage === 'create' ? 'metadataRequired' : 'finalized',
      fee: (BigInt(current.previousFee || '0') + BigInt(read.fee || current.fee)).toString(),
      error: read.error,
      lastCheckedNumber: read.blockNumber,
      ...(current.refused ? { refused: { ...current.refused, state: failed ? 'failed' : current.preparatory ? 'notSent' : 'included' } } : {})
    }));
  }
}

export async function reconcilePendingAssets(): Promise<void> {
  if (reconciling) return;
  reconciling = true;
  let pending: AssetHistoryEntry[] = [];
  try {
    pending = awaitsReconciliation(await readHistory()).filter((entry) => !isAccountActive(entry.walletId || entry.accountId));
    if (!pending.length) return;
    const api = await getApi();
    for (const entry of pending) {
      await reconcileEntry(api, entry).then(() => markUnreadable(entry.hash, false), () => markUnreadable(entry.hash, true));
    }
  } catch {
    // RPC unavailable: retry on the next 15-second tick instead of raising an unhandled rejection.
    for (const entry of pending) markUnreadable(entry.hash, true);
  } finally {
    reconciling = false;
  }
}

async function explorerRequest(path: string): Promise<any> {
  const response = await fetch(`${EXPLORER_URL}${path}`, {
    headers: { Accept: 'application/json' },
    signal: (AbortSignal as unknown as { timeout(milliseconds: number): AbortSignal }).timeout(10_000)
  });
  if (!response.ok) throw new Error('Explorer asset data is unavailable');
  return response.json();
}

export async function getAssets(accountId: string): Promise<AssetBalances> {
  const address = encodeAddress(ADDRESS_HRP, accountId);
  const result = validateAssetBalances(await explorerRequest(`/accounts/${address}/assets`));
  return { assets: result.assets as CommunityAsset[], supported: result.supported, truncated: result.truncated };
}

function mapExplorerEvent(event: any, accountId: string): AssetHistoryEntry {
  const operation: AssetOperation = event.kind === 'created' ? 'create' : event.kind === 'mint' ? 'mint' : event.kind === 'burn' ? 'burn' : event.kind === 'destroyed' || event.kind === 'metadataCleared' ? 'destroy' : event.kind === 'transfer' ? 'transfer' : 'create';
  return {
    id: `asset-${event.id}`,
    accountId,
    operation,
    kind: event.kind,
    stage: event.kind === 'created' ? 'create' : event.kind === 'metadataSet' ? 'metadata' : 'operation',
    assetId: Number(event.assetId),
    recipient: event.toAccount || undefined,
    amount: event.amount || '0',
    name: event.assetName || event.details?.name,
    symbol: event.assetSymbol || event.details?.symbol,
    decimals: event.assetDecimals ?? event.details?.decimals,
    fee: event.fee || '0',
    maxFee: event.fee || '0',
    hash: event.extrinsicHash || '',
    blockHash: event.blockHash,
    blockNumber: event.blockNumber,
    status: 'finalized',
    timestamp: Date.parse(event.timestamp)
  };
}

export async function getAssetHistory(accountId: string, direction?: HistoryDirection, cursor?: string): Promise<AssetHistoryPage> {
  void reconcilePendingAssets();
  const local = (await readHistory()).filter((entry) => entry.accountId === accountId);
  const params = new URLSearchParams({ limit: '30' });
  if (direction && cursor) params.set(direction, cursor);
  try {
    const address = encodeAddress(ADDRESS_HRP, accountId);
    const page = validateAssetHistoryPage(await explorerRequest(`/accounts/${address}/asset-activity?${params}`));
    const events = (page.assetEvents as any[]).map((event: any) => mapExplorerEvent(event, accountId));
    // A failed transaction has no event of its own; the one that created the token does not hide that its details failed.
    const localOnly = local.filter((entry) => entry.status === 'pending' || entry.status === 'metadataRequired'
      || !events.some((event) => event.hash === entry.hash || (entry.status !== 'failed' && event.hash === entry.createHash)));
    return {
      assetEvents: direction ? events : [...events, ...localOnly].sort((a, b) => b.timestamp - a.timestamp),
      nextCursor: page.nextCursor,
      previousCursor: page.previousCursor,
      hasOlder: page.hasOlder,
      hasNewer: page.hasNewer,
      source: 'explorer'
    };
  } catch {
    return { assetEvents: local.sort((a, b) => b.timestamp - a.timestamp), nextCursor: null, previousCursor: null, hasOlder: false, hasNewer: false, source: 'local' };
  }
}

export async function deleteAssetHistoryForAccount(accountId: string): Promise<void> {
  await changeHistory((history) => history.filter((entry) => entry.accountId !== accountId));
}

setInterval(() => { void reconcilePendingAssets(); }, 15_000);
