import type { AssetPreview } from '../shared/chain';

export function assertCreatePreviewMatches(confirmed: AssetPreview | undefined, current: AssetPreview): void {
  if (!confirmed || confirmed.operation !== 'create') return;
  if (current.operation !== 'create'
    || current.assetId !== confirmed.assetId
    || current.name !== confirmed.name
    || current.symbol !== confirmed.symbol
    || current.decimals !== confirmed.decimals) {
    throw new Error('ID актива или параметры создания изменились после проверки; проверьте операцию заново');
  }
}
