// How a failed submission is recorded. The node answers some RPC errors only when the transaction did not enter
// the pool (substrate author errors): bad format 1001, verification error 1002 (the node could not decode it),
// invalid 1010, unknown validity 1011, too low priority 1014, immediately dropped 1016. The
// entry is "dropped" and the account is free for the next transaction; the blocks are still checked for it until its
// lifetime ends (awaitsReconciliation), because this is the word of one node. Any other error (network, already imported
// 1013, temporarily banned 1012) leaves it "pending" until reconciliation finds or expires it.
const NOT_IN_POOL = /^(1001|1002|1010|1011|1014|1016):/;

export function submissionFailure(error: unknown): { status: 'pending' | 'dropped'; error: string } {
  const message = error instanceof Error ? error.message : '';
  if (!NOT_IN_POOL.test(message)) return { status: 'pending', error: message || 'Transaction status is temporarily unavailable' };
  const short = message.split('\n')[0]!.slice(0, 200);
  // A later runtime with post-quantum accounts: an account with a bound ML-DSA key needs a hybrid signature.
  const hint = /bad signature/i.test(message)
    ? ' If this account has a post-quantum key bound, this wallet version cannot sign for it.'
    : message.startsWith('1002:') ? ' The network runtime may be newer than this wallet; update the wallet.' : '';
  return { status: 'dropped', error: `The network refused the transaction (${short}).${hint}` };
}
