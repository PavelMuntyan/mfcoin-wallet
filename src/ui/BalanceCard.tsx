import { useEffect, useRef, useState } from 'react';
import type { ProvenBalanceView } from '../shared/chain';
import { balanceCard, nodeWaitingText, nodeWarningText, PROOF_WAIT_MS, RECHECK_LATE_MS, RECHECK_MS } from './balance-view';
import { formatMfc, formatMfcBalance } from './format';
import { friendlyError } from './messages';
import { AlarmNotice, UpdateNotice } from './ProvenNotices';

interface Props {
  /** What the node says, in base units; '' until it answered. */
  node: string;
  proof?: ProvenBalanceView;
  loadError: string;
  onRefresh(): void;
}

/** The balance of one account: the large number is the proven one as soon as there is a proof. */
export default function BalanceCard({ node, proof, loadError, onRefresh }: Props) {
  const card = balanceCard(node, Boolean(loadError), proof);
  const { nodeDiffers } = card;
  const [late, setLate] = useState(false);
  const refresh = useRef(onRefresh);
  refresh.current = onRefresh;

  // The two minutes start again when the proven number itself moves: the proof follows an active account (a miner),
  // and only the validators can move it. Another number from the node alone does not restart them.
  const provenFree = proof?.status === 'proven' ? proof.free : '';
  useEffect(() => {
    if (!nodeDiffers) return;
    const timer = setTimeout(() => setLate(true), PROOF_WAIT_MS);
    return () => { clearTimeout(timer); setLate(false); };
  }, [nodeDiffers, provenFree]);

  useEffect(() => {
    if (!nodeDiffers) return;
    const timer = setInterval(() => refresh.current(), late ? RECHECK_LATE_MS : RECHECK_MS);
    return () => clearInterval(timer);
  }, [nodeDiffers, late]);

  const amount = card.shown && formatMfcBalance(card.shown);
  return (
    <div className="balance-line">
      <div className="balance-topline"><span>Available</span><button className="text-button" type="button" onClick={onRefresh}>Refresh</button></div>
      <strong className={card.unproven ? 'balance-value is-unproven' : 'balance-value'} title={card.shown ? formatMfc(card.shown) : ''}>{amount ? <>{amount.whole}<small>.{amount.fraction} MFC</small></> : 'Loading…'}</strong>
      {card.proofText && <span className="balance-proof" title={proof?.status === 'unproven' ? proof.reason : undefined}>{card.proofText}</span>}
      {nodeDiffers && !late && <span className="balance-proof">{nodeWaitingText(node)}</span>}
      {nodeDiffers && late && <p className="balance-warning" role="alert">{nodeWarningText(node)}</p>}
      {proof?.status === 'alarm' && <AlarmNotice />}
      {proof?.status === 'unproven' && proof.update && <UpdateNotice />}
      {loadError && <p className="form-error" role="alert">{friendlyError(loadError)}</p>}
    </div>
  );
}
