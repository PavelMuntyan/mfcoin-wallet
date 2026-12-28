import { networkStorageKey } from '../shared/network';

const VAULT_META_KEY = networkStorageKey('mfcoin.vault.meta.v1');
// D-12: failed password attempts are kept in storage, so restarting the extension's service worker
// (MV3 stops it after about 30 s idle) or reloading the Android page does not reset them.
const THROTTLE_KEY = networkStorageKey('mfcoin.vault.throttle.v1');
const FREE_ATTEMPTS = 5;
const MAX_LOCKOUT_MS = 5 * 60 * 1000;
const ITERATIONS = 600_000;
const LOCK_AFTER_MS = Number(process.env.MFCOIN_LOCK_TIMEOUT_MS || 15 * 60 * 1000);
const encoder = new TextEncoder();
const decoder = new TextDecoder();

interface VaultMeta {
  salt: string;
  verifier: string;
  iv: string;
}

interface EncryptedValue {
  ciphertext: string;
  iv: string;
  v?: number;
}

let vaultKey: CryptoKey | undefined;
let lockTimer: ReturnType<typeof setTimeout> | undefined;

interface Throttle {
  failed: number;
  notBefore: number;
}

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let index = 0; index < bytes.length; index += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  }
  return btoa(binary);
}

function fromBase64(value: string): Uint8Array {
  const binary = atob(value);
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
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

function storageRemove(key: string): Promise<void> {
  return new Promise((resolve, reject) => {
    chrome.storage.local.remove(key, () => {
      const error = chrome.runtime.lastError;
      error ? reject(new Error(error.message)) : resolve();
    });
  });
}

async function deriveKey(password: string, salt: Uint8Array): Promise<CryptoKey> {
  const material = await crypto.subtle.importKey('raw', encoder.encode(password), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', salt, iterations: ITERATIONS, hash: 'SHA-256' }, material, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

async function encrypt(value: string, key: CryptoKey, aad = ''): Promise<EncryptedValue> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: encoder.encode(aad) }, key, encoder.encode(value));
  return { ciphertext: toBase64(new Uint8Array(ciphertext)), iv: toBase64(iv), v: aad ? 2 : 1 };
}

async function decrypt({ ciphertext, iv }: EncryptedValue, key: CryptoKey, aad = ''): Promise<string> {
  const plaintext = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromBase64(iv), additionalData: encoder.encode(aad) }, key, fromBase64(ciphertext));
  return decoder.decode(plaintext);
}

export async function hasVault(): Promise<boolean> {
  return Boolean(await storageGet<VaultMeta>(VAULT_META_KEY));
}

export function isUnlocked(): boolean {
  return Boolean(vaultKey);
}

export function lockVault(): void {
  if (lockTimer) clearTimeout(lockTimer);
  lockTimer = undefined;
  vaultKey = undefined;
}

function scheduleLock(): void {
  if (lockTimer) clearTimeout(lockTimer);
  lockTimer = setTimeout(lockVault, LOCK_AFTER_MS);
}

export async function createVault(password: string): Promise<void> {
  if (password.length < 10) throw new Error('Password must contain at least 10 characters');
  if (await hasVault()) throw new Error('A password is already configured');

  const salt = crypto.getRandomValues(new Uint8Array(16));
  const verifier = toBase64(crypto.getRandomValues(new Uint8Array(32)));
  const key = await deriveKey(password, salt);
  const encryptedVerifier = await encrypt(verifier, key);

  await storageSet({
    [VAULT_META_KEY]: {
      salt: toBase64(salt),
      verifier: encryptedVerifier.ciphertext,
      iv: encryptedVerifier.iv
    } as VaultMeta
  });
  vaultKey = key;
  scheduleLock();
}

async function readThrottle(): Promise<Throttle> {
  const stored = await storageGet<Throttle>(THROTTLE_KEY);
  return { failed: Number(stored?.failed) || 0, notBefore: Number(stored?.notBefore) || 0 };
}

/** After FREE_ATTEMPTS wrong passwords: 1 s, 2 s, 4 s … up to MAX_LOCKOUT_MS per further attempt. */
export function lockoutAfter(failed: number): number {
  return failed < FREE_ATTEMPTS ? 0 : Math.min(MAX_LOCKOUT_MS, 1_000 * 2 ** Math.min(failed - FREE_ATTEMPTS, 20));
}

// One check at a time: attempts made together would read the same count and be stored as a single failure.
let checking: Promise<unknown> = Promise.resolve();
function checkPassword(password: string): Promise<CryptoKey> {
  const next = checking.then(() => checkPasswordNow(password));
  checking = next.catch(() => undefined);
  return next;
}

/** Checks the password against the vault verifier, counting failures for unlock and confirmations alike. */
async function checkPasswordNow(password: string): Promise<CryptoKey> {
  const throttle = await readThrottle();
  // The device clock may have been ahead when notBefore was stored. The wait never exceeds the one for this number of
  // failures; the corrected time is stored, so that the wait also ends.
  const latest = Date.now() + lockoutAfter(throttle.failed);
  if (throttle.notBefore > latest) {
    throttle.notBefore = latest;
    await storageSet({ [THROTTLE_KEY]: throttle });
  }
  const delay = throttle.notBefore - Date.now();
  if (delay > 0) throw new Error(`Too many incorrect attempts. Try again in ${Math.ceil(delay / 1000)} seconds`);
  const meta = await storageGet<VaultMeta>(VAULT_META_KEY);
  if (!meta) throw new Error('Create a password first');

  const key = await deriveKey(password, fromBase64(meta.salt));
  try {
    await decrypt({ ciphertext: meta.verifier, iv: meta.iv }, key);
  } catch {
    const failed = throttle.failed + 1;
    await storageSet({ [THROTTLE_KEY]: { failed, notBefore: Date.now() + lockoutAfter(failed) } as Throttle });
    throw new Error('Incorrect password');
  }
  if (throttle.failed || throttle.notBefore) await storageRemove(THROTTLE_KEY);
  return key;
}

export async function unlockVault(password: string): Promise<void> {
  vaultKey = await checkPassword(password);
  scheduleLock();
}

/**
 * D-09: each transfer signed in the wallet is confirmed with the password (or biometrics, which
 * returns it), so an unlocked phone left on the table cannot be emptied.
 */
export async function confirmPassword(password: unknown): Promise<void> {
  if (!vaultKey) throw new Error('Wallet is locked');
  if (typeof password !== 'string' || !password) throw new Error('Confirm with your password or biometrics');
  await checkPassword(password);
  scheduleLock();
}

export async function storeSecret(id: string, accountId: string, secret: string): Promise<void> {
  if (!vaultKey) throw new Error('Wallet is locked');
  const encrypted = await encrypt(secret, vaultKey, `${id}:${accountId}`);
  await storageSet({ [networkStorageKey(`mfcoin.secret.${id}`)]: encrypted });
  scheduleLock();
}

export async function readSecret(id: string, accountId: string): Promise<string> {
  if (!vaultKey) throw new Error('Wallet is locked');
  const storageKey = networkStorageKey(`mfcoin.secret.${id}`);
  const encrypted = await storageGet<EncryptedValue>(storageKey);
  if (!encrypted) throw new Error('Account secret not found');
  if (encrypted.v === 2) {
    const secret = await decrypt(encrypted, vaultKey, `${id}:${accountId}`);
    scheduleLock();
    return secret;
  }

  const legacySecret = await decrypt(encrypted, vaultKey);
  await storeSecret(id, accountId, legacySecret);
  return legacySecret;
}

export async function deleteSecret(id: string): Promise<void> {
  await storageRemove(networkStorageKey(`mfcoin.secret.${id}`));
}
