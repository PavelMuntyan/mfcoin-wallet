import { networkStorageKey } from '../shared/network';

const STORAGE_KEY = networkStorageKey('mfcoin.webauthn.credential.v1');
const SESSION_KEY = networkStorageKey('mfcoin.webauthn.session.v1');
const encoder = new TextEncoder();
const decoder = new TextDecoder();

interface StoredCredential {
  credentialId: string;
  mode?: 'prf' | 'assertion';
  salt?: string;
  ciphertext?: string;
  iv?: string;
}

interface PrfCredential extends PublicKeyCredential {
  getExtensionResults(): { prf?: { results?: { first?: ArrayBuffer } } }
}

export interface WebAuthnStatus {
  supported: boolean;
  available: boolean;
  enabled: boolean;
  sessionReady: boolean;
  mode: 'prf' | 'assertion' | 'none';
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

function sessionGet<T>(key: string): Promise<T | undefined> {
  return new Promise((resolve, reject) => {
    chrome.storage.session.get(key, (values: Record<string, unknown>) => {
      const error = chrome.runtime.lastError;
      error ? reject(new Error(error.message)) : resolve(values[key] as T | undefined);
    });
  });
}

function sessionSet(values: Record<string, unknown>): Promise<void> {
  return new Promise((resolve, reject) => {
    chrome.storage.session.set(values, () => {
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

function prfBytes(credential: PrfCredential): Uint8Array {
  if (typeof credential.getExtensionResults !== 'function') throw new Error('This credential manager does not support the WebAuthn PRF extension');
  const value = credential.getExtensionResults().prf?.results?.first;
  if (!value) throw new Error('This authenticator does not support the WebAuthn PRF extension');
  return new Uint8Array(value);
}

async function deriveKey(output: Uint8Array, salt: Uint8Array): Promise<CryptoKey> {
  const material = await crypto.subtle.importKey('raw', output, 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt, info: encoder.encode('mfcoin.wallet.webauthn.v1') }, material, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

function random(bytes: number): Uint8Array {
  return crypto.getRandomValues(new Uint8Array(bytes));
}

export async function getWebAuthnStatus(): Promise<WebAuthnStatus> {
  const stored = await storageGet<StoredCredential>(STORAGE_KEY);
  const assertionSession = stored?.mode === 'assertion' ? Boolean(await sessionGet<string>(SESSION_KEY)) : true;
  if (!globalThis.PublicKeyCredential) return { supported: false, available: false, enabled: Boolean(stored), sessionReady: assertionSession, mode: stored?.mode || (stored ? 'prf' : 'none') };
  const available = await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable().catch(() => false);
  return { supported: true, available, enabled: Boolean(stored), sessionReady: assertionSession, mode: stored?.mode || (stored ? 'prf' : 'none') };
}

async function enableAssertionSession(credential: PrfCredential, password: string): Promise<void> {
  await storageSet({
    [STORAGE_KEY]: {
      credentialId: toBase64Url(new Uint8Array(credential.rawId)),
      mode: 'assertion'
    } as StoredCredential
  });
  await sessionSet({ [SESSION_KEY]: password });
}

export async function enableWebAuthn(password: string): Promise<void> {
  if (password.length < 10) throw new Error('A verified wallet password is required');
  const existing = await storageGet<StoredCredential>(STORAGE_KEY);
  if (existing?.mode === 'assertion') {
    await sessionSet({ [SESSION_KEY]: password });
    return;
  }
  const salt = random(32);
  const credential = await navigator.credentials.create({ publicKey: {
    challenge: random(32),
    rp: { name: 'MFCoin Wallet' },
    user: { id: random(32), name: 'MFCoin Wallet', displayName: 'MFCoin Wallet' },
    pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
    authenticatorSelection: { authenticatorAttachment: 'platform', userVerification: 'required', residentKey: 'required' },
    attestation: 'none',
    timeout: 60_000,
    extensions: ({ prf: { eval: { first: salt } } } as AuthenticationExtensionsClientInputs & { prf: { eval: { first: Uint8Array } } })
  } }) as PrfCredential | null;
  if (!credential) throw new Error('Biometric credential creation was cancelled');
  try {
    const key = await deriveKey(prfBytes(credential), salt);
    const iv = random(12);
    const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, encoder.encode(password));
    await sessionRemove(SESSION_KEY);
    await storageSet({
      [STORAGE_KEY]: {
        credentialId: toBase64Url(new Uint8Array(credential.rawId)),
        mode: 'prf',
        salt: toBase64Url(salt),
        ciphertext: toBase64Url(new Uint8Array(ciphertext)),
        iv: toBase64Url(iv)
      } as StoredCredential
    });
  } catch (error) {
    if (!(error instanceof Error) || !/PRF extension|getExtensionResults/.test(error.message)) throw error;
    await enableAssertionSession(credential, password);
  }
}

export async function unlockWebAuthn(): Promise<string> {
  const stored = await storageGet<StoredCredential>(STORAGE_KEY);
  if (!stored) throw new Error('Biometric unlock is not enabled');
  const assertionMode = stored.mode === 'assertion';
  const credential = await navigator.credentials.get({ publicKey: {
    challenge: random(32),
    allowCredentials: [{ id: fromBase64Url(stored.credentialId), type: 'public-key', transports: ['internal'] }],
    userVerification: 'required',
    timeout: 60_000,
    ...(assertionMode ? {} : { extensions: ({ prf: { eval: { first: fromBase64Url(stored.salt!) } } } as AuthenticationExtensionsClientInputs & { prf: { eval: { first: Uint8Array } } }) })
  } }) as PrfCredential | null;
  if (!credential) throw new Error('Biometric authentication was cancelled');
  if (assertionMode) {
    const password = await sessionGet<string>(SESSION_KEY);
    if (!password) throw new Error('Biometric session expired. Unlock with your password and enable biometrics again');
    return password;
  }
  const key = await deriveKey(prfBytes(credential), fromBase64Url(stored.salt!));
  const plaintext = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromBase64Url(stored.iv!) }, key, fromBase64Url(stored.ciphertext!));
  return decoder.decode(plaintext);
}

export async function disableWebAuthn(): Promise<void> {
  await Promise.all([storageRemove(STORAGE_KEY), sessionRemove(SESSION_KEY)]);
}
