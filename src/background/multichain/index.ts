/**
 * Background API of the multi-chain view. The UI reaches it only through the privileged-UI messages
 * in src/background.ts. The seed phrase is read here, used for derivation and dropped; only public
 * addresses are stored (chrome.storage.local) and returned.
 */
import Keyring from '@polkadot/keyring';
import { waitReady } from '@polkadot/wasm-crypto';
import { u8aToHex } from '@polkadot/util';
import type { ChainAddress, ExternalChain, MultichainAddresses, MultichainSettings, NativeBalance } from '../../shared/multichain';
import { EXTERNAL_CHAINS } from '../../shared/multichain';
import { networkStorageKey } from '../../shared/network';
import { getAccountById } from '../accounts';
import { confirmPassword, isUnlocked, readSecret } from '../vault';
import { DERIVATION_VERSION, deriveAddresses, isPlainBip39Phrase } from './derive';
import { fetchNativeBalance } from './balances';

const SETTINGS_KEY = networkStorageKey('mfcoin.multichain.settings.v1');
const ADDRESSES_KEY = networkStorageKey('mfcoin.multichain.addresses.v1');

interface CachedAddresses {
  accountId: string;
  derivationVersion: number;
  addresses: ChainAddress[];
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

export async function getMultichainSettings(): Promise<MultichainSettings> {
  const stored = await storageGet<Partial<MultichainSettings>>(SETTINGS_KEY);
  return { balancesOptIn: stored?.balancesOptIn === true, oneAtATime: stored?.oneAtATime !== false, prompted: stored?.prompted === true };
}

/**
 * Set by the UI after the user answered the privacy question (or changed it in Settings → Networks).
 * Balances are off by default; «one network at a time» is on by default. Any answer marks the
 * question as asked, so it is shown once.
 */
export async function setBalancesOptIn(enabled: boolean, oneAtATime?: boolean): Promise<MultichainSettings> {
  if (typeof enabled !== 'boolean' || (oneAtATime !== undefined && typeof oneAtATime !== 'boolean')) throw new Error('Bad setting');
  const current = await getMultichainSettings();
  await storageSet({ [SETTINGS_KEY]: { balancesOptIn: enabled, oneAtATime: oneAtATime ?? current.oneAtATime, prompted: true } as MultichainSettings });
  return getMultichainSettings();
}

async function readCache(): Promise<Record<string, CachedAddresses>> {
  return (await storageGet<Record<string, CachedAddresses>>(ADDRESSES_KEY)) || {};
}

/**
 * Addresses on the other chains for one wallet account. Only `seed` accounts qualify, and only when
 * the stored phrase is a plain BIP-39 phrase whose sr25519 key is this MFC account (so an account
 * imported with a `//…` derivation suffix, which the wallet does not accept today, is excluded).
 */
export async function getMultichainAddresses(id: string, password?: string): Promise<MultichainAddresses> {
  const account = await getAccountById(id);
  if (!account) throw new Error('Account not found');
  if (account.kind !== 'seed') return { supported: false, accountId: account.accountId, reason: 'notSeedAccount' };

  const cache = await readCache();
  const cached = cache[id];
  if (cached && cached.accountId === account.accountId && cached.derivationVersion === DERIVATION_VERSION) {
    // An address list saved by an earlier version may name a network this one no longer has: drop it, also from storage.
    const addresses = cached.addresses.filter((entry) => EXTERNAL_CHAINS.includes(entry.chain));
    if (addresses.length !== cached.addresses.length) await storageSet({ [ADDRESSES_KEY]: { ...cache, [id]: { ...cached, addresses } } });
    return { supported: true, accountId: account.accountId, derivationVersion: DERIVATION_VERSION, addresses };
  }

  if (!isUnlocked()) throw new Error('Wallet is locked');
  // The phrase is read the way a signature reads it: the wallet password, or biometrics that
  // return it, each time. Needed once per account; after that the public addresses come from the cache.
  await confirmPassword(password);
  const phrase = await readSecret(account.id, account.accountId);
  if (!isPlainBip39Phrase(phrase)) return { supported: false, accountId: account.accountId, reason: 'unsupportedSeed' };
  await waitReady();
  const mfcKey = u8aToHex(new Keyring({ ss58Format: 42, type: 'sr25519' }).addFromUri(phrase).publicKey);
  if (mfcKey !== account.accountId) return { supported: false, accountId: account.accountId, reason: 'unsupportedSeed' };

  const addresses = await deriveAddresses(phrase, account.accountId);
  await storageSet({ [ADDRESSES_KEY]: { ...(await readCache()), [id]: { accountId: account.accountId, derivationVersion: DERIVATION_VERSION, addresses } } });
  return { supported: true, accountId: account.accountId, derivationVersion: DERIVATION_VERSION, addresses };
}

/** Called when an account is removed. */
export async function forgetMultichainAddresses(id: string): Promise<void> {
  const cache = await readCache();
  if (!(id in cache)) return;
  delete cache[id];
  await storageSet({ [ADDRESSES_KEY]: cache });
}

async function isDerivedAddress(chain: ExternalChain, address: string): Promise<boolean> {
  const cache = await readCache();
  return Object.values(cache).some((entry) => entry.derivationVersion === DERIVATION_VERSION && entry.addresses.some((item) => item.chain === chain
    && (item.address === address || item.alternates?.some((alternate) => alternate.address === address))));
}

/**
 * Native balance of one derived address. Network only after the opt-in, only for addresses the wallet
 * derived itself, and only when the UI asks (the screen is open); nothing here runs on a timer.
 */
export async function getNativeBalance(chain: ExternalChain, address: string): Promise<NativeBalance> {
  if (!EXTERNAL_CHAINS.includes(chain)) throw new Error('Unsupported chain');
  if (!isUnlocked()) throw new Error('Wallet is locked');
  if (!(await getMultichainSettings()).balancesOptIn) throw new Error('Balances on other networks are turned off');
  if (!(await isDerivedAddress(chain, address))) throw new Error('Unknown address');
  return fetchNativeBalance(chain, address);
}
