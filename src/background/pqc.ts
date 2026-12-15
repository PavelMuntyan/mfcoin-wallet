// Hybrid post-quantum accounts in the wallet, roadmap stage 11.4. Follows mfcoin-2
// docs/PQC-KEYS-11.4.md (draft for external review): a separate 24-word phrase per account,
// HKDF-SHA-256 to ξ_i and ML-DSA-65 KeyGen inside the fips204 Wasm module.
//
// Everything here is inert on a runtime without the pqcKeys pallet (Main Net and Testnet 115 today):
// `pqcStatus` reports `supported: false` and every action refuses.
import type { ApiPromise } from '@polkadot/api';
import type { SubmittableExtrinsic } from '@polkadot/api/types';
import Keyring from '@polkadot/keyring';
import { hexToU8a, u8aEq, u8aToHex } from '@polkadot/util';
import { decodeAddress as decodeSs58 } from '@polkadot/util-crypto';
import { waitReady } from '@polkadot/wasm-crypto';
import type { PublicAccount } from '../shared/accounts';
import type { HistoryEntry } from '../shared/chain';
import type { PqcActionResult, PqcAlerts, PqcBackupChallenge, PqcPreBindRights, PqcStatus } from '../shared/pqc';
import { assertWalletNetwork } from '../shared/network';
import { decodeAddress as decodeMfcAddress } from '../lib/mfc-address.js';
import { getPqcState, pendingUnbinds, PQC_CONTEXT_BIND, PQC_CONTEXT_TX, pqcBindMessage, pqcPublicKeyHash, pqcSignatureOption, pqcSupported, pqcTransactionMessage, rotationOutcome, type PqcState } from '../pqc/chain';
import { assertUsableEntropy, generatePqcPhrase, normalizePhrase, PQC_GAP_LIMIT, pqcEntropy } from '../pqc/derive';
import { ML_DSA_65_SIGNATURE_BYTES, publicKeyAt as wasmPublicKeyAt, signAt as wasmSignAt } from '../pqc/mldsa';
import { getAccountById, getState } from './accounts';
import { deleteSecret, readSecret, storeSecret, verifyPassword } from './vault';
import { acquireAccountLock, hasPendingTransaction } from './transaction-lock';
import { callHashOf } from './reconcile';

const MORTALITY_BLOCKS = 64;
const FINALITY_TIMEOUT_MS = Number(process.env.MFCOIN_FINALITY_TIMEOUT_MS || 90_000);
const BACKUP_WORDS_TO_CONFIRM = 4;
const BACKUP_EXPIRY_MS = 5 * 60 * 1000;

interface StoredPqc {
  v: 1;
  phrase: string;
  /** Index of the key bound on chain, or of the key a future bind will use. */
  index: number;
  /**
   * The chain showed this key bound. If the chain later shows no key (runtime rollback, unbind, recovery by
   * someone else), signing refuses until the user accepts the downgrade (finding M04.2).
   */
  expectHybrid?: boolean;
  /** Next key of a rotation, stored before the rotation is sent and promoted once the chain shows it. */
  pendingRotation?: { phrase: string; index: number; expiresAfter: number };
}

const LEGACY_DOWNGRADE_ERROR = 'Post-quantum protection is not active on chain for this account, although this wallet holds its bound post-quantum key. '
  + 'The runtime may have been rolled back, or the key was unbound (possibly by a recovery request). Review the post-quantum panel; '
  + 'signing with the account phrase alone needs your explicit confirmation there.';

let apiSource: () => Promise<ApiPromise> = async () => {
  throw new Error('Chain connection is not configured');
};
let historySink: (entry: HistoryEntry) => Promise<void> = async () => undefined;

/** chain.ts registers its connection here, so this module does not import it (no cycle). */
export function setPqcApiSource(source: () => Promise<ApiPromise>): void {
  apiSource = source;
}

/** chain.ts registers its history store, so PQC actions show up in history and block a second transaction. */
export function setPqcHistorySink(sink: (entry: HistoryEntry) => Promise<void>): void {
  historySink = sink;
}

const pqcSecretId = (id: string) => `pqc.${id}`;

async function readStored(account: PublicAccount): Promise<StoredPqc | undefined> {
  try {
    const raw = JSON.parse(await readSecret(pqcSecretId(account.id), account.accountId)) as StoredPqc;
    if (!raw || raw.v !== 1 || typeof raw.phrase !== 'string' || !Number.isInteger(raw.index)) return undefined;
    const pending = raw.pendingRotation;
    if (pending && (typeof pending.phrase !== 'string' || !Number.isInteger(pending.index) || !Number.isInteger(pending.expiresAfter))) delete raw.pendingRotation;
    return raw;
  } catch (error) {
    if (error instanceof Error && error.message === 'Account secret not found') return undefined;
    throw error;
  }
}

async function writeStored(account: PublicAccount, value: StoredPqc): Promise<void> {
  await storeSecret(pqcSecretId(account.id), account.accountId, JSON.stringify(value));
}

export async function deletePqcSecret(id: string): Promise<void> {
  await deleteSecret(pqcSecretId(id));
}

async function signingAccount(id: string): Promise<PublicAccount> {
  const account = await getAccountById(id);
  if (!account) throw new Error('Account not found');
  if (account.kind === 'watchOnly') throw new Error('Watch-only accounts cannot sign');
  assertWalletNetwork(account.network);
  return account;
}

async function sr25519Pair(account: PublicAccount) {
  const secret = await readSecret(account.id, account.accountId);
  await waitReady();
  const pair = new Keyring({ ss58Format: 42, type: 'sr25519' }).addFromUri(secret);
  if (u8aToHex(pair.publicKey) !== account.accountId) throw new Error('Decrypted key does not match the selected account');
  return pair;
}

async function publicKeyAt(phrase: string, index: number): Promise<Uint8Array> {
  const entropy = pqcEntropy(phrase);
  try {
    return await wasmPublicKeyAt(entropy, index);
  } finally {
    entropy.fill(0);
  }
}

async function signAt(phrase: string, index: number, message: Uint8Array, context: string) {
  const entropy = pqcEntropy(phrase);
  try {
    return await wasmSignAt(entropy, index, message, context);
  } finally {
    entropy.fill(0);
  }
}

// ---- Separation rules (11.4 section 4) ----

/**
 * Every Sr25519 phrase, every imported Sr25519 private key (lowercase hex) and every PQC phrase in the wallet,
 * normalized. A private key is compared with PQC entropy: `addFromSeed(E)` would make E an Sr25519 key.
 */
async function phrasesInWallet(): Promise<{ sr25519: Set<string>; privateKeys: Set<string>; pqc: Map<string, string> }> {
  const sr25519 = new Set<string>();
  const privateKeys = new Set<string>();
  const pqc = new Map<string, string>();
  for (const account of (await getState()).accounts) {
    if (account.kind === 'seed') sr25519.add(normalizePhrase(await readSecret(account.id, account.accountId)));
    if (account.kind === 'privateKey') privateKeys.add((await readSecret(account.id, account.accountId)).toLowerCase());
    if (account.kind !== 'watchOnly') {
      const stored = await readStored(account);
      if (stored) pqc.set(normalizePhrase(stored.phrase), account.id);
      if (stored?.pendingRotation) pqc.set(normalizePhrase(stored.pendingRotation.phrase), account.id);
    }
  }
  return { sr25519, privateKeys, pqc };
}

function entropyHex(phrase: string): string {
  const entropy = pqcEntropy(phrase);
  try {
    assertUsableEntropy(entropy);
    return u8aToHex(entropy);
  } finally {
    entropy.fill(0);
  }
}

async function assertUsablePqcPhrase(phrase: string, ownerId: string): Promise<void> {
  const entropy = entropyHex(phrase);
  const { sr25519, privateKeys, pqc } = await phrasesInWallet();
  const normalized = normalizePhrase(phrase);
  if (sr25519.has(normalized)) throw new Error('This is an account phrase (Sr25519); a post-quantum phrase must be separate');
  if (privateKeys.has(entropy)) throw new Error('This phrase encodes the private key of an account in this wallet; a post-quantum phrase must be separate');
  const owner = pqc.get(normalized);
  if (owner && owner !== ownerId) throw new Error('This post-quantum phrase already belongs to another account');
}

/** Called before a private-key import: the entropy of a stored PQC phrase must never become an Sr25519 key. */
export async function assertNotPqcPrivateKey(privateKey: string): Promise<void> {
  const trimmed = privateKey.trim().toLowerCase();
  const normalized = trimmed.startsWith('0x') ? trimmed : `0x${trimmed}`;
  if (!/^0x[0-9a-f]{64}$/.test(normalized)) return;
  const { pqc } = await phrasesInWallet();
  for (const phrase of pqc.keys()) {
    const entropy = pqcEntropy(phrase);
    const same = u8aToHex(entropy) === normalized;
    entropy.fill(0);
    if (same) throw new Error('This private key is the entropy of a post-quantum phrase in this wallet, not an account key');
  }
}

/** Called before an Sr25519 seed import: a stored PQC phrase must never become an account phrase. */
export async function assertNotPqcPhrase(mnemonic: string): Promise<void> {
  const normalized = normalizePhrase(mnemonic);
  if (normalized.split(' ').length !== 24) return;
  const { pqc } = await phrasesInWallet();
  if (pqc.has(normalized)) throw new Error('This is a post-quantum phrase (ML-DSA), not an account phrase');
}

// ---- Status ----

/**
 * Reads the stored phrase and brings it in line with the chain: promotes a pending rotation whose key the
 * chain shows, drops one that expired while the chain kept the old key, and records that the key is bound.
 */
async function syncStored(api: ApiPromise, account: PublicAccount, chain: PqcState): Promise<{ stored?: StoredPqc; publicKey?: Uint8Array }> {
  const stored = await readStored(account);
  if (!stored) return {};
  let next = stored;
  let publicKey = await publicKeyAt(stored.phrase, stored.index);
  if (chain.supported && chain.state === 'hybrid') {
    const pending = stored.pendingRotation;
    if (pending) {
      const pendingKey = await publicKeyAt(pending.phrase, pending.index);
      const finalized = (await api.rpc.chain.getHeader(await api.rpc.chain.getFinalizedHead())).number.toNumber();
      const outcome = rotationOutcome(chain.publicKey, u8aToHex(publicKey), u8aToHex(pendingKey), finalized, pending.expiresAfter);
      if (outcome === 'promote') {
        next = { v: 1, phrase: pending.phrase, index: pending.index, expectHybrid: true };
        publicKey = pendingKey;
      } else if (outcome === 'drop') {
        next = { v: 1, phrase: stored.phrase, index: stored.index, expectHybrid: stored.expectHybrid };
      }
    }
    if (!next.expectHybrid && u8aToHex(publicKey) === chain.publicKey) next = { ...next, expectHybrid: true };
  }
  if (next !== stored) await writeStored(account, next);
  return { stored: next, publicKey };
}

export async function pqcStatus(id: string): Promise<PqcStatus> {
  const account = await getAccountById(id);
  if (!account) throw new Error('Account not found');
  const api = await apiSource();
  const chain = await getPqcState(api, account.accountId);
  const { stored, publicKey }: { stored?: StoredPqc; publicKey?: Uint8Array } = account.kind === 'watchOnly' ? {} : await syncStored(api, account, chain);
  if (!chain.supported) return { supported: false, storedKeyInactive: Boolean(stored?.expectHybrid) };
  const header = await api.rpc.chain.getHeader();
  const base = {
    supported: true as const,
    bestNumber: header.number.toNumber(),
    bindingClosed: chain.bindingClosed,
    watchOnly: account.kind === 'watchOnly'
  };
  const local = stored && publicKey ? { index: stored.index, publicKeyHash: pqcPublicKeyHash(publicKey) } : null;
  if (chain.state === 'legacy') return { ...base, state: 'legacy', local, matches: null, storedKeyInactive: Boolean(stored?.expectHybrid) };
  return {
    ...base,
    state: 'hybrid',
    publicKeyHash: chain.publicKeyHash,
    boundAt: chain.boundAt,
    deposit: chain.deposit,
    pendingUnbind: chain.pendingUnbind,
    recoveryDisabled: chain.recoveryDisabled,
    nextUnbindRequest: chain.nextUnbindRequest,
    rotationPending: Boolean(stored?.pendingRotation),
    local,
    matches: local ? local.publicKeyHash === chain.publicKeyHash : null
  };
}

const ALERTS_TTL_MS = 10_000;
let alertsCache: { key: string; at: number; value: PqcAlerts } | undefined;

/**
 * Recovery requests pending on any account of the wallet, watch-only included (finding H04b). One batched
 * storage query and one header per call; repeated calls within ten seconds reuse the answer.
 */
export async function pqcAlerts(fresh = false): Promise<PqcAlerts> {
  const accounts = (await getState()).accounts;
  const key = accounts.map((account) => account.accountId).join(',');
  if (!fresh && alertsCache && alertsCache.key === key && Date.now() - alertsCache.at < ALERTS_TTL_MS) return alertsCache.value;
  const api = await apiSource();
  let value: PqcAlerts;
  if (!(api as unknown as { query: Record<string, Record<string, unknown> | undefined> }).query.pqcKeys?.pendingUnbind) {
    value = { supported: false, bestNumber: null, alerts: [] };
  } else {
    const [pending, header] = await Promise.all([pendingUnbinds(api, accounts.map((account) => account.accountId)), api.rpc.chain.getHeader()]);
    const alerts = accounts.flatMap((account, i) => pending[i] === null || pending[i] === undefined ? [] : [{ id: account.id, accountId: account.accountId, name: account.name, pendingUnbind: pending[i]! }]);
    value = { supported: true, bestNumber: header.number.toNumber(), alerts };
  }
  alertsCache = { key, at: Date.now(), value };
  return value;
}

/** Entries read per storage page while looking for pre-bind rights. */
export const PRE_BIND_PAGE_SIZE = 500;
/** Hard bound per storage map; above it the result says how many entries were checked. */
export const PRE_BIND_SCAN_LIMIT = 20_000;

/**
 * The 32 bytes of an account id in any form the wallet may hold: 0x hex (either case), an mfcx/tmfcx address or
 * SS58. Chain values are compared as bytes, so the stored form does not matter (review gap N6).
 */
export function accountIdBytes(value: string): Uint8Array {
  const text = value.trim();
  let bytes: Uint8Array;
  if (/^0x[0-9a-fA-F]{64}$/.test(text)) bytes = hexToU8a(text.toLowerCase());
  else if (/^t?mfcx1/.test(text)) bytes = hexToU8a(decodeMfcAddress(text).accountId);
  else bytes = decodeSs58(text);
  if (bytes.length !== 32) throw new Error('Account id must be 32 bytes');
  return bytes;
}

/* eslint-disable @typescript-eslint/no-explicit-any */
/** Bytes of an AccountId codec from the chain (or of its hex form). */
function chainAccountBytes(value: any): Uint8Array | undefined {
  if (!value) return undefined;
  if (typeof value.toU8a === 'function') {
    const bytes: Uint8Array = value.toU8a();
    if (bytes.length === 32) return bytes;
  }
  if (typeof value.toHex === 'function') {
    const hex = String(value.toHex());
    if (/^0x[0-9a-fA-F]{64}$/.test(hex)) return hexToU8a(hex.toLowerCase());
  }
  return undefined;
}

const sameAccount = (value: any, who: Uint8Array) => {
  const bytes = chainAccountBytes(value);
  return Boolean(bytes && u8aEq(bytes, who));
};

const optionValue = (value: any) => (value && typeof value.unwrap === 'function' && 'isSome' in value ? (value.isSome ? value.unwrap() : undefined) : value);

/**
 * Pages through a storage map (`entriesPaged`, or `keysPaged` when only keys are needed) up to
 * PRE_BIND_SCAN_LIMIT entries. `complete` is false only when the bound stopped the scan.
 */
async function scanPaged(entry: Record<string, any>, keysOnly: boolean, visit: (key: any, value: any) => void): Promise<{ checked: number; complete: boolean }> {
  const read = keysOnly ? entry.keysPaged : entry.entriesPaged;
  let startKey: string | undefined;
  let checked = 0;
  while (checked < PRE_BIND_SCAN_LIMIT) {
    const pageSize = Math.min(PRE_BIND_PAGE_SIZE, PRE_BIND_SCAN_LIMIT - checked);
    const page: any[] = await read({ args: [], pageSize, ...(startKey ? { startKey } : {}) });
    for (const item of page) {
      if (keysOnly) visit(item, undefined);
      else visit(item[0], item[1]);
    }
    checked += page.length;
    if (page.length < pageSize) return { checked, complete: true };
    const last = keysOnly ? page[page.length - 1] : page[page.length - 1][0];
    const next = String(last.toHex());
    if (next === startKey) return { checked, complete: true };
    startKey = next;
  }
  // The bound was reached exactly at the end of the map: one more key means there is more.
  const more: any[] = await read({ args: [], pageSize: 1, ...(startKey ? { startKey } : {}) });
  return { checked, complete: more.length === 0 };
}

/**
 * Rights over the account that a binding does not cover (finding H05, review gap N6): proxies it delegated, asset
 * roles it holds, asset approvals it gave and pending multisig operations it approved. Proxies are one keyed read;
 * the asset, approval and multisig maps are read in pages of PRE_BIND_PAGE_SIZE up to PRE_BIND_SCAN_LIMIT entries
 * each. `null` means the pallet is missing; a scan stopped by the bound keeps what it found and reports
 * `complete: false` with the number of entries checked.
 */
export async function pqcPreBindRights(id: string): Promise<PqcPreBindRights> {
  const account = await getAccountById(id);
  if (!account) throw new Error('Account not found');
  const query = (await apiSource()).query as Record<string, Record<string, any> | undefined>;
  const whoBytes = accountIdBytes(account.accountId);
  const who = u8aToHex(whoBytes);
  let proxies: number | null = null;
  if (query.proxy?.proxies) {
    const [definitions] = await query.proxy.proxies(who);
    proxies = definitions.length;
  }
  let assetRoles: PqcPreBindRights['assetRoles'] = null;
  let assetScan: PqcPreBindRights['assetScan'] = null;
  if (query.assets?.asset?.entriesPaged) {
    const found: NonNullable<PqcPreBindRights['assetRoles']> = [];
    assetScan = await scanPaged(query.assets.asset, false, (key, value) => {
      const details = optionValue(value);
      if (!details) return;
      const roles = (['owner', 'admin', 'issuer', 'freezer'] as const).filter((role) => sameAccount(details[role], whoBytes));
      if (roles.length) found.push({ assetId: Number(key.args[0].toString()), roles: [...roles] });
    });
    assetRoles = found;
  }
  let approvals: PqcPreBindRights['approvals'] = null;
  let approvalScan: PqcPreBindRights['approvalScan'] = null;
  if (query.assets?.approvals?.keysPaged) {
    const found: NonNullable<PqcPreBindRights['approvals']> = [];
    approvalScan = await scanPaged(query.assets.approvals, true, (key) => {
      const [assetId, owner, delegate] = key.args;
      if (sameAccount(owner, whoBytes)) found.push({ assetId: Number(assetId.toString()), delegate: u8aToHex(chainAccountBytes(delegate)) });
    });
    approvals = found;
  }
  let multisigApprovals: PqcPreBindRights['multisigApprovals'] = null;
  let multisigScan: PqcPreBindRights['multisigScan'] = null;
  if (query.multisig?.multisigs?.entriesPaged) {
    const found: NonNullable<PqcPreBindRights['multisigApprovals']> = [];
    multisigScan = await scanPaged(query.multisig.multisigs, false, (key, value) => {
      const operation = optionValue(value);
      const signed: any[] = operation?.approvals ? [...operation.approvals] : [];
      if (!signed.some((approval) => sameAccount(approval, whoBytes))) return;
      found.push({ multisig: u8aToHex(chainAccountBytes(key.args[0])), callHash: String(key.args[1].toHex()), approvals: signed.length });
    });
    multisigApprovals = found;
  }
  return { proxies, assetRoles, approvals, multisigApprovals, assetScan, approvalScan, multisigScan };
}
/* eslint-enable @typescript-eslint/no-explicit-any */

// ---- Backup (11.4 section 5) ----

let pendingBackup: (PqcBackupChallenge & { accountId: string; phrase: string }) | undefined;
let pendingBackupTimer: ReturnType<typeof setTimeout> | undefined;

export function discardPqcBackup(): void {
  if (pendingBackupTimer) clearTimeout(pendingBackupTimer);
  pendingBackupTimer = undefined;
  pendingBackup = undefined;
}

function confirmIndexes(): number[] {
  const indexes = new Set<number>();
  while (indexes.size < BACKUP_WORDS_TO_CONFIRM) indexes.add(crypto.getRandomValues(new Uint8Array(1))[0]! % 24);
  return [...indexes].sort((a, b) => a - b);
}

/** A new 24-word phrase, shown once. Nothing is stored or sent until the backup is confirmed. */
export async function createPqcBackup(id: string, purpose: 'bind' | 'rotate'): Promise<PqcBackupChallenge> {
  const account = await signingAccount(id);
  const phrase = generatePqcPhrase();
  await assertUsablePqcPhrase(phrase, account.id);
  discardPqcBackup();
  const challenge: PqcBackupChallenge = { creationId: crypto.randomUUID(), accountId: account.id, purpose, words: phrase.split(' '), wordIndexes: confirmIndexes() };
  pendingBackup = { ...challenge, accountId: account.id, phrase };
  pendingBackupTimer = setTimeout(discardPqcBackup, BACKUP_EXPIRY_MS);
  return challenge;
}

function takeConfirmedBackup(creationId: string, words: string[], accountId: string): { phrase: string; purpose: 'bind' | 'rotate' } {
  const pending = pendingBackup;
  if (!pending || pending.creationId !== creationId || pending.accountId !== accountId) throw new Error('Backup confirmation expired; start again');
  const expected = pending.phrase.split(' ');
  if (words.length !== pending.wordIndexes.length || !pending.wordIndexes.every((at, i) => words[i]?.trim().toLowerCase() === expected[at])) {
    throw new Error('Backup words do not match');
  }
  discardPqcBackup();
  return { phrase: pending.phrase, purpose: pending.purpose };
}

// ---- Restore (11.4 section 6) ----

/** Stores a PQC phrase for an account after checking it against the chain. */
export async function importPqcPhrase(id: string, phrase: string): Promise<PqcStatus> {
  const account = await signingAccount(id);
  const normalized = normalizePhrase(phrase);
  await assertUsablePqcPhrase(normalized, account.id);
  const chain = await getPqcState(await apiSource(), account.accountId);
  if (!chain.supported) throw new Error('This network has no post-quantum accounts yet');
  let index = 0;
  if (chain.state === 'hybrid') {
    const target = hexToU8a(chain.publicKey);
    let found = -1;
    for (let i = 0; i <= PQC_GAP_LIMIT && found < 0; i += 1) {
      if (u8aEq(await publicKeyAt(normalized, i), target)) found = i;
    }
    if (found < 0) throw new Error('This phrase does not produce the key bound to the account. If the phrase is lost, use recovery (30 days).');
    index = found;
  }
  await writeStored(account, { v: 1, phrase: normalized, index });
  return pqcStatus(id);
}

// ---- Signing ----

type Pair = Awaited<ReturnType<typeof sr25519Pair>>;

/**
 * The block a transaction's era starts at (V11-01): the finalized head while finality keeps up, so a reorg
 * cannot void the transaction; the best block when finality lags by half the mortality window or more, so
 * the transaction does not expire before it reaches the pool.
 */
export async function signingBlockHash(api: ApiPromise): Promise<string> {
  const [finalizedHash, best] = await Promise.all([api.rpc.chain.getFinalizedHead(), api.rpc.chain.getHeader()]);
  const finalized = await api.rpc.chain.getHeader(finalizedHash);
  const lag = best.number.toNumber() - finalized.number.toNumber();
  return lag < MORTALITY_BLOCKS / 2 ? finalizedHash.toHex() : best.hash.toHex();
}

export async function eraAt(api: ApiPromise, blockHash?: string) {
  // Like polkadot.js for legacy transactions: the era starts at the finalized head, so a reorg cannot void it.
  const hash = blockHash ?? (await api.rpc.chain.getFinalizedHead()).toHex();
  const header = await api.rpc.chain.getHeader(hash);
  return { era: api.createType('ExtrinsicEra', { current: header.number.toNumber(), period: MORTALITY_BLOCKS }), eraHash: header.hash, number: header.number.toNumber() };
}

async function signHybridWith(api: ApiPromise, call: SubmittableExtrinsic<'promise'>, pair: Pair, stored: StoredPqc, chainKey: string, blockHash?: string) {
  const derived = await publicKeyAt(stored.phrase, stored.index);
  if (u8aToHex(derived) !== chainKey) throw new Error('The stored post-quantum phrase does not match the key on chain');
  const nonce = Number((await api.rpc.system.accountNextIndex(pair.address)).toString());
  const { era, eraHash } = await eraAt(api, blockHash);
  const message = pqcTransactionMessage(api, pair.publicKey, call, { nonce, era, eraHash });
  const { signature } = await signAt(stored.phrase, stored.index, message, PQC_CONTEXT_TX);
  return call.signAsync(pair, { nonce, era, blockHash: eraHash, mode: 0, pqcSignature: pqcSignatureOption(signature) } as never);
}

/**
 * Signs a call for the account the way the chain requires: legacy Sr25519 for a legacy account, hybrid
 * for a hybrid one. Used by transfers and asset operations.
 */
export async function signForAccount(api: ApiPromise, account: PublicAccount, pair: Pair, call: SubmittableExtrinsic<'promise'>, blockHash: string): Promise<SubmittableExtrinsic<'promise'>> {
  const chain = await getPqcState(api, account.accountId);
  if (!chain.supported || chain.state === 'legacy') {
    // A key this wallet saw bound is gone from the chain: do not fall back to Sr25519 alone silently.
    if ((await readStored(account))?.expectHybrid) throw new Error(LEGACY_DOWNGRADE_ERROR);
    return call.signAsync(pair, { blockHash, era: MORTALITY_BLOCKS });
  }
  const { stored } = await syncStored(api, account, chain);
  if (!stored) throw new Error('This account is post-quantum protected. Restore its post-quantum phrase to sign.');
  return signHybridWith(api, call, pair, stored, chain.publicKey, blockHash);
}

/** Fee estimate that includes the 3,309-byte ML-DSA signature of a hybrid account. */
export async function paymentInfoForAccount(api: ApiPromise, extrinsic: { paymentInfo(account: string, options?: unknown): Promise<unknown> }, accountId: string): Promise<unknown> {
  if (!pqcSupported(api)) return extrinsic.paymentInfo(accountId);
  const chain = await getPqcState(api, accountId);
  if (chain.supported && chain.state === 'hybrid') {
    return extrinsic.paymentInfo(accountId, { pqcSignature: pqcSignatureOption(new Uint8Array(ML_DSA_65_SIGNATURE_BYTES)) });
  }
  return extrinsic.paymentInfo(accountId);
}

// ---- Actions ----

function dispatchErrorText(api: ApiPromise, error: { isModule: boolean; asModule: unknown; toString(): string }): string {
  if (error.isModule) {
    const meta = api.registry.findMetaError(error.asModule as Parameters<ApiPromise['registry']['findMetaError']>[0]);
    return `${meta.section}.${meta.name}`;
  }
  return error.toString();
}

/** First and last block of a signed extrinsic's mortal lifetime. */
async function lifetime(api: ApiPromise, extrinsic: SubmittableExtrinsic<'promise'>): Promise<{ birth: number; expiresAfter?: number }> {
  const best = (await api.rpc.chain.getHeader()).number.toNumber();
  if (!extrinsic.era.isMortalEra) return { birth: best };
  const era = extrinsic.era.asMortalEra;
  return { birth: era.birth(best), expiresAfter: era.death(best) };
}

/**
 * Sends a PQC action and records it in the account history first, so a second transaction waits for it and
 * reconciliation follows it if this call times out (finding 13).
 */
async function submit(api: ApiPromise, account: PublicAccount, name: string, extrinsic: SubmittableExtrinsic<'promise'>): Promise<PqcActionResult> {
  const hash = extrinsic.hash.toHex();
  const { birth, expiresAfter } = await lifetime(api, extrinsic);
  const entry: HistoryEntry = {
    sender: account.accountId,
    recipient: null,
    amount: '0',
    fee: '0',
    hash,
    blockHash: null,
    kind: `pqc.${name}`,
    status: 'pending',
    timestamp: Date.now(),
    expiresAfter,
    lastCheckedNumber: birth - 1,
    nonce: extrinsic.nonce.toNumber(),
    callHash: callHashOf(extrinsic.method)
  };
  await historySink(entry);
  // Awaited before the action returns, so the next action's pending check reads the final status.
  const record = (update: Partial<HistoryEntry>) => historySink({ ...entry, ...update }).catch(() => undefined);
  return new Promise((resolve, reject) => {
    let unsubscribe: (() => void) | undefined;
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      unsubscribe?.();
      fn();
    };
    const timer = setTimeout(() => finish(() => resolve({ hash, blockHash: null, status: 'pending' })), FINALITY_TIMEOUT_MS);
    extrinsic.send((result) => {
      if (result.status.isUsurped) {
        // Same nonce, other transaction: reconciliation finds out which one the chain kept.
        finish(() => { void record({ error: 'Replaced in the transaction pool; checking the chain' }).then(() => resolve({ hash, blockHash: null, status: 'pending' })); });
        return;
      }
      if (result.isError) {
        const message = `Transaction submission failed: ${result.status.type}`;
        finish(() => { void record({ status: 'dropped', error: message }).then(() => reject(new Error(message))); });
        return;
      }
      if (!result.isFinalized) return;
      const blockHash = result.status.asFinalized.toHex();
      const feeEvent = result.events.find(({ event }) => api.events.transactionPayment?.TransactionFeePaid?.is(event));
      const fee = feeEvent?.event.data[1]?.toString() || '0';
      if (result.dispatchError) {
        const message = dispatchErrorText(api, result.dispatchError as never);
        finish(() => { void record({ status: 'failed', blockHash, fee, error: message }).then(() => reject(new Error(message))); });
      } else {
        finish(() => { void record({ status: 'finalized', blockHash, fee }).then(() => resolve({ hash, blockHash, status: 'finalized' })); });
      }
    }).then((stop) => {
      unsubscribe = stop;
      if (settled) stop();
    }).catch((error: unknown) => finish(() => {
      // The node refused it (1010 invalid, 1012 immediately dropped, 1014 priority too low): it never entered the
      // pool. Any other failure (connection) may have sent it, so reconciliation decides.
      const message = error instanceof Error ? error.message : 'Transaction submission failed';
      void record({ status: /\b101[024]\b|Invalid Transaction/i.test(message) ? 'dropped' : 'pending', error: message })
        .then(() => reject(error instanceof Error ? error : new Error('Transaction submission failed')));
    }));
  });
}

async function withAccount<T>(id: string, run: (ctx: { api: ApiPromise; account: PublicAccount; pair: Pair; chain: PqcState }) => Promise<T>): Promise<T> {
  const account = await signingAccount(id);
  const release = acquireAccountLock(id);
  try {
    if (await hasPendingTransaction(id, account.accountId)) throw new Error('A transaction is already pending for this account');
    const api = await apiSource();
    if (!pqcSupported(api)) throw new Error('This network has no post-quantum accounts yet');
    const pair = await sr25519Pair(account);
    const chain = await getPqcState(api, account.accountId);
    return await run({ api, account, pair, chain });
  } finally {
    release();
  }
}

async function bindProof(api: ApiPromise, accountId: Uint8Array, phrase: string, index: number): Promise<{ publicKey: Uint8Array; proof: Uint8Array }> {
  const publicKey = await publicKeyAt(phrase, index);
  const { signature } = await signAt(phrase, index, pqcBindMessage(api, accountId, publicKey), PQC_CONTEXT_BIND);
  return { publicKey, proof: signature };
}

/** tx.pqcKeys.<name>; the pallet is checked by pqcSupported, the call here (1.1 calls are newer). */
function pqcTx(api: ApiPromise, name: string, ...args: unknown[]): SubmittableExtrinsic<'promise'> {
  const call = (api.tx as unknown as Record<string, Record<string, ((...a: unknown[]) => SubmittableExtrinsic<'promise'>) | undefined>>).pqcKeys![name];
  if (!call) throw new Error(`This runtime has no pqcKeys.${name}`);
  return call(...args);
}

async function confirmChainKey(api: ApiPromise, accountId: string, publicKey: Uint8Array): Promise<void> {
  const after = await getPqcState(api, accountId);
  if (!after.supported || after.state !== 'hybrid' || after.publicKey !== u8aToHex(publicKey)) throw new Error('The transaction is finalized, but the chain does not show the new key. Check the account state before trying again.');
}

/** Confirms the backup, then binds pk_0 with a proof of possession (Sr25519 transaction). */
export async function bindPqcKey(id: string, creationId: string, words: string[]): Promise<PqcActionResult> {
  return withAccount(id, async ({ api, account, pair, chain }) => {
    if (!chain.supported || chain.state !== 'legacy') throw new Error('This account already has a post-quantum key');
    if (chain.bindingClosed) throw new Error('New post-quantum bindings are closed on this network');
    const backup = takeConfirmedBackup(creationId, words, account.id);
    if (backup.purpose !== 'bind') throw new Error('This backup was made for a rotation');
    await assertUsablePqcPhrase(backup.phrase, account.id);
    // Stored before sending: the phrase is backed up, and a lost response must not lose the key.
    await writeStored(account, { v: 1, phrase: backup.phrase, index: 0 });
    const { publicKey, proof } = await bindProof(api, pair.publicKey, backup.phrase, 0);
    const call = pqcTx(api, 'bindPqcKey', { MlDsa65: u8aToHex(publicKey) }, { MlDsa65: u8aToHex(proof) });
    const result = await submit(api, account, 'bindPqcKey', await call.signAsync(pair, { era: MORTALITY_BLOCKS }));
    if (result.status === 'finalized') {
      await confirmChainKey(api, account.accountId, publicKey);
      await writeStored(account, { v: 1, phrase: backup.phrase, index: 0, expectHybrid: true });
    }
    return result;
  });
}

/** Binds the key of an already stored phrase (restored for a legacy account). */
export async function bindStoredPqcKey(id: string): Promise<PqcActionResult> {
  return withAccount(id, async ({ api, account, pair, chain }) => {
    if (!chain.supported || chain.state !== 'legacy') throw new Error('This account already has a post-quantum key');
    if (chain.bindingClosed) throw new Error('New post-quantum bindings are closed on this network');
    const stored = await readStored(account);
    if (!stored) throw new Error('No post-quantum phrase is stored for this account');
    await assertUsablePqcPhrase(stored.phrase, account.id);
    const { publicKey, proof } = await bindProof(api, pair.publicKey, stored.phrase, stored.index);
    const call = pqcTx(api, 'bindPqcKey', { MlDsa65: u8aToHex(publicKey) }, { MlDsa65: u8aToHex(proof) });
    const result = await submit(api, account, 'bindPqcKey', await call.signAsync(pair, { era: MORTALITY_BLOCKS }));
    if (result.status === 'finalized') {
      await confirmChainKey(api, account.accountId, publicKey);
      await writeStored(account, { v: 1, phrase: stored.phrase, index: stored.index, expectHybrid: true });
    }
    return result;
  });
}

/**
 * Rotation (11.4 section 7). `nextIndex`: same phrase, index + 1, no new backup, at most up to the restore gap
 * limit. `newPhrase`: a new, confirmed phrase, key index 0. Either way the current key signs. The next key is
 * stored as a pending rotation before sending; the wallet switches to it once the chain shows it, here or on a
 * later status read.
 */
export async function rotatePqcKey(id: string, mode: { kind: 'nextIndex' } | { kind: 'newPhrase'; creationId: string; words: string[] }, password?: string): Promise<PqcActionResult> {
  // Rotation to the next index has no backup step, so it needs the wallet password again (finding M07.3); a
  // rotation to a new phrase is confirmed by the backup words.
  if (mode.kind === 'nextIndex') await verifyPassword(password ?? '');
  return withAccount(id, async ({ api, account, pair, chain }) => {
    if (!chain.supported || chain.state !== 'hybrid') throw new Error('This account has no post-quantum key to rotate');
    const { stored } = await syncStored(api, account, chain);
    if (!stored) throw new Error('Restore the current post-quantum phrase first');
    if (stored.pendingRotation) throw new Error('A rotation was sent and is not on chain yet. Wait for it before rotating again.');
    let next: StoredPqc;
    if (mode.kind === 'nextIndex') {
      if (stored.index + 1 > PQC_GAP_LIMIT) {
        throw new Error(`Key #${stored.index} is the last index a restore searches (0–${PQC_GAP_LIMIT}). Rotate to a new phrase instead.`);
      }
      next = { v: 1, phrase: stored.phrase, index: stored.index + 1 };
    } else {
      const backup = takeConfirmedBackup(mode.creationId, mode.words, account.id);
      if (backup.purpose !== 'rotate') throw new Error('This backup was made for a first binding');
      await assertUsablePqcPhrase(backup.phrase, account.id);
      next = { v: 1, phrase: backup.phrase, index: 0 };
    }
    const { publicKey, proof } = await bindProof(api, pair.publicKey, next.phrase, next.index);
    const call = pqcTx(api, 'rotatePqcKey', { MlDsa65: u8aToHex(publicKey) }, { MlDsa65: u8aToHex(proof) });
    const signed = await signHybridWith(api, call, pair, stored, chain.publicKey);
    const { expiresAfter } = await lifetime(api, signed);
    // Stored before sending: a timeout or a closed popup must not lose the key the chain may switch to.
    await writeStored(account, { ...stored, pendingRotation: { phrase: next.phrase, index: next.index, expiresAfter: expiresAfter ?? Number.MAX_SAFE_INTEGER } });
    const result = await submit(api, account, 'rotatePqcKey', signed);
    if (result.status === 'finalized') {
      await confirmChainKey(api, account.accountId, publicKey);
      await writeStored(account, { ...next, expectHybrid: true });
    }
    return result;
  });
}

async function hybridAction(id: string, name: 'unbindPqcKey' | 'cancelUnbind' | 'setRecoveryAllowed', ...args: unknown[]): Promise<PqcActionResult> {
  return withAccount(id, async ({ api, account, pair, chain }) => {
    if (!chain.supported || chain.state !== 'hybrid') throw new Error('This account has no post-quantum key');
    if (name === 'cancelUnbind' && chain.pendingUnbind === null) throw new Error('No recovery request is pending');
    if (name === 'setRecoveryAllowed' && chain.recoveryDisabled === null) throw new Error('This runtime cannot switch recovery off');
    const { stored } = await syncStored(api, account, chain);
    if (!stored) throw new Error('Restore the current post-quantum phrase first');
    const signed = await signHybridWith(api, pqcTx(api, name, ...args), pair, stored, chain.publicKey);
    // The user removes the key: a legacy account afterwards is expected, not a downgrade.
    if (name === 'unbindPqcKey') await writeStored(account, { ...stored, expectHybrid: false });
    return submit(api, account, name, signed);
  });
}

async function recoveryAction(id: string, name: 'requestUnbind' | 'finishUnbind'): Promise<PqcActionResult> {
  return withAccount(id, async ({ api, account, pair, chain }) => {
    if (!chain.supported || chain.state !== 'hybrid') throw new Error('This account has no post-quantum key');
    const best = (await api.rpc.chain.getHeader()).number.toNumber();
    if (name === 'requestUnbind') {
      if (chain.pendingUnbind !== null) throw new Error('A recovery request is already pending');
      if (chain.recoveryDisabled) throw new Error('Recovery is switched off for this account; the post-quantum key cannot be removed without its phrase');
      if (chain.nextUnbindRequest !== null && best < chain.nextUnbindRequest) {
        throw new Error(`A request was cancelled recently; a new one is possible from block ${chain.nextUnbindRequest}`);
      }
    }
    if (name === 'finishUnbind') {
      if (chain.pendingUnbind === null) throw new Error('No recovery request is pending');
      if (best < chain.pendingUnbind) throw new Error(`Recovery can finish from block ${chain.pendingUnbind}`);
      const stored = await readStored(account);
      if (stored) await writeStored(account, { ...stored, expectHybrid: false });
    }
    // Sr25519 only: the runtime accepts these two calls without a PQC signature, as top-level calls, and
    // only when they would succeed (then feeless).
    return submit(api, account, name, await pqcTx(api, name).signAsync(pair, { era: MORTALITY_BLOCKS }));
  });
}

// Removing the key, finishing a recovery and switching recovery on or off weaken or remove the protection:
// the wallet password is checked here, in the background, before anything is signed (finding M07.3).
export async function unbindPqcKey(id: string, password: string): Promise<PqcActionResult> {
  await verifyPassword(password);
  return hybridAction(id, 'unbindPqcKey');
}
export const cancelPqcUnbind = (id: string) => hybridAction(id, 'cancelUnbind');
export async function setPqcRecoveryAllowed(id: string, allowed: boolean, password: string): Promise<PqcActionResult> {
  await verifyPassword(password);
  return hybridAction(id, 'setRecoveryAllowed', allowed);
}
export const requestPqcUnbind = (id: string) => recoveryAction(id, 'requestUnbind');
export async function finishPqcUnbind(id: string, password: string): Promise<PqcActionResult> {
  await verifyPassword(password);
  return recoveryAction(id, 'finishUnbind');
}

/**
 * The user's explicit confirmation that this account signs with the account phrase alone although the wallet
 * holds a post-quantum key the chain had bound (finding M04.2). Binding the key again restores the guard.
 */
export async function allowPqcLegacyDowngrade(id: string, password: string): Promise<PqcStatus> {
  await verifyPassword(password);
  const account = await signingAccount(id);
  const chain = await getPqcState(await apiSource(), account.accountId);
  if (chain.supported && chain.state === 'hybrid') throw new Error('The post-quantum key is active on chain; nothing to confirm');
  const stored = await readStored(account);
  if (stored?.expectHybrid) await writeStored(account, { ...stored, expectHybrid: false });
  return pqcStatus(id);
}
