import Keyring from '@polkadot/keyring';
import type { ApiPromise } from '@polkadot/api';
import type { RuntimeDispatchInfo } from '@polkadot/types/interfaces';
import type { EventRecord } from '@polkadot/types/interfaces';
import type { Vec } from '@polkadot/types-codec';
import { u8aToHex } from '@polkadot/util';
import { waitReady } from '@polkadot/wasm-crypto';
import { decodeAddress, encodeAddress } from '../lib/mfc-address.js';
import type { AssetBalances, AssetHistoryEntry, AssetHistoryPage, AssetOperation, AssetOperationInput, AssetPreview, AssetResult, CommunityAsset, HistoryDirection, TransferStatus } from '../shared/chain';
import { getAccountById } from './accounts';
import { getApi, getBalance } from './chain';
import { readSecret } from './vault';
import { acquireAccountLock, hasPendingTransaction, isAccountActive } from './transaction-lock';
import { validateAssetBalances, validateAssetHistoryPage } from './explorer-validation';
import { reconciliationExpired, reconciliationScanUntil } from './reconcile';
import { normalizeAssetHistory } from './asset-history';
import { assertCreatePreviewMatches } from './asset-confirmation';
import { ADDRESS_HRP, assertWalletNetwork, NETWORK_LABEL, networkStorageKey, WALLET_NETWORK } from '../shared/network';

const EXPLORER_URL = process.env.MFCOIN_EXPLORER_URL || 'https://mf.life/api/explorer';
const HISTORY_KEY = networkStorageKey('mfcoin.assets.history.v1');
const MORTALITY_BLOCKS = 64;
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

async function readHistory(): Promise<AssetHistoryEntry[]> {
  const history = (await storageGet<AssetHistoryEntry[]>(HISTORY_KEY)) || [];
  return normalizeAssetHistory(history);
}

async function upsertHistory(entry: AssetHistoryEntry): Promise<void> {
  const history = await readHistory();
  const index = history.findIndex((candidate) => candidate.id === entry.id);
  if (index >= 0 && history[index]!.status !== 'pending' && entry.status === 'pending'
    && history[index]!.stage === entry.stage && history[index]!.hash === entry.hash) return;
  if (index >= 0) history[index] = entry;
  else history.unshift(entry);
  history.sort((a, b) => b.timestamp - a.timestamp);
  await storageSet({ [HISTORY_KEY]: history.slice(0, 100) });
}

function parseAssetId(value: string | undefined): number {
  if (!value || !/^\d{1,10}$/.test(value)) throw new Error('ID актива должен быть целым числом');
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id < 1 || id > 4_294_967_295) throw new Error('ID актива вне поддерживаемого диапазона');
  return id;
}

export function parseAssetAmount(value: string, decimals: number): bigint {
  const normalized = value.trim();
  const pattern = decimals ? new RegExp(`^\\d+(?:\\.\\d{1,${decimals}})?$`) : /^\d+$/;
  if (!pattern.test(normalized)) throw new Error(`Amount must have at most ${decimals} decimal places`);
  const [whole = '0', fraction = ''] = normalized.split('.');
  const amount = BigInt(whole) * (10n ** BigInt(decimals)) + BigInt(fraction.padEnd(decimals, '0') || '0');
  if (amount <= 0n) throw new Error('Сумма должна быть больше нуля');
  if (amount > MAX_U128) throw new Error('Сумма превышает допустимый диапазон баланса актива');
  return amount;
}

function metadataText(value: string | undefined, label: string, maximum: number): string {
  const text = value?.trim() || '';
  const length = new TextEncoder().encode(text).length;
  if (!length || length > maximum) throw new Error(`${label} must contain between 1 and ${maximum} UTF-8 bytes`);
  return text;
}

function assertSupported(api: ApiPromise): void {
  if (!(api.tx.assets as any)?.create || !(api.query.assets as any)?.nextAssetId) throw new Error('Этот runtime пока не поддерживает community-активы');
}

async function assetMetadata(api: ApiPromise, assetId: number): Promise<{ name: string; symbol: string; decimals: number; issuer: string; admin: string; supply: bigint; isSufficient: boolean; balance?: bigint }> {
  assertSupported(api);
  const [details, metadata] = await Promise.all([
    (api.query.assets as any).asset!(assetId),
    (api.query.assets as any).metadata!(assetId)
  ]);
  if (details.isNone) throw new Error('Актив не существует');
  const asset = details.unwrap();
  return {
    name: metadata.name.toUtf8(),
    symbol: metadata.symbol.toUtf8(),
    decimals: metadata.decimals.toNumber(),
    issuer: asset.issuer.toHex(),
    admin: asset.admin.toHex(),
    supply: BigInt(asset.supply.toString()),
    isSufficient: asset.isSufficient.isTrue
  };
}

async function nativePreview(sender: string, fee: bigint, deposit = 0n): Promise<{ nativeTotal: string; remaining: string }> {
  const balance = await getBalance(sender);
  const free = BigInt(balance.free);
  const nativeTotal = fee + deposit;
  const remaining = free - nativeTotal;
  if (remaining < BigInt(balance.existentialDeposit)) throw new Error('Недостаточно MFC для комиссии, депозитов и экзистенциального депозита');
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
    if (!Number.isInteger(input.decimals) || input.decimals! < 0 || input.decimals! > 18) throw new Error('Десятичных знаков должно быть целое число от 0 до 18');
    const decimals = input.decimals!;
    const nextId = await (api.query.assets as any).nextAssetId!();
    if (!nextId.isSome) throw new Error('Автоматические ID активов не инициализированы');
    const assetId = nextId.unwrap().toNumber();
    if (assetId < 1) throw new Error('Некорректный следующий ID актива');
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
    if (!setProjectMetadata) throw new Error('Метаданные проекта в блокчейне требуют runtime 118');
    const logoMime = input.logoMime || '';
    const logoData = bytesFromBase64(input.logoData || '');
    const website = input.website || '';
    const xHandle = input.xHandle || '';
    if (logoMime !== 'image/png' && logoMime !== 'image/jpeg') throw new Error('Логотип должен быть PNG или JPEG');
    if (!logoData.length || logoData.length > 65_536) throw new Error('Логотип должен содержать от 1 до 65536 байт');
    if (website && !website.startsWith('https://')) throw new Error('Сайт проекта должен начинаться с https://');
    if (xHandle && (xHandle.length < 2 || !xHandle.startsWith('@'))) throw new Error('X-аккаунт должен начинаться с @');
    if (new TextEncoder().encode(website).length > 256 || new TextEncoder().encode(xHandle).length > 64) throw new Error('Ссылка проекта слишком длинная');
    if (metadata.issuer !== sender) throw new Error('Задать метаданные проекта может только эмиттер');
    const extrinsic = setProjectMetadata(assetId, new TextEncoder().encode(logoMime), logoData, new TextEncoder().encode(website), new TextEncoder().encode(xHandle));
    const fee = await paymentFee(extrinsic, sender);
    const native = await nativePreview(sender, fee);
    return { operation: 'projectMetadata', assetId, amount: '0', fee: fee.toString(), ...native, name: metadata.name, symbol: metadata.symbol, decimals: metadata.decimals, logoMime, logoData: input.logoData, website, xHandle };
  }
  if (input.operation === 'lockMint') {
    if (metadata.issuer !== sender) throw new Error('Заблокировать дополнительный выпуск может только эмиттер');
    const zero = new Uint8Array(32);
    const extrinsic = (api.tx.assets as any).setTeam!(assetId, zero, sender, sender);
    const fee = await paymentFee(extrinsic, sender);
    const native = await nativePreview(sender, fee);
    return { operation: 'lockMint', assetId, amount: '0', fee: fee.toString(), ...native, name: metadata.name, symbol: metadata.symbol, decimals: metadata.decimals };
  }
  if (input.operation === 'destroy') {
    if (metadata.issuer !== sender) throw new Error('Уничтожить актив может только его эмиттер');
    if (metadata.supply !== 0n) throw new Error('Сожгите весь оставшийся запас перед полным удалением');
    const extrinsic = (api.tx.assets as any).clearMetadata!(assetId);
    const fee = await paymentFee(extrinsic, sender);
    const native = await nativePreview(sender, fee);
    return { operation: 'destroy', assetId, amount: '0', fee: fee.toString(), ...native, name: metadata.name, symbol: metadata.symbol, decimals: metadata.decimals };
  }
  const amount = parseAssetAmount(input.amount || '', metadata.decimals);
  if (input.operation === 'burn') {
    const [account, plan] = await Promise.all([
      (api.query.assets as any).account!(assetId, sender),
      zeroTransferPlan(api, assetId, amount, sender)
    ]);
    const balance = account.isSome ? BigInt(account.unwrap().balance.toString()) : 0n;
    if (balance < amount) throw new Error('Недостаточно баланса актива');
    const native = await nativePreview(sender, plan.fee, plan.deposit);
    return { operation: 'burn', assetId, amount: amount.toString(), fee: plan.fee.toString(), ...native, name: metadata.name, symbol: metadata.symbol, decimals: metadata.decimals, recipient: ZERO_ACCOUNT, zeroTouchRequired: plan.zeroTouchRequired };
  }
  if (input.operation === 'mint') {
    if (metadata.issuer !== sender) throw new Error('Выпускать может только эмиттер');
    if (metadata.supply + amount > MAX_U128) throw new Error('Выпуск превышает допустимый диапазон запаса актива');
    const extrinsic = (api.tx.assets as any).mint!(assetId, sender, amount);
    const fee = await paymentFee(extrinsic, sender);
    const native = await nativePreview(sender, fee);
    return { operation: 'mint', assetId, amount: amount.toString(), fee: fee.toString(), ...native, name: metadata.name, symbol: metadata.symbol, decimals: metadata.decimals };
  }

  if (input.operation !== 'transfer') throw new Error('Неподдерживаемая операция с активом');
  const decoded = decodeAddress(input.recipient || '');
  if (decoded.network !== WALLET_NETWORK) throw new Error(`Recipient address is not a ${NETWORK_LABEL} address`);
  const [account, extrinsic, recipientAsset, recipientSystem] = await Promise.all([
    (api.query.assets as any).account!(assetId, sender),
    (api.tx.assets as any).transfer!(assetId, decoded.accountId, amount),
    (api.query.assets as any).account!(assetId, decoded.accountId),
    (api.query.system as any).account!(decoded.accountId)
  ]);
  if (!metadata.isSufficient && recipientAsset.isNone && recipientSystem.providers.toNumber() === 0) {
    throw new Error('Получатель не может принять этот актив: у аккаунта нет базового баланса. Используйте пополненный аккаунт получателя или выберите «Сжигание»');
  }
  const balance = account.isSome ? BigInt(account.unwrap().balance.toString()) : 0n;
  if (balance < amount) throw new Error('Недостаточно баланса актива');
  const fee = await paymentFee(extrinsic, sender);
  const native = await nativePreview(sender, fee);
  return { operation: 'transfer', assetId, amount: amount.toString(), fee: fee.toString(), ...native, name: metadata.name, symbol: metadata.symbol, decimals: metadata.decimals, recipient: decoded.accountId };
}

async function signingPair(accountId: string) {
  const account = await getAccountById(accountId);
  if (!account) throw new Error('Аккаунт не найден');
  if (account.kind === 'watchOnly') throw new Error('Watch-only аккаунты не могут подписывать');
  assertWalletNetwork(account.network);
  const secret = await readSecret(account.id, account.accountId);
  await waitReady();
  const pair = new Keyring({ ss58Format: 42, type: 'sr25519' }).addFromUri(secret);
  if (u8aToHex(pair.publicKey) !== account.accountId) throw new Error('Расшифрованный ключ не совпадает с выбранным аккаунтом');
  return { account, pair };
}

function dispatchErrorText(api: ApiPromise, error: { isModule: boolean; asModule: unknown; toString(): string }): string {
  if (error.isModule) {
    const meta = api.registry.findMetaError(error.asModule as Parameters<ApiPromise['registry']['findMetaError']>[0]);
    return `${meta.section}.${meta.name}`;
  }
  return error.toString();
}

interface StageOutcome {
  status: TransferStatus;
  blockHash: string | null;
  blockNumber?: number;
  fee: string;
  error?: string;
}

async function sendStage(api: ApiPromise, extrinsic: any, entry: AssetHistoryEntry, estimatedFee: bigint, previousFee = 0n): Promise<StageOutcome> {
  await upsertHistory({ ...entry, fee: (previousFee + estimatedFee).toString() });
  const outcome = await new Promise<StageOutcome>((resolve) => {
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
        finish({ status: 'dropped', blockHash: null, fee: estimatedFee.toString(), error: `Transaction submission failed: ${submission.status.type}` });
        return;
      }
      if (!submission.isFinalized) return;
      const blockHash = submission.status.asFinalized.toHex();
      if (submission.dispatchError) {
        finish({ status: 'failed', blockHash, fee: estimatedFee.toString(), error: dispatchErrorText(api, submission.dispatchError) });
        return;
      }
      if (!submission.events.some(({ event }: any) => api.events.system!.ExtrinsicSuccess!.is(event))) {
        finish({ status: 'failed', blockHash, fee: estimatedFee.toString(), error: 'Финализированная транзакция не содержит события успеха' });
        return;
      }
      const feeEvent = submission.events.find(({ event }: any) => api.events.transactionPayment!.TransactionFeePaid!.is(event));
      finish({ status: 'finalized', blockHash, fee: feeEvent?.event.data[1]?.toString() || estimatedFee.toString() });
    }).then((stop: () => void) => {
      unsubscribe = stop;
      if (settled) stop();
    }).catch((error: unknown) => finish({ status: 'pending', blockHash: null, fee: estimatedFee.toString(), error: error instanceof Error ? error.message : 'Transaction status is temporarily unavailable' }));
  });
  const fee = (previousFee + BigInt(outcome.fee)).toString();
  let blockNumber: number | undefined;
  if (outcome.blockHash) blockNumber = (await api.rpc.chain.getHeader(outcome.blockHash)).number.toNumber();
  const finalEntry = { ...entry, ...outcome, fee, blockNumber, lastCheckedNumber: blockNumber ?? entry.lastCheckedNumber };
  await upsertHistory(finalEntry);
  return { ...outcome, fee, blockNumber };
}

async function signStage(api: ApiPromise, pair: ReturnType<Keyring['addFromUri']>, extrinsic: any, entry: AssetHistoryEntry, estimatedFee: bigint, previousFee = 0n): Promise<StageOutcome> {
  const signingHash = await api.rpc.chain.getBlockHash();
  const signingHeader = await api.rpc.chain.getHeader(signingHash);
  const signingNumber = signingHeader.number.toNumber();
  const signed = await extrinsic.signAsync(pair, { blockHash: signingHash, era: MORTALITY_BLOCKS });
  const stageEntry = {
    ...entry,
    hash: signed.hash.toHex(),
    createHash: entry.operation === 'create' && entry.stage === 'create' ? signed.hash.toHex() : entry.createHash,
    status: 'pending' as const,
    expiresAfter: signingNumber + MORTALITY_BLOCKS,
    lastCheckedNumber: signingNumber - 1
  };
  return sendStage(api, signed, stageEntry, estimatedFee, previousFee);
}

async function submitMetadata(api: ApiPromise, entry: AssetHistoryEntry): Promise<StageOutcome> {
  const { account, pair } = await signingPair(entry.walletId || entry.accountId);
  const name = metadataText(entry.name, 'Asset name', 64);
  const symbol = metadataText(entry.symbol, 'Asset symbol', 16);
  const decimals = entry.decimals!;
  const extrinsic = (api.tx.assets as any).setMetadata!(entry.assetId, name, symbol, decimals);
  const fee = await paymentFee(extrinsic, account.accountId);
  const remainingFee = BigInt(entry.maxFee) - BigInt(entry.fee);
  if (remainingFee < 0n || fee > remainingFee) throw new Error('Комиссия за метаданные выросла после расчёта; актив существует без метаданных');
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
  }, fee, BigInt(entry.fee));
}

async function submitAssetOperationUnlocked(accountId: string, input: AssetOperationInput, maxFee: string, confirmedPreview?: AssetPreview): Promise<AssetResult> {
  if (!/^\d+$/.test(maxFee)) throw new Error('Требуется корректный максимальный предел комиссии');
  const { account, pair } = await signingPair(accountId);
  const preview = await previewAssetOperation(account.accountId, input);
  assertCreatePreviewMatches(confirmedPreview, preview);
  if (BigInt(preview.fee) > BigInt(maxFee)) throw new Error('Комиссия выросла после расчёта; проверьте новую комиссию перед подписью');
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
    const createOutcome = await signStage(api, pair, create, base, createFee);
    const current = (await readHistory()).find((entry) => entry.id === id)!;
    if (createOutcome.status !== 'finalized') return { operation: 'create', assetId: preview.assetId, historyId: id, hash: current.hash, blockHash: createOutcome.blockHash, status: createOutcome.status, fee: createOutcome.fee, error: createOutcome.error, stage: 'create' };
    return { operation: 'create', assetId: preview.assetId, historyId: id, hash: current.hash, blockHash: createOutcome.blockHash, status: 'metadataRequired', fee: createOutcome.fee, stage: 'create' };
  }
  if (preview.operation === 'burn') {
    const plan = await zeroTransferPlan(api, preview.assetId, BigInt(preview.amount), account.accountId);
    if (plan.zeroTouchRequired) {
      const touchOutcome = await signStage(api, pair, plan.touch, base, plan.touchFee);
      if (touchOutcome.status !== 'finalized') return { operation: 'burn', assetId: preview.assetId, hash: (await readHistory()).find((entry) => entry.id === id)!.hash, blockHash: touchOutcome.blockHash, status: touchOutcome.status, fee: touchOutcome.fee, error: touchOutcome.error, stage: 'operation' };
      const outcome = await signStage(api, pair, plan.transfer, base, plan.transferFee, BigInt(touchOutcome.fee));
      return { operation: 'burn', assetId: preview.assetId, hash: (await readHistory()).find((entry) => entry.id === id)!.hash, blockHash: outcome.blockHash, status: outcome.status, fee: outcome.fee, error: outcome.error, stage: 'operation' };
    }
    const outcome = await signStage(api, pair, plan.transfer, base, plan.transferFee);
    return { operation: 'burn', assetId: preview.assetId, hash: (await readHistory()).find((entry) => entry.id === id)!.hash, blockHash: outcome.blockHash, status: outcome.status, fee: outcome.fee, error: outcome.error, stage: 'operation' };
  }
  const extrinsic = preview.operation === 'mint'
    ? (api.tx.assets as any).mint!(preview.assetId, account.accountId, BigInt(preview.amount))
    : preview.operation === 'destroy'
        ? (api.tx.assets as any).clearMetadata!(preview.assetId)
        : preview.operation === 'lockMint'
          ? (api.tx.assets as any).setTeam!(preview.assetId, new Uint8Array(32), account.accountId, account.accountId)
          : preview.operation === 'projectMetadata'
            ? (api.tx as any).mfcAssetsMeta.setProjectMetadata!(preview.assetId, new TextEncoder().encode(preview.logoMime), bytesFromBase64(preview.logoData!), new TextEncoder().encode(preview.website || ''), new TextEncoder().encode(preview.xHandle || ''))
            : (api.tx.assets as any).transfer!(preview.assetId, preview.recipient!, BigInt(preview.amount));
  const outcome = await signStage(api, pair, extrinsic, base, BigInt(preview.fee));
  return { operation: preview.operation, assetId: preview.assetId, hash: (await readHistory()).find((entry) => entry.id === id)!.hash, blockHash: outcome.blockHash, status: outcome.status, fee: outcome.fee, error: outcome.error, stage: 'operation' };
}

export async function submitAssetOperation(accountId: string, input: AssetOperationInput, maxFee: string, confirmedPreview?: AssetPreview): Promise<AssetResult> {
  const release = acquireAccountLock(accountId);
  try {
    const account = await getAccountById(accountId);
    if (!account) throw new Error('Аккаунт не найден');
    if (await hasPendingTransaction(accountId, account.accountId)) throw new Error('Для этого аккаунта уже есть незавершённая транзакция с активом');
    return await submitAssetOperationUnlocked(accountId, input, maxFee, confirmedPreview);
  } finally {
    release();
  }
}

async function metadataEntry(accountId: string, historyId: string): Promise<AssetHistoryEntry> {
  const entry = (await readHistory()).find((candidate) => candidate.id === historyId && candidate.walletId === accountId);
  if (!entry || entry.status !== 'metadataRequired') throw new Error('Метаданные актива не ожидают подтверждения');
  return entry;
}

export async function previewPendingMetadata(accountId: string, historyId: string): Promise<AssetPreview> {
  const entry = await metadataEntry(accountId, historyId);
  const account = await getAccountById(accountId);
  if (!account) throw new Error('Аккаунт не найден');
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

export async function submitPendingMetadata(accountId: string, historyId: string, maxFee: string): Promise<AssetResult> {
  const release = acquireAccountLock(accountId);
  try {
    if (!/^\d+$/.test(maxFee)) throw new Error('Требуется корректный максимальный предел комиссии');
    const account = await getAccountById(accountId);
    if (!account) throw new Error('Аккаунт не найден');
    if (await hasPendingTransaction(accountId, account.accountId)) throw new Error('Для этого аккаунта уже есть незавершённая транзакция');
    const entry = await metadataEntry(accountId, historyId);
    const api = await getApi();
    const outcome = await submitMetadata(api, { ...entry, maxFee });
    const final = (await readHistory()).find((candidate) => candidate.id === historyId)!;
    return { operation: 'create', assetId: entry.assetId, hash: final.hash, blockHash: outcome.blockHash, status: outcome.status, fee: outcome.fee, error: outcome.error, stage: 'metadata' };
  } finally {
    release();
  }
}

async function reconcileEntry(api: ApiPromise, entry: AssetHistoryEntry): Promise<void> {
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
      const actualFee = feeEvent?.event.data[1]?.toString() || entry.fee;
      const combinedFee = (BigInt(entry.previousFee || '0') + BigInt(actualFee)).toString();
      const status: AssetHistoryEntry['status'] = failed ? 'failed' : entry.operation === 'create' && entry.stage === 'create' ? 'metadataRequired' : 'finalized';
      const updated = { ...entry, blockHash: blockHash.toHex(), blockNumber: number, status, fee: combinedFee, error: failed ? dispatchErrorText(api, failed.event.data[0] as never) : undefined, lastCheckedNumber: number };
      await upsertHistory(updated);
      return;
    }
    checked = number;
    if (checked % 8 === 0) await upsertHistory({ ...entry, lastCheckedNumber: checked });
  }
  const status: TransferStatus = reconciliationExpired(finalizedNumber, entry.expiresAfter) ? 'dropped' : 'pending';
  await upsertHistory({ ...entry, status, lastCheckedNumber: checked });
}

async function reconcilePending(): Promise<void> {
  if (reconciling) return;
  const pending = (await readHistory()).filter((entry) => entry.status === 'pending' && !isAccountActive(entry.walletId || entry.accountId));
  if (!pending.length) return;
  reconciling = true;
  try {
    const api = await getApi();
    for (const entry of pending) {
      try {
        await reconcileEntry(api, entry);
      } catch (error) {
        await upsertHistory({ ...entry, error: error instanceof Error ? error.message : 'Pending reconciliation is temporarily unavailable' });
      }
    }
  } catch {
    // RPC unavailable: retry on the next 15-second tick instead of raising an unhandled rejection.
  } finally {
    reconciling = false;
  }
}

async function explorerRequest(path: string): Promise<any> {
  const response = await fetch(`${EXPLORER_URL}${path}`, {
    headers: { Accept: 'application/json' },
    signal: (AbortSignal as unknown as { timeout(milliseconds: number): AbortSignal }).timeout(10_000)
  });
  if (!response.ok) throw new Error('Данные актива из Explorer недоступны');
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
  void reconcilePending();
  const local = (await readHistory()).filter((entry) => entry.accountId === accountId);
  const params = new URLSearchParams({ limit: '30' });
  if (direction && cursor) params.set(direction, cursor);
  try {
    const address = encodeAddress(ADDRESS_HRP, accountId);
    const page = validateAssetHistoryPage(await explorerRequest(`/accounts/${address}/asset-activity?${params}`));
    const events = (page.assetEvents as any[]).map((event: any) => mapExplorerEvent(event, accountId));
    const localOnly = local.filter((entry) => entry.status === 'pending' || entry.status === 'metadataRequired' || !events.some((event) => event.hash === entry.hash || event.hash === entry.createHash));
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
  await storageSet({ [HISTORY_KEY]: (await readHistory()).filter((entry) => entry.accountId !== accountId) });
}

setInterval(() => { void reconcilePending(); }, 15_000);
