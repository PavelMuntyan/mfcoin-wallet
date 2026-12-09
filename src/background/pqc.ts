// Hybrid post-quantum accounts in the wallet, roadmap stage 11.4. Follows mfcoin-2
// docs/PQC-KEYS-11.4.md (draft for external review): a separate 24-word phrase per account,
// HKDF-SHA-256 to ξ_i, ML-DSA-65 KeyGen in the fips204 Wasm module.
//
// Everything here is inert on a runtime without the pqcKeys pallet (Main Net and Testnet 115 today):
// `pqcStatus` reports `supported: false` and every action refuses.
import type { ApiPromise } from '@polkadot/api';
import type { SubmittableExtrinsic } from '@polkadot/api/types';
import Keyring from '@polkadot/keyring';
import { hexToU8a, u8aEq, u8aToHex } from '@polkadot/util';
import { blake2AsHex } from '@polkadot/util-crypto';
import { waitReady } from '@polkadot/wasm-crypto';
import type { PublicAccount } from '../shared/accounts';
import type { PqcActionResult, PqcBackupChallenge, PqcStatus } from '../shared/pqc';
import { assertWalletNetwork } from '../shared/network';
import { getPqcState, PQC_CONTEXT_BIND, PQC_CONTEXT_TX, pqcBindMessage, pqcSignatureOption, pqcSupported, pqcTransactionMessage, type PqcState } from '../pqc/chain';
import { deriveXi, generatePqcPhrase, normalizePhrase, PQC_GAP_LIMIT, pqcEntropy } from '../pqc/derive';
import { ML_DSA_65_SIGNATURE_BYTES, publicKeyFromSeed, signWithSeed } from '../pqc/mldsa';
import { getAccountById, getState } from './accounts';
import { deleteSecret, readSecret, storeSecret } from './vault';
import { acquireAccountLock } from './transaction-lock';

const MORTALITY_BLOCKS = 64;
const FINALITY_TIMEOUT_MS = Number(process.env.MFCOIN_FINALITY_TIMEOUT_MS || 90_000);
const BACKUP_WORDS_TO_CONFIRM = 4;
const BACKUP_EXPIRY_MS = 5 * 60 * 1000;

interface StoredPqc {
  v: 1;
  phrase: string;
  /** Index of the key bound on chain, or of the key a future bind will use. */
  index: number;
}

let apiSource: () => Promise<ApiPromise> = async () => {
  throw new Error('Chain connection is not configured');
};

/** chain.ts registers its connection here, so this module does not import it (no cycle). */
export function setPqcApiSource(source: () => Promise<ApiPromise>): void {
  apiSource = source;
}

const pqcSecretId = (id: string) => `pqc.${id}`;

async function readStored(account: PublicAccount): Promise<StoredPqc | undefined> {
  try {
    const raw = JSON.parse(await readSecret(pqcSecretId(account.id), account.accountId)) as StoredPqc;
    return raw && raw.v === 1 && typeof raw.phrase === 'string' && Number.isInteger(raw.index) ? raw : undefined;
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
  const xi = await deriveXi(entropy, index);
  entropy.fill(0);
  try {
    return await publicKeyFromSeed(xi);
  } finally {
    xi.fill(0);
  }
}

async function signAt(phrase: string, index: number, message: Uint8Array, context: string) {
  const entropy = pqcEntropy(phrase);
  const xi = await deriveXi(entropy, index);
  entropy.fill(0);
  try {
    return await signWithSeed(xi, message, context);
  } finally {
    xi.fill(0);
  }
}

// ---- Separation rules (11.4 section 4) ----

/** Every Sr25519 phrase and every PQC phrase in the wallet, normalized. */
async function phrasesInWallet(): Promise<{ sr25519: Set<string>; pqc: Map<string, string> }> {
  const sr25519 = new Set<string>();
  const pqc = new Map<string, string>();
  for (const account of (await getState()).accounts) {
    if (account.kind === 'seed') sr25519.add(normalizePhrase(await readSecret(account.id, account.accountId)));
    if (account.kind !== 'watchOnly') {
      const stored = await readStored(account);
      if (stored) pqc.set(normalizePhrase(stored.phrase), account.id);
    }
  }
  return { sr25519, pqc };
}

async function assertUsablePqcPhrase(phrase: string, ownerId: string): Promise<void> {
  pqcEntropy(phrase);
  const { sr25519, pqc } = await phrasesInWallet();
  const normalized = normalizePhrase(phrase);
  if (sr25519.has(normalized)) throw new Error('This is an account phrase (Sr25519); a post-quantum phrase must be separate');
  const owner = pqc.get(normalized);
  if (owner && owner !== ownerId) throw new Error('This post-quantum phrase already belongs to another account');
}

/** Called before an Sr25519 seed import: a stored PQC phrase must never become an account phrase. */
export async function assertNotPqcPhrase(mnemonic: string): Promise<void> {
  const normalized = normalizePhrase(mnemonic);
  if (normalized.split(' ').length !== 24) return;
  const { pqc } = await phrasesInWallet();
  if (pqc.has(normalized)) throw new Error('This is a post-quantum phrase (ML-DSA), not an account phrase');
}

// ---- Status ----

export async function pqcStatus(id: string): Promise<PqcStatus> {
  const account = await getAccountById(id);
  if (!account) throw new Error('Account not found');
  const api = await apiSource();
  const chain = await getPqcState(api, account.accountId);
  if (!chain.supported) return { supported: false };
  const header = await api.rpc.chain.getHeader();
  const base = {
    supported: true as const,
    bestNumber: header.number.toNumber(),
    bindingClosed: chain.bindingClosed,
    watchOnly: account.kind === 'watchOnly'
  };
  const stored = account.kind === 'watchOnly' ? undefined : await readStored(account);
  const local = stored ? { index: stored.index, publicKeyHash: blake2AsHex(await publicKeyAt(stored.phrase, stored.index), 256) } : null;
  if (chain.state === 'legacy') return { ...base, state: 'legacy', local, matches: null };
  return {
    ...base,
    state: 'hybrid',
    publicKeyHash: chain.publicKeyHash,
    boundAt: chain.boundAt,
    deposit: chain.deposit,
    pendingUnbind: chain.pendingUnbind,
    local,
    matches: local ? local.publicKeyHash === chain.publicKeyHash : null
  };
}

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

async function eraAt(api: ApiPromise, blockHash?: string) {
  const hash = blockHash ?? (await api.rpc.chain.getBlockHash()).toHex();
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
  if (!chain.supported || chain.state === 'legacy') return call.signAsync(pair, { blockHash, era: MORTALITY_BLOCKS });
  const stored = await readStored(account);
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

async function submit(api: ApiPromise, extrinsic: SubmittableExtrinsic<'promise'>): Promise<PqcActionResult> {
  const hash = extrinsic.hash.toHex();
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
      if (result.isError) finish(() => reject(new Error(`Transaction submission failed: ${result.status.type}`)));
      if (!result.isFinalized) return;
      const blockHash = result.status.asFinalized.toHex();
      if (result.dispatchError) finish(() => reject(new Error(dispatchErrorText(api, result.dispatchError as never))));
      else finish(() => resolve({ hash, blockHash, status: 'finalized' }));
    }).then((stop) => {
      unsubscribe = stop;
      if (settled) stop();
    }).catch((error: unknown) => finish(() => reject(error instanceof Error ? error : new Error('Transaction submission failed'))));
  });
}

async function withAccount<T>(id: string, run: (ctx: { api: ApiPromise; account: PublicAccount; pair: Pair; chain: PqcState }) => Promise<T>): Promise<T> {
  const account = await signingAccount(id);
  const release = acquireAccountLock(id);
  try {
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

/** tx.pqcKeys.<name>; checked by pqcSupported. */
function pqcTx(api: ApiPromise, name: string, ...args: unknown[]): SubmittableExtrinsic<'promise'> {
  return (api.tx as unknown as Record<string, Record<string, (...a: unknown[]) => SubmittableExtrinsic<'promise'>>>).pqcKeys![name]!(...args);
}

async function confirmChainKey(api: ApiPromise, accountId: string, publicKey: Uint8Array): Promise<void> {
  const after = await getPqcState(api, accountId);
  if (!after.supported || after.state !== 'hybrid' || after.publicKey !== u8aToHex(publicKey)) throw new Error('The chain does not show the new key; nothing was changed in the wallet');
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
    const result = await submit(api, await call.signAsync(pair, { era: MORTALITY_BLOCKS }));
    if (result.status === 'finalized') await confirmChainKey(api, account.accountId, publicKey);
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
    const { publicKey, proof } = await bindProof(api, pair.publicKey, stored.phrase, stored.index);
    const call = pqcTx(api, 'bindPqcKey', { MlDsa65: u8aToHex(publicKey) }, { MlDsa65: u8aToHex(proof) });
    const result = await submit(api, await call.signAsync(pair, { era: MORTALITY_BLOCKS }));
    if (result.status === 'finalized') await confirmChainKey(api, account.accountId, publicKey);
    return result;
  });
}

/**
 * Rotation (11.4 section 7). `nextIndex`: same phrase, index + 1, no new backup. `newPhrase`: a new,
 * confirmed phrase, key index 0. Either way the current key signs, and the wallet switches only after
 * the chain shows the new key.
 */
export async function rotatePqcKey(id: string, mode: { kind: 'nextIndex' } | { kind: 'newPhrase'; creationId: string; words: string[] }): Promise<PqcActionResult> {
  return withAccount(id, async ({ api, account, pair, chain }) => {
    if (!chain.supported || chain.state !== 'hybrid') throw new Error('This account has no post-quantum key to rotate');
    const stored = await readStored(account);
    if (!stored) throw new Error('Restore the current post-quantum phrase first');
    let next: StoredPqc;
    if (mode.kind === 'nextIndex') {
      next = { v: 1, phrase: stored.phrase, index: stored.index + 1 };
    } else {
      const backup = takeConfirmedBackup(mode.creationId, mode.words, account.id);
      if (backup.purpose !== 'rotate') throw new Error('This backup was made for a first binding');
      await assertUsablePqcPhrase(backup.phrase, account.id);
      next = { v: 1, phrase: backup.phrase, index: 0 };
    }
    const { publicKey, proof } = await bindProof(api, pair.publicKey, next.phrase, next.index);
    const call = pqcTx(api, 'rotatePqcKey', { MlDsa65: u8aToHex(publicKey) }, { MlDsa65: u8aToHex(proof) });
    const result = await submit(api, await signHybridWith(api, call, pair, stored, chain.publicKey));
    if (result.status !== 'finalized') {
      throw new Error('Rotation is not finalized yet; the wallet keeps the current key. Check the account state before trying again.');
    }
    await confirmChainKey(api, account.accountId, publicKey);
    await writeStored(account, next);
    return result;
  });
}

async function hybridAction(id: string, name: 'unbindPqcKey' | 'cancelUnbind'): Promise<PqcActionResult> {
  return withAccount(id, async ({ api, account, pair, chain }) => {
    if (!chain.supported || chain.state !== 'hybrid') throw new Error('This account has no post-quantum key');
    if (name === 'cancelUnbind' && chain.pendingUnbind === null) throw new Error('No recovery request is pending');
    const stored = await readStored(account);
    if (!stored) throw new Error('Restore the current post-quantum phrase first');
    return submit(api, await signHybridWith(api, pqcTx(api, name), pair, stored, chain.publicKey));
  });
}

async function recoveryAction(id: string, name: 'requestUnbind' | 'finishUnbind'): Promise<PqcActionResult> {
  return withAccount(id, async ({ api, pair, chain }) => {
    if (!chain.supported || chain.state !== 'hybrid') throw new Error('This account has no post-quantum key');
    if (name === 'requestUnbind' && chain.pendingUnbind !== null) throw new Error('A recovery request is already pending');
    if (name === 'finishUnbind') {
      if (chain.pendingUnbind === null) throw new Error('No recovery request is pending');
      const best = (await api.rpc.chain.getHeader()).number.toNumber();
      if (best < chain.pendingUnbind) throw new Error(`Recovery can finish from block ${chain.pendingUnbind}`);
    }
    // Sr25519 only: the runtime accepts these two calls without a PQC signature, as top-level calls.
    return submit(api, await pqcTx(api, name).signAsync(pair, { era: MORTALITY_BLOCKS }));
  });
}

export const unbindPqcKey = (id: string) => hybridAction(id, 'unbindPqcKey');
export const cancelPqcUnbind = (id: string) => hybridAction(id, 'cancelUnbind');
export const requestPqcUnbind = (id: string) => recoveryAction(id, 'requestUnbind');
export const finishPqcUnbind = (id: string) => recoveryAction(id, 'finishUnbind');
