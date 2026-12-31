import { useEffect, useRef, useState } from 'react';
import type { BalanceView, ProvenBalanceView } from '../shared/chain';
import { balanceCard, nextClaim, nodeWaitingText, nodeWarningText, PROOF_WAIT_MS, RECHECK_LATE_MS, RECHECK_MS, type NodeClaim } from './balance-view';
import { formatMfc, formatMfcBalance } from './format';
import { friendlyError } from './messages';
import { AlarmNotice, UpdateNotice } from './ProvenNotices';

interface Props {
  /** What the node says; undefined until it answered. */
  node?: BalanceView;
  proof?: ProvenBalanceView;
  loadError: string;
  /** Another view is open: only the warnings are shown, and the balance is still followed. */
  warningsOnly?: boolean;
  onRefresh(): void;
}

/** The balance of one account: the large number is the proven one as soon as there is a proof. */
export default function BalanceCard({ node, proof, loadError, warningsOnly, onRefresh }: Props) {
  const free = node?.free ?? '';
  const nodeFailed = Boolean(loadError);
  const card = balanceCard(free, proof);
  const { nodeDiffers } = card;
  const [claim, setClaim] = useState<NodeClaim>();
  const [waited, setWaited] = useState(false);
  const refresh = useRef(onRefresh);
  refresh.current = onRefresh;

  useEffect(() => setClaim((previous) => nextClaim(previous, node, nodeFailed, proof, Date.now())), [node, nodeFailed, proof]);

  const since = claim?.since;
  useEffect(() => {
    if (since === undefined) return;
    const timer = setTimeout(() => setWaited(true), Math.max(0, since + PROOF_WAIT_MS - Date.now()));
    return () => { clearTimeout(timer); setWaited(false); };
  }, [since]);

  useEffect(() => {
    if (!nodeDiffers) return;
    const timer = setInterval(() => refresh.current(), waited ? RECHECK_LATE_MS : RECHECK_MS);
    return () => clearInterval(timer);
  }, [nodeDiffers, waited]);

  const warning = nodeDiffers && waited && Boolean(claim?.contradicted);
  // An old number the node could not confirm is not held against a newer proof.
  const waiting = nodeDiffers && !warning && !(nodeFailed && !claim);
  const amount = card.shown && formatMfcBalance(card.shown);
  return (
    <>
    {proof?.status === 'alarm' && <AlarmNotice />}
    {warning && <p className="balance-warning" role="alert">{nodeWarningText(free)}</p>}
    {!warningsOnly && <div className="balance-line">
      <div className="balance-topline"><span>Available</span><button className="text-button" type="button" onClick={onRefresh}>Refresh</button></div>
      <strong className={card.unproven ? 'balance-value is-unproven' : 'balance-value'} title={card.shown ? formatMfc(card.shown) : ''}>{amount ? <>{amount.whole}<small>.{amount.fraction} MFC</small></> : 'Loading…'}</strong>
      {card.proofText && <span className="balance-proof" title={proof?.status === 'unproven' ? proof.reason : undefined}>{card.proofText}</span>}
      {waiting && <span className="balance-proof">{nodeWaitingText(free)}</span>}
      {proof?.status === 'unproven' && proof.update && <UpdateNotice />}
      {loadError && <p className="form-error" role="alert">{friendlyError(loadError)}</p>}
    </div>}
    </>
  );
}

/** The same number in one line, for the payment form. */
export function AvailableAmount({ node, proof }: Pick<Props, 'node' | 'proof'>) {
  const card = balanceCard(node?.free ?? '', proof);
  return <span>Available {card.shown ? <strong className={card.unproven ? 'is-unproven' : undefined}>{formatMfc(card.shown)}</strong> : '…'}{card.shown && card.unproven && ' · not proven'}</span>;
}
