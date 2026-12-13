import { blake2AsHex } from '@polkadot/util-crypto';

export function reconciliationScanUntil(finalizedNumber: number, expiresAfter?: number): number {
  return expiresAfter === undefined ? finalizedNumber : Math.min(finalizedNumber, expiresAfter);
}

export function reconciliationExpired(finalizedNumber: number, expiresAfter?: number): boolean {
  return expiresAfter !== undefined && finalizedNumber > expiresAfter;
}

/** The parts of a block extrinsic that reconciliation reads (polkadot.js GenericExtrinsic). */
export interface ExtrinsicLike {
  hash: { toHex(): string };
  isSigned: boolean;
  signer: { isId?: boolean; asId?: { toHex(): string }; toHex(): string };
  nonce: { toNumber(): number };
  method: { toU8a(): Uint8Array };
}

export interface ReconcileTarget {
  hash: string;
  /** Account ID hex of the signer. */
  sender?: string | null;
  nonce?: number;
  callHash?: string;
}

export type BlockMatch =
  | { kind: 'hash'; index: number }
  /** Same sender, nonce and call, other bytes: someone with the classical key signed the call again. */
  | { kind: 'resigned'; index: number; hash: string }
  /** Same sender and nonce, other call: this transaction can no longer be included. */
  | { kind: 'replaced'; index: number; hash: string };

export const callHashOf = (method: { toU8a(): Uint8Array }): string => blake2AsHex(method.toU8a(), 256);

function signerHex(signer: ExtrinsicLike['signer']): string {
  return (signer.isId && signer.asId ? signer.asId.toHex() : signer.toHex()).toLowerCase();
}

/** Finds the entry in a block by hash, then by (sender, nonce). Entries without a nonce match by hash only. */
export function matchInBlock(extrinsics: readonly ExtrinsicLike[], target: ReconcileTarget): BlockMatch | undefined {
  const byHash = extrinsics.findIndex((item) => item.hash.toHex() === target.hash);
  if (byHash >= 0) return { kind: 'hash', index: byHash };
  if (target.nonce === undefined || !target.sender) return undefined;
  const sender = target.sender.toLowerCase();
  const index = extrinsics.findIndex((item) => item.isSigned && signerHex(item.signer) === sender && item.nonce.toNumber() === target.nonce);
  if (index < 0) return undefined;
  const item = extrinsics[index]!;
  const sameCall = target.callHash !== undefined && callHashOf(item.method) === target.callHash;
  return { kind: sameCall ? 'resigned' : 'replaced', index, hash: item.hash.toHex() };
}

/**
 * Status of an entry that was not found before its mortality ended. If the account's nonce moved past the
 * signed nonce, something used that nonce: report `unknown` instead of suggesting to send again.
 */
export function expiredStatus(signedNonce: number | undefined, chainNonce: number | undefined): 'dropped' | 'unknown' {
  return signedNonce !== undefined && chainNonce !== undefined && chainNonce > signedNonce ? 'unknown' : 'dropped';
}

export const RESIGNED_NOTE = (hash: string) => `Included as a different copy (${hash}) with the same nonce and call. This wallet did not send that copy: someone else may hold this account's key.`;
export const REPLACED_NOTE = (hash: string) => `The nonce of this transaction was used by another transaction from this account (${hash}). Check the account before sending again.`;
export const UNKNOWN_NOTE = 'The nonce of this transaction was used on chain, but the wallet did not find it. Check the account in the explorer before sending again.';
