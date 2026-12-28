import type { ProvenBalanceView } from '../shared/chain';
import { formatMfc } from './format';

/** A new block needs a moment to become final and proven. After this long another number from the node is a warning. */
export const PROOF_WAIT_MS = 2 * 60_000;
/** While the node differs, node and proof are asked again: often during the wait, rarely after the warning. */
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

export function blockNumber(block: number): string {
  return String(block).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

/** `node`: '' until the node answered. `nodeFailed`: its last answer was an error, so `node` may be old. */
export function balanceCard(node: string, nodeFailed: boolean, proof: ProvenBalanceView | undefined): BalanceCardView {
  if (proof?.status === 'proven') {
    return {
      shown: proof.free,
      unproven: false,
      proofText: `Proven by the validators at block ${blockNumber(proof.block)}`,
      nodeDiffers: Boolean(node) && !nodeFailed && node !== proof.free
    };
  }
  const view = { shown: node, nodeDiffers: false };
  // No light client for this network: there is nothing to wait for, the node's number is all there is.
  if (proof?.status === 'unavailable') return { ...view, unproven: false, proofText: '' };
  if (!proof) return { ...view, unproven: true, proofText: node ? 'Not proven yet: this is what the node says. Checking…' : 'Checking the balance…' };
  return { ...view, unproven: true, proofText: proof.status === 'unproven' && node ? 'Not proven: this is only what the node says' : '' };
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
