import { networkStorageKey } from '../shared/network';

const STORAGE_KEY = networkStorageKey('mfcoin.webauthn.credential.v1');
const SESSION_KEY = networkStorageKey('mfcoin.webauthn.session.v1');
const encoder = new TextEncoder();
const decoder = new TextDecoder();

interface StoredCredential {
  credentialId: string;
  mode?: 'prf';
  salt?: string;
  ciphertext?: string;
  iv?: string;
}

interface PrfCredential extends PublicKeyCredential {
  getExtensionResults(): { prf?: { enabled?: boolean; results?: { first?: ArrayBuffer } } }
}

type PrfInputs = AuthenticationExtensionsClientInputs & { prf: { eval: { first: Uint8Array } } };

const PRF_UNSUPPORTED = 'This passkey provider does not support the required WebAuthn PRF extension. In the Chrome passkey dialog, choose iCloud Keychain or Google Password Manager, or use a security key';

export interface WebAuthnStatus {
  supported: boolean;
  available: boolean;
  enabled: boolean;
  sessionReady: boolean;
  mode: 'prf' | 'none';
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

function sessionRemove(key: string): Promise<void> {
  return new Promise((resolve, reject) => {
    chrome.storage.session.remove(key, () => {
      const error = chrome.runtime.lastError;
      error ? reject(new Error(error.message)) : resolve();
    });
  });
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(value: string): Uint8Array {
  const normalized = value.replace(/-/g, '+').replace(/_/g, '/');
  const binary = atob(normalized);
  return Uint8Array.from(binary, character => character.charCodeAt(0));
}

function prfExtension(credential: PrfCredential | null): { enabled?: boolean; first?: ArrayBuffer } {
  if (!credential || typeof credential.getExtensionResults !== 'function') return {};
  const prf = credential.getExtensionResults().prf;
  return { enabled: prf?.enabled, first: prf?.results?.first };
}

function prfBytes(credential: PrfCredential | null): Uint8Array {
  const value = prfExtension(credential).first;
  if (!value) throw new Error(PRF_UNSUPPORTED);
  return new Uint8Array(value);
}

function assertPrf(credentialId: Uint8Array, salt: Uint8Array): Promise<PrfCredential | null> {
  return navigator.credentials.get({ publicKey: {
    challenge: random(32),
    allowCredentials: [{ id: credentialId, type: 'public-key' }],
    userVerification: 'required',
    timeout: 60_000,
    extensions: ({ prf: { eval: { first: salt } } } as PrfInputs)
  } }) as Promise<PrfCredential | null>;
}

async function deriveKey(output: Uint8Array, salt: Uint8Array): Promise<CryptoKey> {
  const material = await crypto.subtle.importKey('raw', output, 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt, info: encoder.encode('mfcoin.wallet.webauthn.v1') }, material, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

function random(bytes: number): Uint8Array {
  return crypto.getRandomValues(new Uint8Array(bytes));
}

export async function getWebAuthnStatus(): Promise<WebAuthnStatus> {
  const existing = await storageGet<StoredCredential>(STORAGE_KEY);
  if (existing && existing.mode !== 'prf') {
    await Promise.all([storageRemove(STORAGE_KEY), sessionRemove(SESSION_KEY)]);
  }
  const stored = existing?.mode === 'prf' ? existing : undefined;
  if (!globalThis.PublicKeyCredential) return { supported: false, available: false, enabled: Boolean(stored), sessionReady: Boolean(stored), mode: stored ? 'prf' : 'none' };
  const available = await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable().catch(() => false);
  return { supported: true, available, enabled: Boolean(stored), sessionReady: Boolean(stored), mode: stored ? 'prf' : 'none' };
}

export async function enableWebAuthn(password: string): Promise<void> {
  if (password.length < 10) throw new Error('A verified wallet password is required');
  await sessionRemove(SESSION_KEY);
  const salt = random(32);
  const credential = await navigator.credentials.create({ publicKey: {
    challenge: random(32),
    rp: { name: 'MFCoin Wallet' },
    user: { id: random(32), name: 'MFCoin Wallet', displayName: 'MFCoin Wallet' },
    pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
    authenticatorSelection: { userVerification: 'required', residentKey: 'preferred' },
    attestation: 'none',
    timeout: 60_000,
    extensions: ({ prf: { eval: { first: salt } } } as PrfInputs)
  } }) as PrfCredential | null;
  if (!credential) throw new Error('Biometric credential creation was cancelled');
  try {
    const rawId = new Uint8Array(credential.rawId);
    const created = prfExtension(credential);
    // Many passkey providers (iCloud Keychain, Google Password Manager) only report
    // prf.enabled at creation and return the PRF output on the first assertion.
    let output = created.first;
    if (!output) {
      if (created.enabled === false) throw new Error(PRF_UNSUPPORTED);
      output = prfExtension(await assertPrf(rawId, salt)).first;
    }
    if (!output) throw new Error(PRF_UNSUPPORTED);
    const key = await deriveKey(new Uint8Array(output), salt);
    const iv = random(12);
    const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, encoder.encode(password));
    await sessionRemove(SESSION_KEY);
    await storageSet({
      [STORAGE_KEY]: {
        credentialId: toBase64Url(rawId),
        mode: 'prf',
        salt: toBase64Url(salt),
        ciphertext: toBase64Url(new Uint8Array(ciphertext)),
        iv: toBase64Url(iv)
      } as StoredCredential
    });
  } catch (error) {
    if (!(error instanceof Error) || !/PRF extension|getExtensionResults/.test(error.message)) throw error;
    throw new Error(PRF_UNSUPPORTED);
  }
}

export async function unlockWebAuthn(): Promise<string> {
  const stored = await storageGet<StoredCredential>(STORAGE_KEY);
  if (!stored) throw new Error('Biometric unlock is not enabled');
  if (stored.mode !== 'prf') throw new Error('Enable biometric unlock again with a PRF-capable authenticator');
  const credential = await assertPrf(fromBase64Url(stored.credentialId), fromBase64Url(stored.salt!));
  if (!credential) throw new Error('Biometric authentication was cancelled');
  const key = await deriveKey(prfBytes(credential), fromBase64Url(stored.salt!));
  const plaintext = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromBase64Url(stored.iv!) }, key, fromBase64Url(stored.ciphertext!));
  return decoder.decode(plaintext);
}

export async function disableWebAuthn(): Promise<void> {
  await Promise.all([storageRemove(STORAGE_KEY), sessionRemove(SESSION_KEY)]);
}
