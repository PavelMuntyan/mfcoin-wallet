import { FormEvent, useEffect, useRef, useState } from 'react';
import { ConfirmSigning } from './ConfirmSigning';
import { toDataURL } from 'qrcode';
import { sendChainRequest } from './api';
import { formatAsset, formatMfc, historyTitle, shortHash } from './format';
import { formProblem, friendlyError, noticeClass, pendingError, reviewIsOver } from './messages';
import SettingsPanel from './SettingsPanel';
import AssetPanel from './AssetPanel';
import DigitalAssetsPanel from './DigitalAssetsPanel';
import MultisendPanel from './MultisendPanel';
import BalanceCard from './BalanceCard';
import { nextProof } from './balance-view';
import { lastSent, type Outcome } from './last-sent';
import CheckCard, { historyStatus, useChecks, useOpenWith } from './CheckCard';
import { accountAddress } from './format';
import { formatUnits, MFC_DECIMALS } from '../shared/multisend';
import type { PublicAccount, WalletState } from '../shared/accounts';
import { BURN_WORD, isBurn } from '../shared/chain';
import type { BalanceView, HistoryDirection, HistoryEntry, HistoryPage, ProvenBalanceView, ReviewStamp, TransferPreview, TransferResult } from '../shared/chain';
import { ADDRESS_HRP, EXPLORER_WEB_URL, NETWORK_LABEL, WALLET_NETWORK } from '../shared/network';

interface Props {
  account: PublicAccount;
  onChange: (state: WalletState) => void;
  onDeleted: (state: WalletState) => void;
  /** The proof of this account's balance; undefined while it is being checked. */
  onProof?: (accountId: string, proof: ProvenBalanceView | undefined) => void;
}

const sent = lastSent<TransferResult>();

function historyHref(entry: HistoryEntry): string {
  if (entry.hash) return `${EXPLORER_WEB_URL}/#/tx/${entry.hash}`;
  if (entry.blockNumber !== undefined) return `${EXPLORER_WEB_URL}/#/block/${entry.blockNumber}`;
  return `${EXPLORER_WEB_URL}/`;
}

export default function ChainPanel({ account, onChange, onDeleted, onProof }: Props) {
  const [qr, setQr] = useState('');
  const [balance, setBalance] = useState<BalanceView>();
  const [proven, setProven] = useState<ProvenBalanceView>();
  const [historyPage, setHistoryPage] = useState<HistoryPage>();
  const [recipient, setRecipient] = useState('');
  const [amount, setAmount] = useState('');
  const [preview, setPreview] = useState<TransferPreview & ReviewStamp>();
  /** The word typed on the burn review; it belongs to one preview. */
  const [burnWord, setBurnWord] = useState('');
  const [result, setResult] = useState<TransferResult>();
  const [error, setError] = useState('');
  const [loadError, setLoadError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [copied, setCopied] = useState(false);
  const requestGeneration = useRef(0);
  /** Counts edits of the send form: a preview belongs only to the fields it was asked for. */
  const formRevision = useRef(0);
  const history = historyPage?.balanceEvents || [];
  const { checks, checking, reload: reloadChecks, close: closeCheck } = useChecks(account.accountId);
  const sendChecks = checks.filter((check) => check.kind === 'transfer');
  const requestChecks = checks.filter((check) => check.kind === 'document' || check.kind === 'certificate' || check.kind === 'digital');
  const sendChecking = sendChecks.some((check) => check.state === 'checking');
  const sendPanel = useOpenWith(sendChecks);
  const returned = useRef('');
  const checkStates = checks.map(({ hash, state }) => `${hash}:${state}`).join();
  const hasPending = checking || history.some((entry) => entry.sender === account.accountId && entry.status === 'pending');
  const resultHistoryStatus = result ? history.find((entry) => entry.hash === result.hash)?.status : undefined;
  const resultStatus = resultHistoryStatus || result?.status;
  const transactionPending = submitting || resultStatus === 'pending';
  const finalizedResult = result && (resultStatus === 'finalized' || resultStatus === 'failed');

  useEffect(() => {
    const generation = ++requestGeneration.current;
    // The fields belong to the account before: left here, they invite to pay the same again.
    formRevision.current += 1;
    returned.current = '';
    setRecipient('');
    setAmount('');
    setPreview(undefined);
    setResult(undefined);
    // An answer for the account before no longer ends these.
    setBusy(false);
    setSubmitting(false);
    setError('');
    setLoadError('');
    setNotice('');
    setBalance(undefined);
    setProven(undefined);
    setHistoryPage(undefined);
    toDataURL(account.address, { errorCorrectionLevel: 'M', margin: 2, width: 220, color: { dark: '#0b0d0a', light: '#d9ff63' } })
      .then((value) => generation === requestGeneration.current && setQr(value))
      .catch(() => generation === requestGeneration.current && setQr(''));

    if (account.network === WALLET_NETWORK) {
      void loadBalance(generation);
      void loadHistory(undefined, generation);
      const run = sent.of(account.id);
      if (run) {
        if (sendPanel.current) sendPanel.current.open = true;
        void follow(run, generation);
      }
    }
    return () => { requestGeneration.current += 1; };
  }, [account.id]);

  useEffect(() => {
    if (!hasPending) return;
    const timer = setInterval(() => { void loadHistory(); void reloadChecks().catch(() => undefined); }, 15_000);
    return () => clearInterval(timer);
  }, [hasPending, account.id]);

  // Only when the proof changes: after a switch the old proof is cleared first, so it never goes to the new account.
  useEffect(() => { onProof?.(account.accountId, proven); }, [proven]);

  useEffect(() => { setBurnWord(''); }, [preview]);

  // The result of a check changes the history and the balance.
  useEffect(() => {
    if (!checkStates || account.network !== WALLET_NETWORK) return;
    void loadHistory();
    void loadBalance();
  }, [checkStates]);

  // «Waiting for finalization» ends with the waiting, also when the answer comes later from the history.
  useEffect(() => {
    if (!resultHistoryStatus || resultHistoryStatus === 'pending') return;
    setNotice('');
    if (resultHistoryStatus === 'finalized') setError('');
    if (resultHistoryStatus === 'dropped') setError('Transaction expired or was dropped. Review it before trying again.');
  }, [resultHistoryStatus]);

  // A payment that no block has comes back to the form once; it is reviewed and signed again.
  useEffect(() => {
    const [last] = sendChecks;
    if (last?.state !== 'notIncluded' || last.superseded || returned.current === last.hash || recipient || amount) return;
    returned.current = last.hash;
    formRevision.current += 1;
    setRecipient(accountAddress(last.recipient!));
    setAmount(formatUnits(last.amount, MFC_DECIMALS));
  }, [checkStates]);

  async function loadProven(generation: number) {
    // A proven number stays, with its block, while a newer one is asked for.
    setProven((previous) => previous?.status === 'proven' ? previous : undefined);
    try {
      const response = await sendChainRequest<ProvenBalanceView>({ type: 'chain.provenBalance', request: { accountId: account.accountId } });
      if (generation === requestGeneration.current) setProven((previous) => nextProof(previous, response.data));
    } catch (caught) {
      if (generation === requestGeneration.current) setProven((previous) => nextProof(previous, { status: 'unproven', reason: caught instanceof Error ? caught.message : 'No reply' }));
    }
  }

  async function loadBalance(generation = requestGeneration.current) {
    void loadProven(generation);
    try {
      const response = await sendChainRequest<BalanceView>({ type: 'chain.balance', request: { accountId: account.accountId } });
      if (generation === requestGeneration.current) {
        setBalance(response.data);
        setLoadError('');
      }
    } catch (caught) {
      if (generation === requestGeneration.current) setLoadError(caught instanceof Error ? caught.message : 'Unable to load balance');
    }
  }

  async function loadHistory(direction?: HistoryDirection, generation = requestGeneration.current) {
    try {
      const cursor = direction === 'before' ? historyPage?.nextCursor : historyPage?.previousCursor;
      const response = await sendChainRequest<HistoryPage>({ type: 'chain.history', request: { accountId: account.accountId, direction, cursor: cursor || undefined } });
      if (generation === requestGeneration.current) setHistoryPage(response.data);
    } catch {
      if (generation === requestGeneration.current) setHistoryPage({ balanceEvents: [], nextCursor: null, previousCursor: null, hasOlder: false, hasNewer: false, source: 'local' });
    }
  }

  async function copyAddress() {
    await navigator.clipboard.writeText(account.address);
    setCopied(true);
    setTimeout(() => setCopied(false), 1200);
  }

  function editForm(update: () => void) {
    formRevision.current += 1;
    update();
    setPreview(undefined);
  }

  async function previewTransfer(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const problem = formProblem(event.currentTarget);
    if (problem) {
      setError(problem);
      return;
    }
    const generation = requestGeneration.current;
    const revision = formRevision.current;
    const current = () => generation === requestGeneration.current && revision === formRevision.current;
    setBusy(true);
    setError('');
    setNotice('');
    setResult(undefined);
    sent.forget(account.id);
    try {
      const response = await sendChainRequest<TransferPreview & ReviewStamp>({ type: 'chain.preview', request: { sender: account.accountId, recipient: recipient.trim(), amount } });
      if (current()) setPreview(response.data);
    } catch (caught) {
      if (current()) {
        setPreview(undefined);
        setError(caught instanceof Error ? caught.message : 'Unable to calculate fee');
      }
    } finally {
      if (generation === requestGeneration.current) setBusy(false);
    }
  }

  async function confirmTransfer(password: string) {
    if (!preview || hasPending) return;
    const generation = requestGeneration.current;
    setBusy(true);
    setError('');
    setNotice('');
    const run = sent.start(account.id, sendChainRequest<TransferResult>({ type: 'chain.transfer', request: { accountId: account.id, recipient: recipient.trim(), amount, maxFee: preview.fee, confirmedPreview: preview, ...(preview.burn ? { burn: { word: burnWord, amount: preview.amount, reviewId: preview.reviewId } } : {}), password } }).then((response) => response.data));
    await follow(run, generation, true);
  }

  /** Shows a signed payment until it has a result. `own`: the form still has its fields; after a switch it has none of it. */
  async function follow(run: Promise<Outcome<TransferResult>>, generation: number, own = false) {
    setSubmitting(true);
    try {
      const outcome = await run;
      if ('failure' in outcome) throw outcome.failure;
      const { data } = outcome;
      const refused = (await reloadChecks().catch(() => [])).some((check) => check.hash === data.hash);
      if (generation !== requestGeneration.current) return;
      // A refused payment has its own card.
      if (refused || !own) sent.forget(account.id);
      setResult(refused ? undefined : data);
      setPreview(undefined);
      if (own) {
        setRecipient('');
        setAmount('');
      }
      // A finalized payment is shown once, by the result block below the form.
      if (refused) setError('');
      else if (data.error) setError(data.error);
      else if (data.status === 'pending') setNotice('Transaction submitted. Waiting for finalization; do not submit it again.');
      else if (data.status === 'dropped') setError('Transaction expired or was dropped. Review it before trying again.');
      else if (data.status !== 'finalized') setError('Transaction was included but failed. Review the history before trying again.');
      await Promise.all([loadBalance(generation), loadHistory(undefined, generation)]);
    } catch (caught) {
      if (generation === requestGeneration.current) {
        sent.forget(account.id);
        if (reviewIsOver(caught)) setPreview(undefined);
        setError(caught instanceof Error ? caught.message : 'Transfer failed');
        // The reason may be another transaction of this account.
        await loadHistory(undefined, generation);
      }
    } finally {
      if (generation === requestGeneration.current) {
        setBusy(false);
        setSubmitting(false);
      }
    }
  }

  const errorMessage = error && <p className="form-error" role="alert">{error === result?.error && result.status === 'pending' ? pendingError(error, result.burn) : friendlyError(error)}</p>;
  const noticeMessage = notice && <p className={noticeClass(notice)} role="status">{notice}</p>;

  return (
    <section className="chain-panel">
      <details className="receive-panel">
        <summary>Receive MFC</summary>
        <div className="receive-content">
          {qr && <img className="receive-qr" src={qr} alt={`QR code for ${account.address}`} />}
          <code className="full-address">{account.address}</code>
          <button className="secondary-button" type="button" onClick={copyAddress}>{copied ? 'Copied' : 'Copy address'}</button>
        </div>
      </details>

      {account.network === WALLET_NETWORK && (
        <BalanceCard key={account.id} node={balance} proof={proven} loadError={loadError} onRefresh={() => loadBalance()} />
      )}

      {account.kind !== 'watchOnly' && account.network === WALLET_NETWORK ? (
        <>
        {requestChecks.map((check) => <CheckCard key={check.hash} check={check} onClose={() => void closeCheck(check.hash)} />)}
        <details className="send-panel" ref={sendPanel}>
          <summary>Send MFC{sendChecking && <span className="badge">Checking</span>}</summary>
          {sendChecks.map((check) => <CheckCard key={check.hash} check={check} onClose={() => void closeCheck(check.hash)} />)}
          {!sendChecking && <>
          {hasPending && !transactionPending && <p className="watch-note">A transaction is pending. Wait for a final status before sending another one.</p>}
          <form className="form-stack" onSubmit={previewTransfer} noValidate>
            <label>Recipient address<input value={recipient} onChange={(event) => { const { value } = event.target; editForm(() => setRecipient(value)); }} placeholder={`${ADDRESS_HRP}1…`} autoComplete="off" required /></label>
            <label>Amount<input value={amount} onChange={(event) => { const { value } = event.target; editForm(() => setAmount(value)); }} placeholder="0.001" inputMode="decimal" required /></label>
            <button className="primary-button" type="submit" disabled={busy || submitting || hasPending}>{busy ? 'Calculating…' : 'Calculate gas'}</button>
            {!preview && errorMessage}
            {!preview && noticeMessage}
          </form>
          {preview && (
            <div className="preview-card">
              {preview.burn && <div className="burn-warning" role="alert"><p>These MFC will be destroyed for good. Nobody can return them.</p></div>}
              <div className={`confirmation-address${preview.burn ? ' burn-recipient' : ''}`}><span>{preview.burn ? 'Burn address' : 'Recipient'} · {NETWORK_LABEL}</span><code>{recipient.trim()}</code></div>
              <p>{preview.burn ? 'Burn' : 'Amount'} <strong>{formatMfc(preview.amount)}</strong></p>
              <p>{preview.burn ? 'Network fee' : 'Fee cap checked again before signing'} <strong>{formatMfc(preview.fee)}</strong></p>
              <p>Total <strong>{formatMfc(preview.total)}</strong></p>
              <p>Remaining <strong>{formatMfc(preview.remaining)}</strong></p>
              {preview.burn
                ? <ConfirmSigning key={preview.reviewId} busy={busy} disabled={hasPending || burnWord !== BURN_WORD} label={`Burn ${formatMfc(preview.amount)}`} biometricLabel="Burn with biometrics" busyLabel="Signing and burning…" danger onConfirm={confirmTransfer}>
                  <label>Type {BURN_WORD} to confirm<input value={burnWord} onChange={(event) => setBurnWord(event.target.value)} placeholder={BURN_WORD} autoComplete="off" autoCapitalize="characters" spellCheck={false} disabled={busy} /></label>
                </ConfirmSigning>
                : <ConfirmSigning key={preview.reviewId} busy={busy} disabled={hasPending} label="Sign and send" busyLabel="Signing and sending…" onConfirm={confirmTransfer} />}
              {errorMessage}
              {noticeMessage}
            </div>
          )}
          {transactionPending && <p className="transaction-progress" role="status"><span className="transaction-spinner" aria-hidden="true" />Transaction is on its way. Waiting for finalization…</p>}
          {finalizedResult && <p className={`transaction-result${resultStatus === 'failed' ? ' is-failed' : ''}`}><span>{resultStatus === 'finalized' ? result.burn ? `✓ ${formatMfc(result.amount)} burned` : '✓ Transaction finalized' : result.burn ? '! Burn included but failed. Only the fee was charged' : '! Transaction included but failed'}</span><a className="transaction-link" href={`${EXPLORER_WEB_URL}/#/tx/${result.hash}`} target="_blank" rel="noreferrer"><code>{result.hash}</code><span>Open in Explorer ↗</span></a></p>}
          </>}
        </details>
        </>
      ) : (
        <p className="watch-note">{account.kind === 'watchOnly' ? 'Watch-only accounts cannot sign transactions.' : 'Account network does not match this wallet build.'}</p>
      )}

      {account.kind !== 'watchOnly' && account.network === WALLET_NETWORK && (
        <MultisendPanel account={account} hasPending={hasPending} checks={checks.filter((check) => check.kind === 'multisend')} reloadChecks={reloadChecks} onCloseCheck={closeCheck} onSent={async () => { await Promise.all([loadBalance(), loadHistory()]); }} />
      )}

      {account.network === WALLET_NETWORK && <AssetPanel account={account} checking={checking} checks={checks.filter((check) => check.kind === 'asset')} reloadChecks={reloadChecks} onCloseCheck={closeCheck} />}

      {account.network === WALLET_NETWORK && <DigitalAssetsPanel account={account} />}

      {account.network === WALLET_NETWORK && (
        <details className="history-panel">
          <summary>History</summary>
          {historyPage?.source === 'local' && <p className="watch-note">Explorer is unavailable. Showing local history only.</p>}
          {history.length ? (
            <div className="history-list">
              {history.map((entry) => (
                <a className="history-entry" key={entry.id || entry.hash} href={historyHref(entry)} target="_blank" rel="noreferrer">
                  <div><strong>{historyTitle(entry, account.accountId)} {entry.kind === 'multisend' && entry.assetId !== undefined ? formatAsset(entry.assetAmount || '0', entry.assetDecimals ?? 0, entry.assetSymbol || `#${entry.assetId}`) : formatMfc(entry.amount)}</strong><span>{historyStatus(entry)}</span></div>
                  {entry.kind && entry.kind !== 'transfer' && entry.kind !== 'multisend' ? <p>{entry.kind}</p> : <p>Fee {formatMfc(entry.fee)}</p>}
                  {entry.error && <p className="history-error">{entry.status === 'pending' ? pendingError(entry.error, isBurn(entry.recipient)) : friendlyError(entry.error)}</p>}
                  <code>{entry.hash ? shortHash(entry.hash) : `Block #${entry.blockNumber}`}</code>
                </a>
              ))}
            </div>
          ) : (
            <p className="watch-note">No transactions from this device yet.</p>
          )}
          <nav className="pagination-controls" aria-label="Account history pages">
            <button className="load-more" type="button" hidden={!historyPage?.hasNewer} onClick={() => loadHistory('after')}>← Newer 30</button>
            <button className="load-more" type="button" hidden={!historyPage?.hasOlder} onClick={() => loadHistory('before')}>Older 30 →</button>
          </nav>
        </details>
      )}

      <SettingsPanel account={account} onChange={onChange} onDeleted={onDeleted} />
    </section>
  );
}
