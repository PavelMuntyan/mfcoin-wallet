import type { RefusedCheck } from '../shared/chain';

// How a failed submission is recorded. The node answers some RPC errors only when the transaction did not enter
// its pool (substrate author errors): bad format 1001, verification error 1002 (the node could not decode it),
// invalid 1010, unknown validity 1011, too low priority 1014, immediately dropped 1016. This is the word of one node:
// the signed transaction can still reach a block until its lifetime ends. So the entry stays "pending", marked as
// refused, and the account is held until the blocks are checked (lookup.ts). Any other error (network, already imported
// 1013, temporarily banned 1012) leaves it "pending" too, without a refusal to show.
const NOT_IN_POOL = /^(1001|1002|1010|1011|1014|1016):\s*/;

export interface Unsettled {
  status: 'pending';
  error?: string;
  refused?: RefusedCheck;
}

export function submissionFailure(error: unknown, endpoint?: string): Unsettled {
  const message = error instanceof Error ? error.message : '';
  const code = message.match(NOT_IN_POOL)?.[1];
  if (!code) return { status: 'pending', error: message || 'Transaction status is temporarily unavailable' };
  const text = message.split('\n')[0]!.replace(NOT_IN_POOL, '').replace(/^Invalid Transaction:\s*/, '').slice(0, 160);
  const answer = /runtime error|wasm/i.test(message) ? 'The node could not verify the transaction' : text;
  // An account with a bound ML-DSA key needs a hybrid signature.
  const hint = /bad signature/i.test(message) ? 'If this account has a post-quantum key bound, this wallet version cannot sign for it.' : undefined;
  return { status: 'pending', refused: { state: 'checking', answer: `${answer} (${code})`, ...(hint ? { hint } : {}), ...(endpoint ? { endpoint } : {}) } };
}

/** The node had the transaction and gave it up (Dropped, Invalid, Usurped). After FinalityTimeout it still is in a block. */
export function submissionGivenUp(type: string, endpoint?: string): Unsettled {
  return type === 'FinalityTimeout' ? { status: 'pending' } : { status: 'pending', refused: { state: 'checking', answer: type, ...(endpoint ? { endpoint } : {}) } };
}
