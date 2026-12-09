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
  | { supported: false }
  | (PqcBase & { state: 'legacy'; matches: null })
  | (PqcBase & { state: 'hybrid'; publicKeyHash: string; boundAt: number; deposit: string; pendingUnbind: number | null; matches: boolean | null });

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
  | { type: 'pqc.rotate'; request: { id: string; mode: { kind: 'nextIndex' } | { kind: 'newPhrase'; creationId: string; words: string[] } } }
  | { type: 'pqc.unbind'; request: { id: string } }
  | { type: 'pqc.requestUnbind'; request: { id: string } }
  | { type: 'pqc.cancelUnbind'; request: { id: string } }
  | { type: 'pqc.finishUnbind'; request: { id: string } };

export type PqcResponse<T> = { ok: true; data: T } | { ok: false; error: string };
