import { GENESIS_HASH } from '../shared/network';
import { BURN_WORD, isBurn, REVIEW_OVER, type BurnConfirmation, type ReviewStamp } from '../shared/chain';

/**
 * One review, one signature. The background keeps every preview it gave to the wallet page under a one-time
 * number; signing takes it from here, not from the message, and uses it up. The list lives in memory only, like
 * the key of the unlocked vault: after a restart every number is unknown and the payment is reviewed again.
 */
export type ReviewKind = 'payment' | 'batch' | 'asset' | 'metadata';

interface Entry {
  kind: ReviewKind;
  preview: { fee: string } & ReviewStamp;
  /** The stored operation a review belongs to, when it is not all in the preview. */
  subject?: string;
}

const MAX_OPEN = 100;
const open = new Map<string, Entry>();
const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

export function issueReview<T extends { fee: string }>(kind: ReviewKind, sender: string, preview: T, subject?: string): T & ReviewStamp {
  const stamped = { ...preview, reviewId: crypto.randomUUID(), sender: sender.toLowerCase(), genesis: GENESIS_HASH.toLowerCase() };
  open.set(stamped.reviewId, { kind, preview: copy(stamped), subject });
  if (open.size > MAX_OPEN) open.delete(open.keys().next().value!);
  return stamped;
}

/** The person left the review without signing. */
export function dropReview(reviewId: string): void {
  open.delete(reviewId);
}

/** The word was typed on this review of a burn, for this amount. */
export function assertBurnConfirmed(confirmed: { amount: string } & ReviewStamp, burn: BurnConfirmation): void {
  if (burn.word !== BURN_WORD) throw new Error(`Type ${BURN_WORD} to confirm`);
  if (burn.amount !== confirmed.amount) throw new Error('The amount changed after review; review the burn again');
  if (burn.reviewId !== confirmed.reviewId) throw new Error('This confirmation belongs to another review; review the burn again');
}

/** Tokens go to the zero account, by Burn or by Send, only with the word typed on that review. */
export function assertTokenBurnConfirmed(confirmed: { recipient?: string; amount: string } & ReviewStamp, burn?: BurnConfirmation): void {
  if (!isBurn(confirmed.recipient)) {
    if (burn) throw new Error('This operation is not a burn; review it again');
    return;
  }
  if (!burn) throw new Error('Tokens sent to the zero (burn) address are destroyed for good; review the burn first');
  assertBurnConfirmed(confirmed, burn);
}

export interface OpenReview<T> {
  /** What the wallet itself calculated for this review. */
  preview: T & ReviewStamp;
  /** The review was made for this account, on this network. */
  assertFor(accountId: string, genesis?: string): void;
  /** Right before signing: checks again and uses the review up. The second caller gets an error. */
  take(accountId: string, genesis: string): void;
}

export function openReview<T extends { fee: string }>(kind: ReviewKind, stamp: ReviewStamp | undefined, maxFee: string, subject?: string): OpenReview<T> {
  const id = stamp?.reviewId;
  const find = (): Entry => {
    const entry = typeof id === 'string' ? open.get(id) : undefined;
    if (!entry || entry.kind !== kind || entry.subject !== subject) throw new Error(REVIEW_OVER);
    return entry;
  };
  const { preview } = find();
  if (/^\d+$/.test(maxFee) && BigInt(maxFee) > BigInt(preview.fee)) throw new Error('The fee limit is not the one of the review; review the payment again');
  const assertFor = (accountId: string, genesis: string = GENESIS_HASH) => {
    if (preview.sender !== accountId.toLowerCase()) throw new Error('This review was made for another account; review the payment again');
    if (preview.genesis !== genesis.toLowerCase()) throw new Error('This review was made on another network; review the payment again');
  };
  return {
    preview: copy(preview) as unknown as T & ReviewStamp,
    assertFor,
    take(accountId, genesis) {
      find();
      assertFor(accountId, genesis);
      open.delete(id!);
    }
  };
}
