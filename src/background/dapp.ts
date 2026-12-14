import type { DappMethod, DappPermission, DappRequest, PendingDappRequest } from '../shared/dapp';
import type { AssetOperationInput } from '../shared/chain';
import { getAccountById, getState } from './accounts';
import { isUnlocked } from './vault';
import { previewAssetOperation, previewPendingMetadata, submitAssetOperation, submitPendingMetadata } from './assets';
import { ADDRESS_HRP, EXPLORER_API_URL, EXPLORER_WEB_URL, GENESIS_HASH, networkStorageKey, WALLET_NETWORK } from '../shared/network';

const PERMISSIONS_KEY = networkStorageKey('mfcoin.dapp.permissions.v1');
const ALLOWED_ORIGINS = new Set(['https://mf.life']);
const METHODS = new Set<DappMethod>(['mfc_getNetwork', 'mfc_requestAccounts', 'mfc_getAccounts', 'mfc_disconnect', 'mfc_previewTokenOperation', 'mfc_submitTokenOperation', 'mfc_submitTokenMetadata']);
const pending = new Map<string, PendingDappRequest>();
const pendingTimeouts = new Map<string, ReturnType<typeof setTimeout>>();

function clearPending(id: string): void {
  pending.delete(id);
  const timeout = pendingTimeouts.get(id);
  if (timeout) clearTimeout(timeout);
  pendingTimeouts.delete(id);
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

async function readPermissions(): Promise<DappPermission[]> {
  return (await storageGet<DappPermission[]>(PERMISSIONS_KEY)) || [];
}

async function savePermission(permission: DappPermission): Promise<void> {
  const permissions = (await readPermissions()).filter(candidate => candidate.origin !== permission.origin);
  permissions.push(permission);
  await storageSet({ [PERMISSIONS_KEY]: permissions });
}

async function removePermission(origin: string): Promise<void> {
  await storageSet({ [PERMISSIONS_KEY]: (await readPermissions()).filter(permission => permission.origin !== origin) });
}

function assertOrigin(origin: string): void {
  if (!ALLOWED_ORIGINS.has(origin)) throw new Error('Этому сайту запрещено использовать провайдер кошелька MFC');
}

async function currentAccount() {
  const state = await getState();
  const account = state.accounts.find(candidate => candidate.id === state.currentAccountId) || state.accounts[0];
  if (!account) throw new Error('Сначала создайте аккаунт кошелька');
  if (account.kind === 'watchOnly') throw new Error('Требуется подписывающий аккаунт');
  return account;
}

async function permittedAccount(origin: string) {
  assertOrigin(origin);
  if (!isUnlocked()) throw new Error('Разблокируйте кошелёк, чтобы продолжить');
  const permission = (await readPermissions()).find(candidate => candidate.origin === origin);
  if (!permission || permission.network !== WALLET_NETWORK) throw new Error('Сначала подключите этот сайт в MFCoin Wallet');
  const account = await getAccountById(permission.accountId);
  if (!account) {
    await removePermission(origin);
    throw new Error('Подключённый аккаунт больше не существует');
  }
  if (account.kind === 'watchOnly') throw new Error('Подключённый аккаунт не может подписывать');
  return account;
}

function publicAccount(account: Awaited<ReturnType<typeof currentAccount>>) {
  return { id: account.id, accountId: account.accountId, address: account.address, name: account.name, kind: account.kind, network: account.network, createdAt: account.createdAt };
}

function openPending(request: PendingDappRequest): Promise<unknown> {
  if (pending.size > 0) throw new Error('Другое подтверждение кошелька уже ожидает');
  pending.set(request.id, request);
  return new Promise((resolve, reject) => {
    const route = request.kind === 'connect' ? 'connect' : 'sign';
    const path = `sidepanel.html#/dapp/${route}/${request.id}`;
    const current = pending.get(request.id)!;
    current.resolve = resolve;
    current.reject = reject;
    pendingTimeouts.set(request.id, setTimeout(() => {
      if (pending.get(request.id) !== current) return;
      clearPending(request.id);
      reject(new Error('Confirmation request expired'));
    }, 120_000));
    const showConfirmation = async () => {
      const response = await chrome.runtime.sendMessage({ type: 'wallet.openDapp', path }).catch(() => undefined);
      if (response?.navigated === true) return;
      if (!chrome.sidePanel?.open) throw new Error('Боковая панель недоступна');
      const window = await chrome.windows.getCurrent();
      if (window.id === undefined) throw new Error('Текущее окно браузера недоступно');
      await chrome.sidePanel.open({ windowId: window.id, path } as chrome.sidePanel.OpenOptions & { path: string });
    };
    void showConfirmation().catch(() => {
      if (pending.get(request.id) !== current) return;
      clearPending(request.id);
      reject(new Error('Open the MFCoin Wallet side panel and retry the request'));
    });
  });
}

export async function getPendingDappRequest(id: string): Promise<PendingDappRequest> {
  const request = pending.get(id);
  if (!request) throw new Error('Запрос подтверждения истёк или уже был обработан');
  const { resolve: _resolve, reject: _reject, ...publicRequest } = request;
  return publicRequest;
}

export async function resolveDappRequest(id: string, approved: boolean, accountId?: string): Promise<unknown> {
  const request = pending.get(id);
  if (!request) throw new Error('Запрос подтверждения истёк или уже был обработан');
  clearPending(id);
  try {
    if (!approved) throw new Error('Запрос отклонён пользователем');
    if (request.kind === 'connect') {
      const account = accountId ? await getAccountById(accountId) : request.account;
      if (!account || account.kind === 'watchOnly') throw new Error('Требуется подписывающий аккаунт');
      await savePermission({ origin: request.origin, accountId: account.id, network: WALLET_NETWORK, createdAt: Date.now() });
      const result = [publicAccount(account)];
      request.resolve?.(result);
      return result;
    }
    const result = request.metadataId
      ? await submitPendingMetadata(request.account.id, request.metadataId, request.preview!.fee)
      : await submitAssetOperation(request.account.id, request.input!, request.preview!.fee, request.preview);
    request.resolve?.(result);
    return result;
  } catch (error) {
    request.reject?.(error instanceof Error ? error : new Error('Wallet request failed'));
    throw error;
  }
}

export async function handleDappRequest(request: DappRequest, senderUrl?: string): Promise<unknown> {
  assertOrigin(request.origin);
  if (!senderUrl || new URL(senderUrl).origin !== request.origin) throw new Error('Несовпадение источника провайдера');
  if (!METHODS.has(request.method)) throw new Error('Неподдерживаемый метод провайдера');
  if (request.method === 'mfc_getNetwork') return { network: WALLET_NETWORK, hrp: ADDRESS_HRP, genesisHash: GENESIS_HASH, explorerApiUrl: EXPLORER_API_URL, explorerWebUrl: EXPLORER_WEB_URL, methods: [...METHODS] };
  if (request.method === 'mfc_getAccounts') {
    if (!isUnlocked()) return [];
    const permission = (await readPermissions()).find(candidate => candidate.origin === request.origin);
    if (!permission) return [];
    const account = await permittedAccount(request.origin);
    return [publicAccount(account)];
  }
  if (request.method === 'mfc_disconnect') {
    await removePermission(request.origin);
    return true;
  }
  if (request.method === 'mfc_requestAccounts') {
    if (await readPermissions().then(permissions => permissions.some(permission => permission.origin === request.origin))) return [publicAccount(await permittedAccount(request.origin))];
    const account = await currentAccount();
    return openPending({ id: crypto.randomUUID(), kind: 'connect', origin: request.origin, account });
  }
  const account = await permittedAccount(request.origin);
  if (request.method === 'mfc_submitTokenMetadata') {
    const historyId = (request.params as { historyId?: string })?.historyId;
    if (!historyId) throw new Error('Требуется ID истории метаданных');
    const preview = await previewPendingMetadata(account.id, historyId);
    return openPending({ id: crypto.randomUUID(), kind: 'sign', origin: request.origin, account, metadataId: historyId, preview });
  }
  const input = request.params as AssetOperationInput;
  const preview = await previewAssetOperation(account.accountId, input);
  if (request.method === 'mfc_previewTokenOperation') return preview;
  return openPending({ id: crypto.randomUUID(), kind: 'sign', origin: request.origin, account, input, preview });
}
