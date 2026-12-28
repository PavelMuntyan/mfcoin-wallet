import type { BalanceView, ProvenBalanceView } from '../shared/chain';
import { blockNumber, formatMfc } from './format';

/** A new block needs a moment to become final and proven: no warning about another number from the node before this. */
export const PROOF_WAIT_MS = 2 * 60_000;
/** While the node differs, node and proof are asked again: often during the wait, rarely after it. */
export const RECHECK_MS = 20_000;
export const RECHECK_LATE_MS = 60_000;

export interface BalanceCardView {
  /** The large number in base units; '' while there is none. */
  shown: string;
  /** The large number (or its place) is not proven, so it is not in the accent colour. */
  unproven: boolean;
  /** The line under the number; '' for none. */
  proofText: string;
  /** What the node says, when that is not the proven number. */
  nodeDiffers: boolean;
}

/** `node`: '' until the node answered. */
export function balanceCard(node: string, proof: ProvenBalanceView | undefined): BalanceCardView {
  if (proof?.status === 'proven') {
    return {
      shown: proof.free,
      unproven: false,
      proofText: `Proven by the validators at block ${blockNumber(proof.block)}`,
      nodeDiffers: Boolean(node) && node !== proof.free
    };
  }
  const view = { shown: node, nodeDiffers: false };
  // No light client for this network: there is nothing to wait for, the node's number is all there is.
  if (proof?.status === 'unavailable') return { ...view, unproven: false, proofText: '' };
  if (!proof) return { ...view, unproven: true, proofText: node ? 'Not proven yet: this is what the node says. Checking…' : 'Checking the balance…' };
  return { ...view, unproven: true, proofText: proof.status === 'unproven' && node ? 'Not proven: this is only what the node says' : '' };
}

/** The node's number that is not the proven one, followed until it is proven, or contradicted by a later proof. */
export interface NodeClaim {
  provenFree: string;
  since: number;
  /** The proof that was there when the claim was tied to a block. */
  provenBlock: number;
  /** The final state of this block must contain the node's number. Undefined while the node is not ahead of the proof. */
  block?: number;
  contradicted: boolean;
}

/**
 * Called for every new answer of the node or proof. Only evidence contradicts the node: a later proof that succeeded, for
 * a block that should contain the node's number, with the proven number still unmoved. A failed or older proof is none.
 * When the proven number moves (a payment, a miner), the claim starts again; another number from the node alone does
 * not restart it.
 */
export function nextClaim(previous: NodeClaim | undefined, node: BalanceView | undefined, nodeFailed: boolean, proof: ProvenBalanceView | undefined, now: number): NodeClaim | undefined {
  if (!node || proof?.status !== 'proven' || node.free === proof.free) return undefined;
  const claim = previous?.provenFree === proof.free ? previous : undefined;
  // The last request to the node failed: its number is old, nothing new follows from it.
  if (nodeFailed) return claim;
  // An answer from a block the proof has already reached is only late. A newer one can be checked.
  const anchor = node.block !== undefined && node.block > proof.block ? { block: node.block, provenBlock: proof.block } : undefined;
  if (!claim) return { provenFree: proof.free, since: now, provenBlock: proof.block, contradicted: false, ...anchor };
  if (claim.contradicted) return claim;
  if (claim.block === undefined) return anchor ? { ...claim, ...anchor } : claim;
  return proof.block > claim.provenBlock && proof.block >= claim.block ? { ...claim, contradicted: true } : claim;
}

export function nodeWaitingText(node: string): string {
  return `Node: ${formatMfc(node)}. Waiting for the proof…`;
}

export function nodeWarningText(node: string): string {
  return `The node reports a different balance: ${formatMfc(node)}. Do not rely on it, use the proven balance above.`;
}

/**
 * The proof to show after a new answer for the same account. A proven number stays, with its block, while a later
 * check only fails or answers for an older block: a node must not get its own number back by refusing to prove.
 * Two histories and a validator change this release cannot follow always win.
 */
export function nextProof(previous: ProvenBalanceView | undefined, next: ProvenBalanceView): ProvenBalanceView {
  if (previous?.status !== 'proven') return next;
  if (next.status === 'unproven' && !next.update) return previous;
  if (next.status === 'proven' && next.block < previous.block) return previous;
  return next;
}

/** The last proof of the open account. */
export interface AccountProof { accountId: string; view?: ProvenBalanceView }

/** Lists show the node's numbers: everything but the number proven for the open account is marked. */
export function needsUnprovenMark(proof: AccountProof | undefined, accountId: string, value: string): boolean {
  if (proof?.view?.status === 'unavailable') return false;
  return !(proof?.accountId === accountId && proof.view?.status === 'proven' && proof.view.free === value);
}
