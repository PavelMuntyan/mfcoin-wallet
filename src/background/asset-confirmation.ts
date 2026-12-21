import type { AssetPreview } from '../shared/chain';

// D-02: every asset operation is signed only if a fresh preview still matches what the
// user reviewed. Balances and fees may move (the fee is bounded by maxFee separately),
// but nothing that decides what the transaction does may change.
const SIGNED_FIELDS = ['operation', 'assetId', 'amount', 'recipient', 'name', 'symbol', 'decimals', 'logoMime', 'logoData', 'website', 'xHandle'] as const;

export function assertPreviewMatches(confirmed: AssetPreview | undefined, current: AssetPreview): void {
  if (!confirmed) throw new Error('Review the operation before signing');
  for (const field of SIGNED_FIELDS) {
    if ((confirmed[field] ?? null) !== (current[field] ?? null)) {
      throw new Error('Asset operation details changed after review; review the operation again');
    }
  }
}

export const assertCreatePreviewMatches = assertPreviewMatches;
