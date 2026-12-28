import type { AssetHistoryEntry, CheckView, HistoryEntry, RefusedCheck } from '../shared/chain';
import { patchAssetHistory, readAssetHistory, reconcilePendingAssets } from './assets';
import { isUnreadable, patchHistory, readHistory, reconcilePending } from './chain';
import { MORTALITY_BLOCKS } from './lookup';

// The transactions of an account that a node refused: while their blocks are checked, and then until the user closes the result.

const shown = (entry: { refused?: RefusedCheck }) => Boolean(entry.refused && !entry.refused.closed);

function view(entry: HistoryEntry | AssetHistoryEntry, details: Pick<CheckView, 'kind' | 'amount'> & Partial<CheckView>): CheckView {
  const { endpoint: _endpoint, closed: _closed, ...check } = entry.refused!;
  const last = entry.expiresAfter ?? 0;
  const first = entry.firstBlock ?? last - MORTALITY_BLOCKS + 1;
  const total = last - first + 1;
  return {
    ...check,
    ...details,
    hash: entry.hash,
    timestamp: entry.timestamp,
    recipient: entry.recipient,
    blockNumber: entry.blockNumber,
    error: entry.error,
    checked: Math.min(total, Math.max(0, (entry.lastCheckedNumber ?? 0) - first + 1)),
    total,
    offline: check.state === 'checking' && isUnreadable(entry.hash)
  };
}

export async function getChecks(accountId: string): Promise<CheckView[]> {
  void reconcilePending();
  void reconcilePendingAssets();
  const [native, assets] = await Promise.all([readHistory(), readAssetHistory()]);
  const newest = Math.max(0, ...native.filter((entry) => entry.sender === accountId).map(({ timestamp }) => timestamp), ...assets.filter((entry) => entry.accountId === accountId).map(({ timestamp }) => timestamp));
  return [
    ...native.filter((entry) => entry.sender === accountId && shown(entry)).map((entry) => view(entry, entry.kind === 'multisend'
      ? { kind: 'multisend', amount: entry.assetId === undefined ? entry.amount : entry.assetAmount || '0', recipients: entry.recipients, assetId: entry.assetId, symbol: entry.assetSymbol, decimals: entry.assetDecimals }
      : { kind: entry.request || 'transfer', amount: entry.amount })),
    ...assets.filter((entry) => entry.accountId === accountId && shown(entry)).map((entry) => view(entry, {
      kind: 'asset', amount: entry.amount || '0', operation: entry.operation, stage: entry.stage, assetId: entry.assetId, name: entry.name, symbol: entry.symbol, decimals: entry.decimals
    }))
  ].map((check) => ({ ...check, superseded: check.timestamp < newest })).sort((a, b) => b.timestamp - a.timestamp);
}

/** Only a final result can be closed. */
export async function closeCheck(accountId: string, hash: string): Promise<void> {
  const close = (entry: HistoryEntry | AssetHistoryEntry) => ({ refused: { ...entry.refused!, closed: true } });
  const closable = (entry: HistoryEntry | AssetHistoryEntry) => entry.hash === hash && shown(entry) && entry.refused!.state !== 'checking';
  const native = (await readHistory()).find((entry) => entry.sender === accountId && closable(entry));
  if (native) await patchHistory(hash, native.status, close);
  const asset = (await readAssetHistory()).find((entry) => entry.accountId === accountId && closable(entry));
  if (asset) await patchAssetHistory(hash, asset.status, close);
}
