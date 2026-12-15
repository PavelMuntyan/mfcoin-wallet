/** Restore searches key indexes 0..PQC_GAP_LIMIT for the bound key (11.4 section 6); rotation stays inside it. */
export const PQC_GAP_LIMIT = 20;

export interface PqcLocalKey {
  index: number;
  publicKeyHash: string;
}

interface PqcBase {
  supported: true;
  bestNumber: number;
  bindingClosed: boolean | null;
  watchOnly: boolean;
  /** Key from the phrase stored in this wallet, or null when none is stored. */
  local: PqcLocalKey | null;
}

export type PqcStatus =
  /** `storedKeyInactive`: this wallet holds a key the chain had bound, but the runtime has no pqcKeys pallet now. */
  | { supported: false; storedKeyInactive?: boolean }
  /** `storedKeyInactive`: the chain showed the stored key bound and now shows no key (rollback or unbind). */
  | (PqcBase & { state: 'legacy'; matches: null; storedKeyInactive: boolean })
  | (PqcBase & {
    state: 'hybrid'; publicKeyHash: string; boundAt: number; deposit: string; pendingUnbind: number | null; matches: boolean | null;
    /** Spec 1.1, null on runtimes without it. */
    recoveryDisabled: boolean | null;
    nextUnbindRequest: number | null;
    /** A rotation was sent and the chain does not show its key yet. */
    rotationPending: boolean;
  });

/** Pending recovery requests across every account in the wallet (watch-only included). */
export interface PqcAlerts {
  supported: boolean;
  bestNumber: number | null;
  alerts: Array<{ id: string; accountId: string; name: string; pendingUnbind: number }>;
}

/** What to do about a recovery request the owner did not make (finding H04c). */
export const PQC_RECOVERY_ADVICE = 'If you did not request this, someone has your account phrase. Cancel the request with the post-quantum key. '
  + 'If you then move your funds, first create a new account, send it a small amount, bind a post-quantum key there and wait until the binding is finalized; only then move the funds.';

/** How far a paged storage scan went: `complete: false` means the wallet's upper bound stopped it after `checked` entries. */
export interface PqcScanCoverage {
  checked: number;
  complete: boolean;
}

/**
 * Rights over the account created before binding that stay classical (finding H05, review gap N6). A list is `null`
 * when the pallet is missing on this network. The asset, approval and multisig maps are read in pages up to a
 * bound; if the bound is hit the lists hold what was found and the matching scan reports `complete: false`.
 */
export interface PqcPreBindRights {
  proxies: number | null;
  assetRoles: Array<{ assetId: number; roles: string[] }> | null;
  approvals: Array<{ assetId: number; delegate: string }> | null;
  /** Pending multisig operations this account approved (it is in their `approvals` list). */
  multisigApprovals: Array<{ multisig: string; callHash: string; approvals: number }> | null;
  assetScan: PqcScanCoverage | null;
  approvalScan: PqcScanCoverage | null;
  multisigScan: PqcScanCoverage | null;
}

/** What binding does not cover, shown before every binding (finding H05, spec section 6). */
export const PQC_PRE_BIND_NOTICE = 'Binding protects only transactions this account signs from now on. Rights given earlier stay classical: '
  + 'asset approvals (allowances) to other accounts, asset roles held by this account (owner, admin, issuer, freezer), '
  + 'proxies of this account and multisig operations it already approved. Whoever holds those rights can still use them with a classical signature. '
  + 'Revoke the ones you do not need before you bind (cancel approvals, hand over or drop roles, remove proxies, cancel pending multisig operations).';

export interface PqcBackupChallenge {
  creationId: string;
  accountId: string;
  purpose: 'bind' | 'rotate';
  words: string[];
  wordIndexes: number[];
}

export interface PqcActionResult {
  hash: string;
  blockHash: string | null;
  status: 'finalized' | 'pending';
}

export type PqcRequest =
  | { type: 'pqc.status'; request: { id: string } }
  | { type: 'pqc.createBackup'; request: { id: string; purpose: 'bind' | 'rotate' } }
  | { type: 'pqc.discardBackup' }
  | { type: 'pqc.bind'; request: { id: string; creationId: string; words: string[] } }
  | { type: 'pqc.bindStored'; request: { id: string } }
  | { type: 'pqc.import'; request: { id: string; phrase: string } }
  /** `password` is required for a rotation to the next index. */
  | { type: 'pqc.rotate'; request: { id: string; mode: { kind: 'nextIndex' } | { kind: 'newPhrase'; creationId: string; words: string[] }; password?: string } }
  | { type: 'pqc.unbind'; request: { id: string; password: string } }
  | { type: 'pqc.requestUnbind'; request: { id: string } }
  | { type: 'pqc.cancelUnbind'; request: { id: string } }
  | { type: 'pqc.finishUnbind'; request: { id: string; password: string } }
  | { type: 'pqc.setRecoveryAllowed'; request: { id: string; allowed: boolean; password: string } }
  | { type: 'pqc.allowLegacyDowngrade'; request: { id: string; password: string } }
  | { type: 'pqc.alerts' }
  | { type: 'pqc.preBindRights'; request: { id: string } };

export type PqcResponse<T> = { ok: true; data: T } | { ok: false; error: string };
