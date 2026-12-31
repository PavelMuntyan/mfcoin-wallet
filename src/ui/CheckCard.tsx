import { useEffect, useRef, useState } from 'react';
import { isBurn, type CheckView } from '../shared/chain';
import { EXPLORER_WEB_URL } from '../shared/network';
import { sendChainRequest } from './api';
import { formatAsset, formatMfc, recipientDisplay } from './format';
import { friendlyError } from './messages';

const BLOCK_SECONDS = 6;
const POLL_MS = 5_000;

const OPERATION = { create: 'Create', transfer: 'Send', mint: 'Mint', burn: 'Burn', destroy: 'Destroy', lockMint: 'Lock mint', projectMetadata: 'Project metadata', freeze: 'Freeze', thaw: 'Unfreeze' };
const REQUEST = { document: 'Document signature', certificate: 'Certificate request', digital: 'Digital Assets' };

/** The refused transactions of an account; asked again while one of them is being checked. */
export function useChecks(accountId: string | undefined) {
  const [state, setState] = useState<{ accountId?: string; checks: CheckView[] }>({ checks: [] });
  const current = useRef(accountId);
  current.current = accountId;
  const checks = state.accountId === accountId ? state.checks : [];
  const checking = checks.some((check) => check.state === 'checking');

  async function reload(): Promise<CheckView[]> {
    if (!accountId) return [];
    const { data } = await sendChainRequest<CheckView[]>({ type: 'chain.checks', request: { accountId } });
    if (current.current === accountId) setState({ accountId, checks: data });
    return data;
  }

  async function close(hash: string) {
    if (!accountId) return;
    await sendChainRequest({ type: 'chain.closeCheck', request: { accountId, hash } });
    await reload();
  }

  useEffect(() => { void reload().catch(() => undefined); }, [accountId]);
  useEffect(() => {
    if (!checking) return;
    const timer = setInterval(() => void reload().catch(() => undefined), POLL_MS);
    return () => clearInterval(timer);
  }, [checking, accountId]);

  return { checks, checking, reload, close };
}

/** Opens the panel that has a card, so that a result is not missed behind a closed one. */
export function useOpenWith(checks: CheckView[]) {
  const panel = useRef<HTMLDetailsElement>(null);
  const cards = checks.map(({ hash, state }) => `${hash}:${state}`).join();
  useEffect(() => { if (cards && panel.current) panel.current.open = true; }, [cards]);
  return panel;
}

/** MFC on its way to the zero account. */
const burns = (check: CheckView) => check.kind === 'transfer' && isBurn(check.recipient);

export function checkSubject(check: CheckView): string {
  const amount = check.assetId === undefined ? formatMfc(check.amount) : formatAsset(check.amount, check.decimals ?? 0, check.symbol || '');
  const to = () => {
    const { address } = recipientDisplay(check.recipient!);
    return `${address.slice(0, 12)}…${address.slice(-6)}`;
  };
  if (burns(check)) return `Burn ${amount}`;
  if (check.kind === 'multisend') return `${amount} to ${check.recipients} recipients`;
  if (check.kind === 'document' || check.kind === 'certificate' || check.kind === 'digital') return REQUEST[check.kind];
  if (check.kind === 'asset' && check.operation !== 'transfer') {
    const what = check.operation === 'mint' || check.operation === 'burn' ? amount : `${formatAsset('0', 0, check.symbol || '').slice(2)} #${check.assetId}`.trim();
    return `${OPERATION[check.operation!]} ${what}`;
  }
  return check.recipient ? `${amount} to ${to()}` : amount;
}

export default function CheckCard({ check, onClose }: { check: CheckView; onClose(): void }) {
  const batch = check.kind === 'multisend';
  // A signature, a Digital Asset or a token operation other than sending pays nobody.
  const record = check.kind === 'document' || check.kind === 'certificate' || check.kind === 'digital' || (check.kind === 'asset' && check.operation !== 'transfer');
  const burn = burns(check);
  const noun = batch ? 'batch' : 'transaction';
  const subject = <p><strong>{checkSubject(check)}</strong></p>;

  if (check.state === 'checking') return (
    <div className="tx-check">
      <p className="tx-check-title" role="status"><span className="transaction-spinner" aria-hidden="true" />{burn ? 'Not confirmed. Do not burn again yet.' : 'Not confirmed. Do not send it again yet.'}</p>
      {subject}
      <p>{check.offline
        ? 'Cannot read the blocks now. The check continues when the connection is back.'
        : `This node refused the ${noun}, but it may still reach the network. The wallet is checking the blocks.`}</p>
      <div className="tx-check-bar" role="progressbar" aria-label="Blocks checked" aria-valuemin={0} aria-valuemax={check.total} aria-valuenow={check.checked}><span style={{ width: `${100 * check.checked / check.total}%` }} /></div>
      <p className="tx-check-time">{!check.offline && <strong>About {Math.max(1, Math.ceil((check.total - check.checked) * BLOCK_SECONDS / 60))} min left</strong>}<span>{check.checked} of {check.total} blocks checked</span></p>
      <p className="tx-check-small">Node’s answer: {check.answer}</p>
      {check.hint && <p className="tx-check-small">{check.hint}</p>}
    </div>
  );

  const again = check.superseded ? '' : record || burn ? ' You can try again.' : ' You can send again.';
  const done = check.state === 'included';
  const block = check.blockNumber?.toLocaleString('en-US');
  const [title, text] = {
    notIncluded: ['Not included in any block', `${batch ? 'Nobody was paid' : burn ? 'Nothing was burned' : record ? 'Nothing was recorded' : 'Nothing was paid'} and no fee was charged.${again}`],
    included: [batch && check.rowStatus ? `Paid after all: ${check.rowStatus.filter((row) => row === 'paid').length} of ${check.rowStatus.length}` : burn ? 'Burned after all' : record ? 'Recorded after all' : 'Paid after all', `The ${noun} was found in block ${block}. ${burn ? 'Do not burn again.' : 'Do not send it again.'}`],
    failed: [batch ? 'Batch included but failed: nobody was paid, only the fee was charged' : burn ? 'Burn included but failed: only the fee was charged' : 'Transaction included but failed', check.error ? friendlyError(check.error) : ''],
    notSent: ['The tokens were not sent', `Only the first step, opening the token balance of the recipient, was found in block ${block}.${again}`]
  }[check.state] as [string, string];
  return (
    <div className={`tx-check ${done ? 'is-done' : 'is-failed'}`}>
      <p className="tx-check-title" role={done ? 'status' : 'alert'}><span className="tx-check-mark" aria-hidden="true">{done ? '✓' : '!'}</span>{title}</p>
      {subject}
      {text && <p>{text}</p>}
      {check.state !== 'notIncluded' && <a className="transaction-link" href={`${EXPLORER_WEB_URL}/#/tx/${check.hash}`} target="_blank" rel="noreferrer"><code>{check.hash}</code><span>Open in Explorer ↗</span></a>}
      <button className="secondary-button" type="button" onClick={onClose}>Close</button>
    </div>
  );
}

/** The word of the history lists for an entry that a node refused. */
export function historyStatus(entry: { status: string; refused?: { state: string } }): string {
  if (entry.status === 'pending' && entry.refused) return 'checking';
  return entry.status === 'dropped' && entry.refused?.state === 'notIncluded' ? 'not included' : entry.status;
}
