import { useEffect, useState } from 'react';
import { isBurn, type HistoryEntry } from '../shared/chain';
import { EXPLORER_WEB_URL } from '../shared/network';
import { formatAsset, formatMfc, historyTitle } from './format';
import { historyDays, historyDetail, historyRows, historySign, historyState, historyTime } from './history-view';
import { friendlyError, pendingError } from './messages';

function historyHref(entry: HistoryEntry): string {
  if (entry.hash) return `${EXPLORER_WEB_URL}/#/tx/${entry.hash}`;
  if (entry.blockNumber !== undefined) return `${EXPLORER_WEB_URL}/#/block/${entry.blockNumber}`;
  return `${EXPLORER_WEB_URL}/`;
}

export default function HistoryList({ entries, accountId }: { entries: HistoryEntry[]; accountId: string }) {
  // The side panel can stay open over midnight.
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);

  return (
    <div className="history-list">
      {historyDays(historyRows(entries, accountId), Math.max(now, Date.now())).map((day) => (
        <section key={day.title}>
          <h3>{day.title}</h3>
          {day.entries.map((entry) => {
            const detail = historyDetail(entry, accountId);
            const state = historyState(entry);
            const amount = entry.kind === 'multisend' && entry.assetId !== undefined ? formatAsset(entry.assetAmount || '0', entry.assetDecimals ?? 0, entry.assetSymbol || `#${entry.assetId}`) : formatMfc(entry.amount);
            return (
              <a className="history-entry" key={entry.id || entry.hash} href={historyHref(entry)} target="_blank" rel="noreferrer">
                <div><strong>{historyTitle(entry, accountId)}</strong><b>{historySign(entry, accountId)}{amount}</b></div>
                <p className="history-detail"><span title={detail.address}>{detail.text}</span><span>{historyTime(entry)} <span aria-hidden="true">↗</span></span></p>
                {state && <p className={`history-state${entry.status === 'pending' ? '' : ' is-failed'}`}>{state}</p>}
                {entry.error && <p className="history-error">{entry.status === 'pending' ? pendingError(entry.error, isBurn(entry.recipient)) : friendlyError(entry.error)}</p>}
              </a>
            );
          })}
        </section>
      ))}
    </div>
  );
}
