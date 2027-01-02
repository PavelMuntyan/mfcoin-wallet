import Keyring from '@polkadot/keyring';
import { u8aToHex, u8aWrapBytes } from '@polkadot/util';
import { waitReady } from '@polkadot/wasm-crypto';
import { accountProofMessage, parseSignatureRequest, PROOF_CHALLENGE_PATTERN, PROOF_PROFILE_PATTERN, type AccountProof, type AccountProofRequest, type ConnectedSite, type DappMethod, type DappPermission, type DappRequest, type PendingDappRequest } from '../shared/dapp';
import type { AssetOperationInput } from '../shared/chain';
import { parseDigitalAssetsRequest } from '../shared/digital-assets';
import { getAccountById, getState } from './accounts';
import { confirmPassword, isUnlocked, readSecret } from './vault';
import { assertDigitalAssetsNetwork, previewDigitalAssets, submitDigitalAssets } from './digital-assets';
import { previewSignature, signatureAccount, submitSignature } from './signature';
import { previewAssetOperation, previewPendingMetadata, submitAssetOperation, submitPendingMetadata } from './assets';
import { ADDRESS_HRP, EXPLORER_API_URL, EXPLORER_WEB_URL, GENESIS_HASH, networkStorageKey, WALLET_NETWORK } from '../shared/network';

const PERMISSIONS_KEY = networkStorageKey('mfcoin.dapp.permissions.v1');
const ALLOWED_ORIGINS = new Set(['https://mf.life']);
// D-13: only the MF Life pages that use the wallet get the provider (the manifest injects it only there too).
// This reduces exposure; it is not a boundary between pages of one origin. What protects the user is the wallet's own
// confirmation and the password for every signature.
const DAPP_PATH_PREFIXES = ['/account/', '/tokens/'];
const METHODS = new Set<DappMethod>(['mfc_getNetwork', 'mfc_requestAccounts', 'mfc_getAccounts', 'mfc_disconnect', 'mfc_previewTokenOperation', 'mfc_submitTokenOperation', 'mfc_submitTokenMetadata', 'mfc_proveAccounts', 'mfc_requestSignatureCertificate', 'mfc_signDocument', 'mfc_previewDigitalAssets', 'mfc_submitDigitalAssets']);
// Digital Assets exist on the Main Net only: a test build does not offer these methods and refuses them.
const DIGITAL_ASSET_METHODS = new Set<DappMethod>(['mfc_previewDigitalAssets', 'mfc_submitDigitalAssets']);
const OFFERED_METHODS = [...METHODS].filter(method => WALLET_NETWORK === 'mainnet' || !DIGITAL_ASSET_METHODS.has(method));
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

/** Counts disconnections: a request that was being prepared meanwhile must not open any more. */
let disconnects = 0;
const DISCONNECTED = 'This site was disconnected in MFCoin Wallet';

/** By the site itself or in Settings: the permission is gone and nothing this site asked for can be signed any more. */
export async function disconnectSite(origin: string): Promise<true> {
  assertOrigin(origin);
  await removePermission(origin);
  disconnects += 1;
  for (const request of [...pending.values()]) {
    if (request.origin !== origin) continue;
    clearPending(request.id);
    request.reject?.(new Error(DISCONNECTED));
  }
  return true;
}

export async function getConnectedSite(): Promise<ConnectedSite | null> {
  const permission = (await readPermissions()).find(candidate => ALLOWED_ORIGINS.has(candidate.origin) && candidate.network === WALLET_NETWORK);
  const account = permission && await getAccountById(permission.accountId);
  return permission && account ? { origin: permission.origin, accountName: account.name } : null;
}

function assertOrigin(origin: string): void {
  if (!ALLOWED_ORIGINS.has(origin)) throw new Error('This site is not allowed to use the MFC wallet provider');
}

async function currentAccount() {
  const state = await getState();
  const account = state.accounts.find(candidate => candidate.id === state.currentAccountId) || state.accounts[0];
  if (!account) throw new Error('Create a wallet account first');
  if (account.kind === 'watchOnly') throw new Error('A signing account is required');
  return account;
}

async function permittedAccount(origin: string) {
  assertOrigin(origin);
  if (!isUnlocked()) throw new Error('Unlock the wallet to continue');
  const permission = (await readPermissions()).find(candidate => candidate.origin === origin);
  if (!permission || permission.network !== WALLET_NETWORK) throw new Error('Connect this site in MFCoin Wallet first');
  const account = await getAccountById(permission.accountId);
  if (!account) {
    await removePermission(origin);
    throw new Error('The connected account no longer exists');
  }
  if (account.kind === 'watchOnly') throw new Error('The connected account cannot sign');
  return account;
}

function publicAccount(account: Awaited<ReturnType<typeof currentAccount>>) {
  return { id: account.id, accountId: account.accountId, address: account.address, name: account.name, kind: account.kind, network: account.network, createdAt: account.createdAt };
}

/** How long a confirmation waits. A batch of up to 20 Digital Assets takes longer to check */
export function approvalTimeoutMs(kind: PendingDappRequest['kind']): number {
  return kind === 'digital' ? 300_000 : 120_000;
}

/** Chrome stops an extension worker that looks idle, and the waiting request is lost with it (measured: no answer after
 * 400 s without this, an answer with it). Any extension API call counts as activity. */
const KEEP_ALIVE_MS = 20_000;

function openPending(request: PendingDappRequest, since: number): Promise<unknown> {
  if (since !== disconnects) throw new Error(DISCONNECTED);
  if (pending.size > 0) throw new Error('Another wallet confirmation is already pending');
  pending.set(request.id, request);
  const keepAlive = setInterval(() => { void chrome.runtime.getPlatformInfo?.(); }, KEEP_ALIVE_MS);
  return new Promise<unknown>((resolve, reject) => {
    const route = request.kind;
    const path = `sidepanel.html#/dapp/${route}/${request.id}`;
    const current = pending.get(request.id)!;
    current.resolve = resolve;
    current.reject = reject;
    pendingTimeouts.set(request.id, setTimeout(() => {
      if (pending.get(request.id) !== current) return;
      clearPending(request.id);
      reject(new Error('Confirmation request expired'));
    }, approvalTimeoutMs(request.kind)));
    const showConfirmation = async () => {
      const response = await chrome.runtime.sendMessage({ type: 'wallet.openDapp', path }).catch(() => undefined);
      if (response?.navigated === true) return;
      if (!chrome.sidePanel?.open) throw new Error('Side panel is unavailable');
      const window = await chrome.windows.getCurrent();
      if (window.id === undefined) throw new Error('Current browser window is unavailable');
      await chrome.sidePanel.open({ windowId: window.id, path } as chrome.sidePanel.OpenOptions & { path: string });
    };
    void showConfirmation().catch(() => {
      if (pending.get(request.id) !== current) return;
      clearPending(request.id);
      reject(new Error('Open the MFCoin Wallet side panel and retry the request'));
    });
  }).finally(() => clearInterval(keepAlive));
}

export async function getPendingDappRequest(id: string): Promise<PendingDappRequest> {
  const request = pending.get(id);
  if (!request) throw new Error('Confirmation request expired or was already handled');
  const { resolve: _resolve, reject: _reject, ...publicRequest } = request;
  return publicRequest;
}

/** On the dApp path too: a request that signs a transaction (token operation, metadata, document signature, certificate fee,
 * Digital Assets records)
 * needs the password or biometrics, as in the wallet itself. Connecting and the account proof move nothing and stay one click. */
export function needsSigningConfirmation(kind: PendingDappRequest['kind']): boolean {
  return kind === 'sign' || kind === 'signature' || kind === 'digital';
}

export async function resolveDappRequest(id: string, approved: boolean, accountId?: string, accountIds?: string[], password?: string): Promise<unknown> {
  const request = pending.get(id);
  if (!request) throw new Error('Confirmation request expired or was already handled');
  // Checked before the request is taken: a wrong password leaves it open, so the user can try again (attempts are throttled, D-12).
  if (approved && needsSigningConfirmation(request.kind)) await confirmPassword(password);
  // The check takes a moment: the request may have expired or been answered in another view meanwhile, and the site was told so.
  if (pending.get(id) !== request) throw new Error('Confirmation request expired or was already handled');
  clearPending(id);
  try {
    if (!approved) throw new Error('User rejected the request');
    if (request.kind === 'prove') {
      // D-07: only the accounts the user ticked, and only ones that were offered.
      const offered = new Set((request.accounts || []).map(account => account.id));
      const chosen = (accountIds ?? [...offered]).filter(candidate => offered.has(candidate));
      if (!chosen.length) throw new Error('Choose at least one account to link');
      const result = await proveAccounts(request.origin, request.proof!, chosen);
      request.resolve?.(result);
      return result;
    }
    if (request.kind === 'signature') {
      const result = await submitSignature(request.signature!, request.signaturePreview!.fee, request.signaturePreview!.treasury);
      request.resolve?.(result);
      return result;
    }
    if (request.kind === 'digital') {
      const result = await submitDigitalAssets(request.digitalAssets!, request.digitalAssetsPreview!.fee);
      request.resolve?.(result);
      return result;
    }
    if (request.kind === 'connect') {
      const account = accountId ? await getAccountById(accountId) : request.account;
      if (!account || account.kind === 'watchOnly') throw new Error('A signing account is required');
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

function proofRequest(params: unknown): AccountProofRequest {
  const { profile, challenge } = (params || {}) as Partial<AccountProofRequest>;
  if (typeof profile !== 'string' || !PROOF_PROFILE_PATTERN.test(profile)) throw new Error('Invalid profile identifier');
  if (typeof challenge !== 'string' || !PROOF_CHALLENGE_PATTERN.test(challenge)) throw new Error('Invalid challenge');
  return { profile, challenge };
}

async function signingAccounts() {
  const accounts = (await getState()).accounts.filter(account => account.kind !== 'watchOnly');
  if (!accounts.length) throw new Error('This wallet has no signing accounts');
  return accounts;
}

/** Signs the fixed proof text with every account the user approved; never an arbitrary message. */
async function proveAccounts(origin: string, proof: AccountProofRequest, ids: string[]): Promise<AccountProof[]> {
  assertOrigin(origin);
  // Right after a restart of the background nothing else has loaded it yet.
  await waitReady();
  const result: AccountProof[] = [];
  for (const id of ids) {
    const account = await getAccountById(id);
    if (!account || account.kind === 'watchOnly') continue;
    const pair = new Keyring({ ss58Format: 42, type: 'sr25519' }).addFromUri(await readSecret(account.id, account.accountId));
    if (u8aToHex(pair.publicKey) !== account.accountId) throw new Error('Decrypted key does not match the account');
    const message = accountProofMessage(origin, WALLET_NETWORK, proof, account.address);
    result.push({ address: account.address, accountId: account.accountId, signature: u8aToHex(pair.sign(u8aWrapBytes(message))) });
  }
  return result;
}

export async function handleDappRequest(request: DappRequest, senderUrl?: string): Promise<unknown> {
  assertOrigin(request.origin);
  if (!senderUrl || new URL(senderUrl).origin !== request.origin) throw new Error('Provider origin mismatch');
  if (!DAPP_PATH_PREFIXES.some(prefix => new URL(senderUrl).pathname.startsWith(prefix))) throw new Error('This page is not allowed to use the MFC wallet provider');
  if (!METHODS.has(request.method)) throw new Error('Unsupported provider method');
  if (request.method === 'mfc_getNetwork') return { network: WALLET_NETWORK, hrp: ADDRESS_HRP, genesisHash: GENESIS_HASH, explorerApiUrl: EXPLORER_API_URL, explorerWebUrl: EXPLORER_WEB_URL, methods: OFFERED_METHODS, assetOperations: ['create', 'transfer', 'mint', 'burn', 'destroy', 'lockMint', 'freeze', 'thaw'], createSignsMetadata: true };
  if (request.method === 'mfc_getAccounts') {
    if (!isUnlocked()) return [];
    const permission = (await readPermissions()).find(candidate => candidate.origin === request.origin);
    if (!permission) return [];
    const account = await permittedAccount(request.origin);
    return [publicAccount(account)];
  }
  if (request.method === 'mfc_disconnect') {
    return disconnectSite(request.origin);
  }
  const since = disconnects;
  if (request.method === 'mfc_proveAccounts') {
    const proof = proofRequest(request.params);
    const accounts = (await signingAccounts()).map(publicAccount);
    return openPending({ id: crypto.randomUUID(), kind: 'prove', origin: request.origin, account: accounts[0]!, accounts, proof }, since);
  }
  if (request.method === 'mfc_requestSignatureCertificate' || request.method === 'mfc_signDocument') {
    const signature = parseSignatureRequest(request.method === 'mfc_signDocument' ? 'document' : 'certificate', request.params);
    if (!isUnlocked()) throw new Error('Unlock the wallet to continue');
    // D-05: one message for every unusable address, so a site cannot probe which addresses this wallet holds.
    const account = publicAccount(await signatureAccount(signature.address).catch(() => { throw new Error('This wallet cannot sign for that address'); }));
    const signaturePreview = await previewSignature(signature);
    return openPending({ id: crypto.randomUUID(), kind: 'signature', origin: request.origin, account, signature, signaturePreview }, since);
  }
  if (request.method === 'mfc_requestAccounts') {
    if (await readPermissions().then(permissions => permissions.some(permission => permission.origin === request.origin))) return [publicAccount(await permittedAccount(request.origin))];
    const account = await currentAccount();
    return openPending({ id: crypto.randomUUID(), kind: 'connect', origin: request.origin, account }, since);
  }
  if (DIGITAL_ASSET_METHODS.has(request.method)) {
    assertDigitalAssetsNetwork();
    const digitalAssets = parseDigitalAssetsRequest(request.params);
    const connected = await permittedAccount(request.origin);
    // Only the account the user connected to this site; the message does not tell which other addresses the wallet holds.
    if (connected.address !== digitalAssets.address) throw new Error('This wallet cannot sign for that address');
    const digitalAssetsPreview = await previewDigitalAssets(digitalAssets);
    if (request.method === 'mfc_previewDigitalAssets') return digitalAssetsPreview;
    return openPending({ id: crypto.randomUUID(), kind: 'digital', origin: request.origin, account: publicAccount(connected), digitalAssets, digitalAssetsPreview }, since);
  }
  const account = await permittedAccount(request.origin);
  if (request.method === 'mfc_submitTokenMetadata') {
    const historyId = (request.params as { historyId?: string })?.historyId;
    if (!historyId) throw new Error('A metadata history ID is required');
    const preview = await previewPendingMetadata(account.id, historyId);
    return openPending({ id: crypto.randomUUID(), kind: 'sign', origin: request.origin, account, metadataId: historyId, preview }, since);
  }
  const input = request.params as AssetOperationInput;
  const preview = await previewAssetOperation(account.accountId, input);
  if (request.method === 'mfc_previewTokenOperation') return preview;
  return openPending({ id: crypto.randomUUID(), kind: 'sign', origin: request.origin, account, input, preview }, since);
}
