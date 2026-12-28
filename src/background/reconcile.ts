export function reconciliationScanUntil(finalizedNumber: number, expiresAfter?: number): number {
  return expiresAfter === undefined ? finalizedNumber : Math.min(finalizedNumber, expiresAfter);
}

export function reconciliationExpired(finalizedNumber: number, expiresAfter?: number): boolean {
  return expiresAfter !== undefined && finalizedNumber > expiresAfter;
}

/**
 * Entries to look up in the finalized blocks: the pending ones first, then the dropped ones whose lifetime has not been
 * scanned to its end (entries of releases up to 0.7.32, which dropped a payment as soon as one node refused it).
 */
export function awaitsReconciliation<T extends { status: string; blockHash?: string | null; expiresAfter?: number; lastCheckedNumber?: number }>(entries: T[]): T[] {
  return [
    ...entries.filter((entry) => entry.status === 'pending'),
    ...entries.filter((entry) => entry.status === 'dropped' && !entry.blockHash && entry.expiresAfter !== undefined && (entry.lastCheckedNumber ?? 0) < entry.expiresAfter)
  ];
}
