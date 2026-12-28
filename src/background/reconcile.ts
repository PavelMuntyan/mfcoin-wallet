export function reconciliationScanUntil(finalizedNumber: number, expiresAfter?: number): number {
  return expiresAfter === undefined ? finalizedNumber : Math.min(finalizedNumber, expiresAfter);
}

export function reconciliationExpired(finalizedNumber: number, expiresAfter?: number): boolean {
  return expiresAfter !== undefined && finalizedNumber > expiresAfter;
}

/**
 * Entries to look up in the finalized blocks: the pending ones first, then the dropped ones whose lifetime has not been
 * scanned to its end. One node's refusal does not prove that a signed transaction stayed out of every block.
 */
export function awaitsReconciliation<T extends { status: string; expiresAfter?: number; lastCheckedNumber?: number }>(entries: T[]): T[] {
  return [
    ...entries.filter((entry) => entry.status === 'pending'),
    ...entries.filter((entry) => entry.status === 'dropped' && entry.expiresAfter !== undefined && (entry.lastCheckedNumber ?? 0) < entry.expiresAfter)
  ];
}
