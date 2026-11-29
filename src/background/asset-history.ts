import type { AssetHistoryEntry } from '../shared/chain';

export function normalizeAssetHistory(entries: AssetHistoryEntry[]): AssetHistoryEntry[] {
  return entries.map((entry) => entry.operation === 'create' && entry.stage === 'create' && entry.status === 'finalized'
    ? { ...entry, status: 'metadataRequired' }
    : entry);
}

export function assetHistoryDirection(entry: AssetHistoryEntry, accountId: string): 'in' | 'out' | 'neutral' {
  if (entry.operation === 'mint' || (entry.operation === 'transfer' && entry.recipient === accountId)) return 'in';
  if (entry.operation === 'burn' || entry.operation === 'transfer') return 'out';
  return 'neutral';
}
