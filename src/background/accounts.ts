import Keyring from '@polkadot/keyring';
import { waitReady } from '@polkadot/wasm-crypto';
import { mnemonicGenerate, mnemonicToMiniSecret, mnemonicValidate } from '@polkadot/util-crypto';
import { hexToU8a, u8aToHex } from '@polkadot/util';
import { encodeAddress, validateAddress } from '../lib/mfc-address.js';
import type { AccountKind, BackupChallenge, MfcNetwork, PublicAccount, WalletState } from '../shared/accounts';
import { ADDRESS_HRP, assertWalletNetwork, networkStorageKey, WALLET_NETWORK } from '../shared/network';
import { deleteSecret, hasVault, isUnlocked, readSecret, storeSecret, unlockVault } from './vault';

const ACCOUNTS_KEY = networkStorageKey('mfcoin.accounts.v1');
const CURRENT_KEY = networkStorageKey('mfcoin.currentAccount.v1');
let cryptoReady: Promise<unknown> | undefined;
let pendingCreation: (BackupChallenge & { name: string; accountId: string }) | undefined;
let pendingCreationTimer: ReturnType<typeof setTimeout> | undefined;

function waitForCrypto(): Promise<unknown> {
  cryptoReady ||= waitReady();
  return cryptoReady;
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

async function readAccounts(): Promise<PublicAccount[]> {
  const accounts = (await storageGet<PublicAccount[]>(ACCOUNTS_KEY)) || [];
  return accounts.filter((account) => account.network === WALLET_NETWORK);
}

export async function getAccountById(id: string): Promise<PublicAccount | undefined> {
  const accounts = await readAccounts();
  return accounts.find((account) => account.id === id);
}

async function saveAccounts(accounts: PublicAccount[], currentAccountId?: string): Promise<void> {
  await storageSet({ [ACCOUNTS_KEY]: accounts, [CURRENT_KEY]: currentAccountId });
}

function validateName(name: string, accounts: PublicAccount[]): string {
  const normalized = name.trim().replace(/\s+/g, ' ');
  if (!normalized || normalized.length > 32) throw new Error('Имя аккаунта должно содержать от 1 до 32 символов');
  if (/[\p{Cc}\p{Cf}]/u.test(normalized)) throw new Error('Имя аккаунта содержит недопустимые управляющие символы');
  if (accounts.some((account) => account.name.toLowerCase() === normalized.toLowerCase())) {
    throw new Error('Аккаунт с таким именем уже существует');
  }
  return normalized;
}

function assertUnique(accountId: string, accounts: PublicAccount[]): void {
  if (accounts.some((account) => account.accountId === accountId)) {
    throw new Error('Этот аккаунт уже есть в кошельке');
  }
}

async function persistAccount(id: string, name: string, kind: AccountKind, network: MfcNetwork, accountId: string, secret?: string): Promise<WalletState> {
  assertWalletNetwork(network);
  if (!isUnlocked()) throw new Error('Кошелёк заблокирован');
  const accounts = await readAccounts();
  const normalizedName = validateName(name, accounts);
  assertUnique(accountId, accounts);
  if (secret) await storeSecret(id, accountId, secret);

  const account: PublicAccount = {
    id,
    accountId,
    address: encodeAddress(ADDRESS_HRP, accountId),
    name: normalizedName,
    kind,
    network,
    createdAt: Date.now()
  };
  accounts.push(account);
  await saveAccounts(accounts, id);
  return getState();
}

function backupWordIndexes(): number[] {
  const indexes = new Set<number>();
  while (indexes.size < 3) indexes.add(crypto.getRandomValues(new Uint8Array(1))[0]! % 12);
  return [...indexes].sort((a, b) => a - b);
}

export function discardPendingCreation(): void {
  if (pendingCreationTimer) clearTimeout(pendingCreationTimer);
  pendingCreationTimer = undefined;
  pendingCreation = undefined;
}

export async function createAccount(name: string): Promise<{ state: WalletState; backup: BackupChallenge }> {
  if (!isUnlocked()) throw new Error('Кошелёк заблокирован');
  const accounts = await readAccounts();
  const normalizedName = validateName(name, accounts);
  await waitForCrypto();
  const mnemonic = mnemonicGenerate(12);
  const pair = new Keyring({ ss58Format: 42, type: 'sr25519' }).addFromUri(mnemonic);
  const accountId = u8aToHex(pair.publicKey);
  const backup: BackupChallenge = {
    creationId: crypto.randomUUID(),
    mnemonic,
    wordIndexes: backupWordIndexes()
  };
  if (pendingCreationTimer) clearTimeout(pendingCreationTimer);
  pendingCreation = { ...backup, name: normalizedName, accountId };
  pendingCreationTimer = setTimeout(discardPendingCreation, 5 * 60 * 1000);
  return { state: await getState(), backup };
}

export async function confirmBackup(creationId: string, words: string[]): Promise<WalletState> {
  const pending = pendingCreation;
  if (!pending || pending.creationId !== creationId) throw new Error('Срок подтверждения резервной копии истёк; создайте аккаунт заново');
  const expectedWords = pending.mnemonic.split(' ');
  const valid = pending.wordIndexes.every((wordIndex, index) => words[index]?.trim().toLowerCase() === expectedWords[wordIndex]);
  if (!valid) throw new Error('Слова резервной копии не совпадают');
  const state = await persistAccount(pending.creationId, pending.name, 'seed', WALLET_NETWORK, pending.accountId, pending.mnemonic);
  discardPendingCreation();
  return state;
}

export async function importSeed(name: string, mnemonic: string): Promise<WalletState> {
  await waitForCrypto();
  const normalized = mnemonic.trim().toLowerCase().replace(/\s+/g, ' ');
  if (!mnemonicValidate(normalized)) throw new Error('Некорректная сид-фраза');
  const pair = new Keyring({ ss58Format: 42, type: 'sr25519' }).addFromUri(normalized);
  return persistAccount(crypto.randomUUID(), name, 'seed', WALLET_NETWORK, u8aToHex(pair.publicKey), normalized);
}

export async function importPrivateKey(name: string, privateKey: string): Promise<WalletState> {
  await waitForCrypto();
  const normalized = privateKey.trim().startsWith('0x') ? privateKey.trim() : `0x${privateKey.trim()}`;
  if (!/^0x[0-9a-fA-F]{64}$/.test(normalized)) throw new Error('Приватный ключ должен содержать ровно 32 байта в шестнадцатеричном виде');
  const pair = new Keyring({ ss58Format: 42, type: 'sr25519' }).addFromSeed(hexToU8a(normalized));
  return persistAccount(crypto.randomUUID(), name, 'privateKey', WALLET_NETWORK, u8aToHex(pair.publicKey), normalized);
}

export async function addWatchOnly(name: string, address: string, network: MfcNetwork): Promise<WalletState> {
  const accountId = validateAddress(ADDRESS_HRP, address.trim());
  return persistAccount(crypto.randomUUID(), name, 'watchOnly', network, accountId);
}

export async function selectAccount(id: string): Promise<WalletState> {
  const accounts = await readAccounts();
  if (!accounts.some((account) => account.id === id)) throw new Error('Аккаунт не найден');
  await saveAccounts(accounts, id);
  return getState();
}

export async function exportSecret(id: string, password: string, format: 'seedPhrase' | 'privateKey'): Promise<string> {
  const account = await getAccountById(id);
  if (!account) throw new Error('Аккаунт не найден');
  if (account.kind === 'watchOnly') throw new Error('У watch-only аккаунтов нет приватного ключа');
  if (format === 'seedPhrase' && account.kind !== 'seed') throw new Error('У этого аккаунта нет сид-фразы');
  await unlockVault(password);
  const secret = await readSecret(account.id, account.accountId);
  if (format === 'seedPhrase') return secret;
  return account.kind === 'seed' ? u8aToHex(mnemonicToMiniSecret(secret)) : secret;
}

export async function removeAccount(id: string, password: string): Promise<WalletState> {
  await unlockVault(password);
  const accounts = await readAccounts();
  const account = accounts.find((candidate) => candidate.id === id);
  if (!account) throw new Error('Аккаунт не найден');
  await deleteSecret(id);
  const remaining = accounts.filter((candidate) => candidate.id !== id);
  const currentAccountId = await storageGet<string>(CURRENT_KEY);
  await saveAccounts(remaining, currentAccountId === id ? remaining[0]?.id : currentAccountId);
  return getState();
}

export async function getState(): Promise<WalletState> {
  const [initialized, accounts, currentAccountId] = await Promise.all([
    hasVault(),
    readAccounts(),
    storageGet<string>(CURRENT_KEY)
  ]);
  return { initialized, unlocked: isUnlocked(), accounts, currentAccountId };
}
