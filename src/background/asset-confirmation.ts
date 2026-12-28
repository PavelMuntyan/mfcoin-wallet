import type { AssetPreview } from '../shared/chain';

// D-02: every asset operation is signed only if a fresh preview still matches what the
// user reviewed. Balances and fees may move (the fee is bounded by maxFee separately),
// but nothing that decides what the transaction does may change.
const SIGNED_FIELDS = ['operation', 'assetId', 'amount', 'recipient', 'name', 'symbol', 'decimals', 'logoMime', 'logoData', 'website', 'xHandle', 'admin', 'freezer'] as const;

export function assertPreviewMatches(confirmed: AssetPreview | undefined, current: AssetPreview): void {
  if (!confirmed) throw new Error('Review the operation before signing');
  for (const field of SIGNED_FIELDS) {
    if ((confirmed[field] ?? null) !== (current[field] ?? null)) {
      throw new Error('Asset operation details changed after review; review the operation again');
    }
  }
}

export const assertCreatePreviewMatches = assertPreviewMatches;

/** More decimals than this cannot be shown, so an amount in such a token is never signed. */
export const MAX_ASSET_DECIMALS = 18;

export function assertDecimalsShown(decimals: number): void {
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > MAX_ASSET_DECIMALS) {
    throw new Error(`This token uses ${decimals} decimals. The wallet supports up to ${MAX_ASSET_DECIMALS}, so it cannot show the amount and will not sign it`);
  }
}

const ZERO_ACCOUNT = `0x${'00'.repeat(32)}`;

/** set_team is signed by the asset owner on chain; the issuer alone is not enough. */
export function assertCanLockMint(asset: { issuer: string; owner: string }, sender: string): void {
  if (asset.issuer === ZERO_ACCOUNT) throw new Error('Additional mint is already off for this token');
  if (asset.owner !== sender) throw new Error('Only the asset owner can turn additional mint off');
  if (asset.issuer !== sender) throw new Error('Only an owner who is also the issuer can turn additional mint off here');
}

/** clear_metadata is signed by the asset owner on chain, whoever the issuer is. */
export function assertCanClearMetadata(asset: { owner: string; supply: bigint }, sender: string): void {
  if (asset.owner !== sender) throw new Error('Only the asset owner can clear its name, symbol and decimals');
  if (asset.supply !== 0n) throw new Error('Burn all remaining supply before clearing the token details');
}
