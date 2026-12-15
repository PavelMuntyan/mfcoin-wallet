// Hybrid accounts on chain, roadmap stage 11.3/11.4. Ported from @mfcoin/mfc20/pqc (SDK 0.4.0) without
// Node dependencies; the encoding test in tests/pqc.test.mjs pins both to the same bytes.
// On a runtime without the pqcKeys pallet (Main Net today) `pqcSupported` is false and nothing here
// is offered to the user.
import type { ApiPromise } from '@polkadot/api';
import type { SubmittableExtrinsic } from '@polkadot/api/types';
import { u8aToHex } from '@polkadot/util';
import { blake2AsHex, blake2AsU8a } from '@polkadot/util-crypto';
import { ML_DSA_65_PUBLIC_KEY_BYTES, ML_DSA_65_SIGNATURE_BYTES } from './mldsa';

export const PQC_CONTEXT_BIND = 'mfcoin/pqc-bind/v1';
export const PQC_CONTEXT_TX = 'mfcoin/tx/v1';

/** polkadot.js registration of the CheckPqcSignature extension; harmless on a runtime without it. */
export const PQC_API_OPTIONS = {
  types: { PqcSignatureEnc: { _enum: { MlDsa65: 'Bytes' } } },
  signedExtensions: { CheckPqcSignature: { extrinsic: { pqcSignature: 'Option<PqcSignatureEnc>' }, payload: {} } }
};

export type PqcState =
  | { supported: false }
  | { supported: true; state: 'legacy'; bindingClosed: boolean | null }
  | {
    supported: true; state: 'hybrid'; scheme: string; publicKey: string; publicKeyHash: string; boundAt: number; deposit: string; bindingClosed: boolean | null; pendingUnbind: number | null;
    /** Spec 1.1; null on a runtime without the storage item. */
    recoveryDisabled: boolean | null;
    /** Spec 1.1: first block of a new recovery request after a cancellation, or null. */
    nextUnbindRequest: number | null;
  };

/* eslint-disable @typescript-eslint/no-explicit-any */
type AnyApi = ApiPromise & { query: any; tx: any };

export function pqcSupported(api: ApiPromise): boolean {
  const a = api as AnyApi;
  return Boolean(a.query.pqcKeys?.pqcKeys && a.tx.pqcKeys);
}

export async function getPqcState(api: ApiPromise, accountId: string): Promise<PqcState> {
  const query = (api as AnyApi).query.pqcKeys;
  if (!query?.pqcKeys) return { supported: false };
  const [record, closed, pending, disabled, nextRequest] = await Promise.all([
    query.pqcKeys(accountId),
    query.bindingClosed ? query.bindingClosed() : null,
    query.pendingUnbind ? query.pendingUnbind(accountId) : null,
    query.recoveryDisabled ? query.recoveryDisabled(accountId) : null,
    query.nextUnbindRequest ? query.nextUnbindRequest(accountId) : null
  ]);
  const bindingClosed = closed === null ? null : Boolean(closed.isTrue);
  if (!record.isSome) return { supported: true, state: 'legacy', bindingClosed };
  const { public: key, boundAt, deposit } = record.unwrap();
  const raw: Uint8Array = key.value.toU8a(true);
  return {
    supported: true,
    state: 'hybrid',
    scheme: String(key.type),
    publicKey: u8aToHex(raw),
    publicKeyHash: pqcPublicKeyHash(raw),
    boundAt: boundAt.toNumber(),
    deposit: deposit.toString(),
    bindingClosed,
    pendingUnbind: pending?.isSome ? pending.unwrap().toNumber() : null,
    recoveryDisabled: disabled === null ? null : Boolean(disabled.isSome),
    nextUnbindRequest: nextRequest?.isSome ? nextRequest.unwrap().toNumber() : null
  };
}

/** Pending recovery requests of many accounts in one batched storage query; empty without the pallet. */
export async function pendingUnbinds(api: ApiPromise, accountIds: string[]): Promise<Array<number | null>> {
  const query = (api as AnyApi).query.pqcKeys;
  if (!query?.pendingUnbind || !accountIds.length) return accountIds.map(() => null);
  const values = await query.pendingUnbind.multi(accountIds);
  return values.map((value: { isSome: boolean; unwrap(): { toNumber(): number } }) => value.isSome ? value.unwrap().toNumber() : null);
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

function exact(value: Uint8Array, length: number, label: string): Uint8Array {
  if (value.length !== length) throw new Error(`${label} must be ${length} bytes`);
  return value;
}

/** SCALE(genesis_hash, account_id, PqcPublicKey::MlDsa65(key)), signed with PQC_CONTEXT_BIND. */
/** SCALE of `PqcPublicKey::MlDsa65(key)`: variant 0, compact length 1952 (0x81 0x1e), key. */
export function pqcPublicKeyScale(publicKey: Uint8Array): Uint8Array {
  exact(publicKey, ML_DSA_65_PUBLIC_KEY_BYTES, 'Public key');
  return concat(Uint8Array.of(0, 0x81, 0x1e), publicKey);
}

/** The fingerprint the pallet reports in KeyBound/KeyRotated: blake2_256 of the SCALE-encoded key (V11-03). */
export const pqcPublicKeyHash = (publicKey: Uint8Array): string => blake2AsHex(pqcPublicKeyScale(publicKey), 256);

export function pqcBindMessage(api: ApiPromise, accountId: Uint8Array, publicKey: Uint8Array): Uint8Array {
  exact(publicKey, ML_DSA_65_PUBLIC_KEY_BYTES, 'Public key');
  exact(accountId, 32, 'Account ID');
  const length = api.createType('Compact<u32>', publicKey.length).toU8a();
  return concat(api.genesisHash.toU8a(), accountId, Uint8Array.of(0), length, publicKey);
}

type Encoded = [Uint8Array[], Uint8Array[]];
interface ExtOptions { specVersion: number; transactionVersion: number; nonce: number; era: { toU8a(): Uint8Array }; eraHash: { toU8a(): Uint8Array }; tip: bigint }
const LATER_EXTENSIONS: Record<string, (api: ApiPromise, o: ExtOptions) => Encoded> = {
  CheckNonZeroSender: () => [[], []],
  CheckWeight: () => [[], []],
  WeightReclaim: () => [[], []],
  StorageWeightReclaim: () => [[], []],
  CheckSpecVersion: (api, o) => [[], [api.createType('u32', o.specVersion).toU8a()]],
  CheckTxVersion: (api, o) => [[], [api.createType('u32', o.transactionVersion).toU8a()]],
  CheckGenesis: (api) => [[], [api.genesisHash.toU8a()]],
  CheckMortality: (_api, o) => [[o.era.toU8a()], [o.eraHash.toU8a()]],
  CheckEra: (_api, o) => [[o.era.toU8a()], [o.eraHash.toU8a()]],
  CheckNonce: (api, o) => [[api.createType('Compact<u32>', o.nonce).toU8a()], []],
  ChargeTransactionPayment: (api, o) => [[api.createType('Compact<u128>', o.tip).toU8a()], []],
  CheckMetadataHash: () => [[Uint8Array.of(0)], [Uint8Array.of(0)]]
};

/**
 * Extensions the ML-DSA signature must cover. Without one of them the signature would not bind the runtime
 * version, the chain, the lifetime, the nonce or the tip: refuse to sign rather than sign less.
 */
const REQUIRED_EXTENSIONS: Array<string | string[]> = ['CheckSpecVersion', 'CheckTxVersion', 'CheckGenesis', ['CheckMortality', 'CheckEra'], 'CheckNonce', 'ChargeTransactionPayment'];

/** blake2_256(account ‖ 0u8 ‖ call ‖ explicit ‖ implicit) over the extensions after CheckPqcSignature. */
export function pqcTransactionMessage(api: ApiPromise, accountId: Uint8Array, call: SubmittableExtrinsic<'promise'>, options: { nonce: number; era: ExtOptions['era']; eraHash: ExtOptions['eraHash']; tip?: bigint }): Uint8Array {
  const names = api.registry.signedExtensions;
  const at = names.indexOf('CheckPqcSignature');
  if (at < 0) throw new Error('This runtime has no CheckPqcSignature extension');
  const o: ExtOptions = {
    specVersion: Number(api.runtimeVersion.specVersion.toString()),
    transactionVersion: Number(api.runtimeVersion.transactionVersion.toString()),
    nonce: options.nonce,
    era: options.era,
    eraHash: options.eraHash,
    tip: options.tip ?? 0n
  };
  const later = names.slice(at + 1);
  for (const required of REQUIRED_EXTENSIONS) {
    const options = Array.isArray(required) ? required : [required];
    if (!options.some((name) => later.includes(name))) throw new Error(`Missing transaction extension after CheckPqcSignature: ${options.join(' or ')}`);
  }
  const explicit: Uint8Array[] = [];
  const implicit: Uint8Array[] = [];
  for (const name of later) {
    const encode = LATER_EXTENSIONS[name];
    if (!encode) throw new Error(`Unknown transaction extension after CheckPqcSignature: ${name}`);
    const [e, i] = encode(api, o);
    explicit.push(...e);
    implicit.push(...i);
  }
  return blake2AsU8a(concat(exact(accountId, 32, 'Account ID'), Uint8Array.of(0), call.method.toU8a(), ...explicit, ...implicit), 256);
}

export function pqcSignatureOption(signature: Uint8Array): { MlDsa65: string } {
  return { MlDsa65: u8aToHex(exact(signature, ML_DSA_65_SIGNATURE_BYTES, 'ML-DSA signature')) };
}

/**
 * A rotation stored as pending before it was sent (11.4 section 7). `promote`: the chain shows the new key.
 * `drop`: the chain still shows the old key and the rotation's lifetime is over. Otherwise keep waiting.
 */
export function rotationOutcome(chainKey: string, currentKey: string, pendingKey: string, finalizedNumber: number, expiresAfter: number): 'promote' | 'keep' | 'drop' {
  if (chainKey === pendingKey) return 'promote';
  if (chainKey === currentKey && finalizedNumber > expiresAfter) return 'drop';
  return 'keep';
}
