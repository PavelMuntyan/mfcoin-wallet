import { FormEvent, useEffect, useRef, useState } from 'react';
import { BurnWarning, ConfirmBurn } from './Burn';
import { ConfirmSigning } from './ConfirmSigning';
import { sendChainRequest } from './api';
import { AlarmNotice } from './ProvenNotices';
import { accountAddress, assetProofText, formatAsset, formatMfc, isEmptyAssetBalance, recipientDisplay, shortHash, tokenText } from './format';
import type { PublicAccount } from '../shared/accounts';
import { isBurn } from '../shared/chain';
import type { AssetBalances, AssetHistoryEntry, AssetHistoryPage, AssetOperation, AssetOperationInput, AssetPreview, AssetResult, CheckView, HistoryDirection, ProvenAssetView, ReviewStamp } from '../shared/chain';
import { ADDRESS_HRP, EXPLORER_WEB_URL, NETWORK_LABEL } from '../shared/network';
import { formatUnits } from '../shared/multisend';
import { formProblem, friendlyError, noticeClass, pendingError, reviewIsOver } from './messages';
import CheckCard, { historyStatus, useOpenWith } from './CheckCard';
import { useSystemBack } from './useSystemBack';
import { dropReview, useReview } from './useReview';
import { lastSent, type Outcome } from './last-sent';
import { assetHistoryDirection } from '../background/asset-history';

const OPERATIONS: { id: AssetOperation; label: string }[] = [
  { id: 'create', label: 'Create' },
  { id: 'transfer', label: 'Send' },
  { id: 'mint', label: 'Mint' },
  { id: 'burn', label: 'Burn' },
  { id: 'freeze', label: 'Freeze' },
  { id: 'thaw', label: 'Unfreeze' }
];
const NO_AMOUNT = new Set<AssetOperation>(['freeze', 'thaw']);

/** `metadata`: the second step of a token that was created before. */
type Submitted = { data: AssetResult; metadata: boolean };
const sent = lastSent<Submitted>();

interface Props {
  account: PublicAccount;
  /** False while another view covers the panel. */
  shown: boolean;
  /** Any refused transaction of this account is still being checked. */
  checking: boolean;
  /** Token operations a node refused, newest first. */
  checks: CheckView[];
  reloadChecks(): Promise<CheckView[]>;
  onCloseCheck(hash: string): Promise<void>;
}

export default function AssetPanel({ account, shown, checking, checks, reloadChecks, onCloseCheck }: Props) {
  const [operation, setOperation] = useState<AssetOperation>('create');
  const [balances, setBalances] = useState<AssetBalances>({ assets: [], supported: true, truncated: false });
  const [open, setOpen] = useState(false);
  // Empty balances (0) are hidden by default; the choice lasts for this session of the panel.
  const [showEmpty, setShowEmpty] = useState(false);
  const [proofs, setProofs] = useState<Record<number, ProvenAssetView | undefined>>({});
  const [historyPage, setHistoryPage] = useState<AssetHistoryPage>();
  const [assetId, setAssetId] = useState('');
  const [amount, setAmount] = useState('');
  const [recipient, setRecipient] = useState('');
  const [name, setName] = useState('');
  const [symbol, setSymbol] = useState('');
  const [decimals, setDecimals] = useState(12);
  const [preview, setPreview] = useState<AssetPreview & ReviewStamp>();
  const [metadataId, setMetadataId] = useState('');
  const [result, setResult] = useState<AssetResult>();
  // Errors of an operation, of loading the panel and of the history rows are shown where each happened.
  const [error, setError] = useState('');
  const [loadError, setLoadError] = useState('');
  const [historyError, setHistoryError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [signing, setSigning] = useState(false);
  const [copiedHash, setCopiedHash] = useState('');
  const copyTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const requestGeneration = useRef(0);
  const formRevision = useRef(0);
  const history = historyPage?.assetEvents || [];
  const emptyCount = balances.assets.filter((asset) => isEmptyAssetBalance(asset.balance)).length;
  const visibleAssets = showEmpty ? balances.assets : balances.assets.filter((asset) => !isEmptyAssetBalance(asset.balance));
  const ownChecking = checks.some((check) => check.state === 'checking');
  const checkStates = checks.map(({ hash, state }) => `${hash}:${state}`).join();
  const panel = useOpenWith(checks);
  const returned = useRef('');
  const signingReview = useReview(preview?.reviewId);
  /** Tokens on their way to the zero account, by Burn or by Send. */
  const burning = isBurn(preview?.recipient);
  const hasPending = checking || history.some((entry) => entry.accountId === account.accountId && entry.status === 'pending');

  useEffect(() => {
    const generation = ++requestGeneration.current;
    // The fields belong to the account before: left here, they invite to send the same again.
    formRevision.current += 1;
    returned.current = '';
    setAssetId('');
    setAmount('');
    setRecipient('');
    setName('');
    setSymbol('');
    setDecimals(12);
    setPreview(undefined);
    setMetadataId('');
    setResult(undefined);
    // An answer for the account before no longer ends these.
    setBusy(false);
    setSigning(false);
    setError('');
    setLoadError('');
    setHistoryError('');
    setNotice('');
    setBalances({ assets: [], supported: true, truncated: false });
    setProofs({});
    setHistoryPage(undefined);
    void refresh(generation);
    const run = sent.of(account.id);
    if (run) {
      if (panel.current) panel.current.open = true;
      void follow(run, generation);
    }
    return () => { requestGeneration.current += 1; };
  }, [account.id]);

  useEffect(() => {
    if (!hasPending) return;
    const timer = setInterval(() => void refresh(), 15_000);
    return () => clearInterval(timer);
  }, [hasPending, account.id]);

  // The result of a check changes the history and the balances. An operation that no block has comes back to the form once.
  useEffect(() => {
    if (!checkStates) return;
    void refresh();
    const [last] = checks;
    if (!last || last.superseded || !['notIncluded', 'notSent'].includes(last.state) || last.stage === 'metadata' || returned.current === last.hash) return;
    const known = OPERATIONS.find((item) => item.id === last.operation);
    if (!known || amount || recipient || name || symbol) return;
    returned.current = last.hash;
    changeOperation(known.id);
    if (known.id === 'create') {
      setName(last.name || '');
      setSymbol(last.symbol || '');
      setDecimals(last.decimals ?? 12);
      return;
    }
    setAssetId(String(last.assetId));
    if (!NO_AMOUNT.has(known.id)) setAmount(formatUnits(last.amount, last.decimals ?? 0));
    if (known.id === 'transfer') setRecipient(accountAddress(last.recipient!));
  }, [checkStates]);

  // Send or Receive covers this panel: nothing may be signed here that nobody sees.
  useEffect(() => { if (!shown) leaveReview(); }, [shown]);
  useSystemBack(shown && open && Boolean(preview), leaveReview);

  // Only while somebody looks. One question for all of them.
  useEffect(() => {
    const assetIds = visibleAssets.map((asset) => asset.assetId);
    if (!open || !assetIds.length) return;
    let stopped = false;
    void (async () => {
      let answers: ProvenAssetView[];
      try {
        answers = (await sendChainRequest<ProvenAssetView[]>({ type: 'chain.provenAssets', request: { accountId: account.accountId, assetIds } })).data;
      } catch (caught) {
        const failed: ProvenAssetView = { status: 'unproven', reason: caught instanceof Error ? caught.message : 'No reply' };
        answers = assetIds.map(() => failed);
      }
      if (!stopped) setProofs(Object.fromEntries(assetIds.map((id, index) => [id, answers[index]])));
    })();
    return () => { stopped = true; };
  }, [open, balances, showEmpty]);

  function input(): AssetOperationInput {
    return operation === 'create'
      ? { operation, name, symbol, decimals }
      : NO_AMOUNT.has(operation) ? { operation, assetId } : { operation, assetId, amount, recipient };
  }

  async function loadAssets(generation = requestGeneration.current) {
    const response = await sendChainRequest<AssetBalances>({ type: 'chain.assets', request: { accountId: account.accountId } });
    if (generation === requestGeneration.current) setBalances(response.data);
  }

  async function loadHistory(direction?: HistoryDirection, generation = requestGeneration.current) {
    const cursor = direction === 'before' ? historyPage?.nextCursor : historyPage?.previousCursor;
    const response = await sendChainRequest<AssetHistoryPage>({ type: 'chain.assetHistory', request: { accountId: account.accountId, direction, cursor: cursor || undefined } });
    if (generation === requestGeneration.current) setHistoryPage(response.data);
  }

  async function refresh(generation = requestGeneration.current) {
    try {
      await Promise.all([loadAssets(generation), loadHistory(undefined, generation)]);
      if (generation === requestGeneration.current) setLoadError('');
    } catch (caught) {
      if (generation === requestGeneration.current) setLoadError(caught instanceof Error ? caught.message : 'Unable to load community assets');
    }
  }

  function historyAmount(entry: AssetHistoryEntry): string {
    const value = formatAsset(entry.amount || '0', entry.decimals ?? 0, entry.symbol || '');
    const direction = assetHistoryDirection(entry, account.accountId);
    return direction === 'in' ? `+${value}` : direction === 'out' ? `−${value}` : value;
  }

  async function copyHistoryLink(entry: AssetHistoryEntry) {
    const url = entry.hash ? `${EXPLORER_WEB_URL}/#/tx/${entry.hash}` : `${EXPLORER_WEB_URL}/#/asset/${entry.assetId}`;
    try {
      if (!navigator.clipboard?.writeText) throw new Error('Clipboard API unavailable');
      await navigator.clipboard.writeText(url);
    } catch {
      const field = document.createElement('textarea');
      field.value = url;
      field.style.position = 'fixed';
      field.style.opacity = '0';
      document.body.append(field);
      field.select();
      const copied = document.execCommand('copy');
      field.remove();
      if (!copied) {
        setHistoryError('Unable to copy the Explorer link');
        return;
      }
    }
    clearTimeout(copyTimer.current);
    setCopiedHash(entry.hash || entry.id || '');
    copyTimer.current = setTimeout(() => setCopiedHash(''), 1800);
  }

  /** Back to the form, with its fields. A signature that was already confirmed goes on and is followed. */
  function leaveReview() {
    formRevision.current += 1;
    if (!preview) return;
    setPreview(undefined);
    setMetadataId('');
    setError('');
  }

  // An answer that was asked for other fields must not appear under the edited form.
  function editForm(update: () => void) {
    formRevision.current += 1;
    update();
    setPreview(undefined);
    setError('');
  }

  function changeOperation(next: AssetOperation) {
    formRevision.current += 1;
    setOperation(next);
    setPreview(undefined);
    setMetadataId('');
    setResult(undefined);
    setError('');
    setNotice('');
  }

  async function calculate(event: FormEvent<HTMLFormElement>) {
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
    setMetadataId('');
    sent.forget(account.id);
    try {
      const response = await sendChainRequest<AssetPreview & ReviewStamp>({ type: 'chain.assetPreview', request: { sender: account.accountId, input: input() } });
      if (current()) setPreview(response.data);
      else dropReview(response.data.reviewId);
    } catch (caught) {
      if (current()) {
        setPreview(undefined);
        setError(caught instanceof Error ? caught.message : 'Unable to preview asset operation');
      }
    } finally {
      if (generation === requestGeneration.current) setBusy(false);
    }
  }

  async function reviewMetadata(entry: AssetHistoryEntry) {
    if (!entry.id) return;
    const generation = requestGeneration.current;
    const revision = formRevision.current;
    const current = () => generation === requestGeneration.current && revision === formRevision.current;
    setBusy(true);
    setError('');
    setHistoryError('');
    setNotice('');
    setResult(undefined);
    sent.forget(account.id);
    try {
      const response = await sendChainRequest<AssetPreview & ReviewStamp>({ type: 'chain.assetMetadataPreview', request: { accountId: account.id, historyId: entry.id } });
      if (current()) {
        setMetadataId(entry.id);
        setPreview(response.data);
      } else dropReview(response.data.reviewId);
    } catch (caught) {
      if (generation === requestGeneration.current) setHistoryError(caught instanceof Error ? caught.message : 'Unable to preview metadata');
    } finally {
      if (generation === requestGeneration.current) setBusy(false);
    }
  }

  async function submit(password: string, burnWord = '') {
    if (!preview || hasPending) return;
    const { reviewId } = preview;
    signingReview.begin(reviewId);
    const generation = requestGeneration.current;
    setBusy(true);
    setError('');
    setNotice('');
    const metadata = Boolean(metadataId);
    const request = metadata
      ? sendChainRequest<AssetResult>({ type: 'chain.assetMetadataSubmit', request: { accountId: account.id, historyId: metadataId, maxFee: preview.fee, confirmedPreview: preview, password } })
      : sendChainRequest<AssetResult>({ type: 'chain.assetSubmit', request: { accountId: account.id, input: input(), maxFee: preview.fee, confirmedPreview: preview, ...(burning ? { burn: { word: burnWord, amount: preview.amount, reviewId: preview.reviewId } } : {}), password } });
    await follow(sent.start(account.id, request.then(({ data }) => ({ data, metadata }))), generation, true);
    signingReview.end(reviewId);
  }

  /** Shows a signed operation until it has a result. `own`: the form still has its fields; after a switch it has none of it. */
  async function follow(run: Promise<Outcome<Submitted>>, generation: number, own = false) {
    setSigning(true);
    try {
      const outcome = await run;
      if ('failure' in outcome) throw outcome.failure;
      const { data, metadata } = outcome.data;
      const refused = (await reloadChecks().catch(() => [])).some((check) => check.hash === data.hash);
      if (generation !== requestGeneration.current) return;
      // A refused operation has its own card.
      if (refused || !own) sent.forget(account.id);
      setResult(refused ? undefined : data);
      setPreview(undefined);
      setMetadataId('');
      if (refused && own) { setAmount(''); setRecipient(''); setName(''); setSymbol(''); }
      else if (refused) setError('');
      else if (data.status === 'finalized') setNotice(metadata ? 'Asset metadata finalized' : data.operation === 'create' ? 'Asset and metadata finalized in two transactions' : data.operation === 'freeze' ? 'Token frozen: no holder can transfer it now' : data.operation === 'thaw' ? 'Token unfrozen: transfers are possible again' : 'Asset transaction finalized');
      else if (data.status === 'metadataRequired') setNotice(`Asset created, but its metadata was not set${data.error ? ` (${pendingError(data.error)})` : ''}. Use Review metadata below to finish.`);
      else if (data.status === 'pending') setNotice('Submitted. Waiting for finalization; do not submit it again.');
      else setError('Asset transaction was not finalized successfully. Review its history before trying again.');
      await refresh(generation);
    } catch (caught) {
      if (generation === requestGeneration.current) {
        sent.forget(account.id);
        if (reviewIsOver(caught)) { setPreview(undefined); setMetadataId(''); }
        setError(caught instanceof Error ? caught.message : 'Asset transaction failed');
        await refresh(generation);
      }
    } finally {
      if (generation === requestGeneration.current) {
        setBusy(false);
        setSigning(false);
      }
    }
  }

  const errorMessage = error && <p className="form-error" role="alert">{friendlyError(error)}</p>;
  const noticeMessage = notice && <p className={noticeClass(notice)} role="status">{notice}</p>;

  return (
    <details className="assets-panel" ref={panel} onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>Community assets{ownChecking && <span className="badge">Checking</span>}</summary>
      <div className="assets-content">
        {checks.map((check) => <CheckCard key={check.hash} check={check} onClose={() => void onCloseCheck(check.hash)} />)}
        {!balances.supported ? (
          <p className="watch-note">This runtime does not support community assets yet.</p>
        ) : (
          <>
            {balances.truncated && <p className="watch-note">Only the first 200 indexed asset balances were loaded.</p>}
            {Object.values(proofs).some((proof) => proof?.status === 'alarm') && <AlarmNotice />}
            <div className="asset-balances">
              {visibleAssets.length ? visibleAssets.map((asset) => (
                <button key={asset.assetId} type="button" title={`Unverified community asset. Owner: ${asset.ownerAddress}`} onClick={() => { setAssetId(String(asset.assetId)); changeOperation('transfer'); }}>
                  <span><strong>ID {asset.assetId} · {tokenText(asset.symbol) || `#${asset.assetId}`}</strong><small>UNVERIFIED · {tokenText(asset.name) || `Asset ${asset.assetId}`}</small><small className="asset-proof">{assetProofText(proofs[asset.assetId], formatAsset(asset.balance || '0', asset.decimals, asset.symbol))}</small></span>
                  <b>{formatAsset(asset.balance || '0', asset.decimals, asset.symbol)}</b>
                </button>
              )) : <p className="watch-note">No community asset balances on this account.</p>}
            </div>
            {emptyCount > 0 && (
              <button className="text-button asset-empty-toggle" type="button" aria-pressed={showEmpty} onClick={() => setShowEmpty((shown) => !shown)}>
                {showEmpty ? 'Hide empty' : `Show ${emptyCount} empty`}
              </button>
            )}
          </>
        )}

        {account.kind !== 'watchOnly' && balances.supported && !ownChecking && (
          <div className="asset-operations">
            <div className="account-tabs" role="tablist" aria-label="Asset operations">
              {OPERATIONS.map((item) => <button key={item.id} type="button" role="tab" aria-selected={operation === item.id} onClick={() => changeOperation(item.id)}>{item.label}</button>)}
            </div>
            {hasPending && <p className="watch-note">An asset transaction is pending. Wait for a final status before signing another one.</p>}
            <form className="form-stack" onSubmit={calculate} noValidate>
              {operation === 'create' ? (
                <>
                  <p>Create reserves 100 MFC plus metadata deposits. One approval sends two transactions: the asset, then its name, symbol and decimals. Names and symbols are unverified.</p>
                  <label>Asset name<input value={name} onChange={(event) => { const { value } = event.target; editForm(() => setName(value)); }} maxLength={64} required /></label>
                  <label>Symbol<input value={symbol} onChange={(event) => { const { value } = event.target; editForm(() => setSymbol(value.toUpperCase())); }} maxLength={16} required /></label>
                  <label>Decimals<input type="number" min={0} max={18} step={1} value={decimals} onChange={(event) => { const { value } = event.target; editForm(() => setDecimals(Number(value))); }} required /></label>
                </>
              ) : (
                <>
                  <label>Asset ID<input value={assetId} onChange={(event) => { const { value } = event.target; editForm(() => setAssetId(value)); }} inputMode="numeric" placeholder="1" required /></label>
                  {!NO_AMOUNT.has(operation) && <label>Amount<input value={amount} onChange={(event) => { const { value } = event.target; editForm(() => setAmount(value)); }} inputMode="decimal" placeholder="0.001" required /></label>}
                  {operation === 'freeze' && <p>Only the token freezer can do this. While frozen, no holder can transfer the token, including you. The admin can unfreeze it later.</p>}
                  {operation === 'thaw' && <p>Only the token admin can do this. Transfers become possible again for every holder.</p>}
                  {operation === 'transfer' && <label>Recipient address<input value={recipient} onChange={(event) => { const { value } = event.target; editForm(() => setRecipient(value)); }} placeholder={`${ADDRESS_HRP}1…`} autoComplete="off" required /></label>}
                  {operation === 'mint' && <p>Only the issuer can mint. New units are issued to the selected account.</p>}
                </>
              )}
              <button className="primary-button" type="submit" disabled={busy || signing || hasPending}>Review operation</button>
              {!preview && errorMessage}
            </form>
            {preview && (
              <div className="preview-card">
                {burning && <BurnWarning what="tokens" />}
                <div className="confirmation-address"><span>{metadataId ? 'SET METADATA' : preview.operation.toUpperCase()} · ASSET #{preview.assetId} · {NETWORK_LABEL.toUpperCase()} · UNVERIFIED</span><code>{tokenText(preview.name) || 'Metadata is not set'} {tokenText(preview.symbol) ? `(${tokenText(preview.symbol)})` : ''}</code></div>
                {preview.recipient && preview.operation !== 'burn' && (() => { const shown = recipientDisplay(preview.recipient); return <div className={`confirmation-address${shown.burn ? ' burn-recipient' : ''}`}><span>{shown.label}</span><code>{shown.address}</code></div>; })()}
                {preview.recipientTouchRequired && <p className="watch-note">The recipient has no MFC yet. As the token admin you first open their token balance (a refundable 0.001 MFC deposit from you), then send. Two transactions, one approval.</p>}
                {preview.operation !== 'create' && !NO_AMOUNT.has(preview.operation) && <p>Amount <strong>{formatAsset(preview.amount, preview.decimals, preview.symbol)}</strong></p>}
                <p>{metadataId ? 'Network fee of both steps, about' : 'Network fee, about'} <strong>{formatMfc(preview.fee)}</strong></p>
                {(metadataId || preview.nativeTotal !== preview.fee) && <p>{metadataId ? 'Fee of this step + reserve' : burning ? 'Fee + deposit for the burn address' : 'Fee + refundable reserves'} <strong>{formatMfc(preview.nativeTotal)}</strong></p>}
                <p>MFC balance after <strong>{formatMfc(preview.remaining)}</strong></p>
                {burning
                  ? <ConfirmBurn key={preview.reviewId} amount={formatAsset(preview.amount, preview.decimals, tokenText(preview.symbol) || `#${preview.assetId}`)} busy={busy} disabled={hasPending} onConfirm={submit} />
                  : <ConfirmSigning key={preview.reviewId} busy={busy} disabled={hasPending} label={metadataId ? 'Sign metadata' : preview.operation === 'create' ? 'Sign asset creation' : 'Sign and send'} busyLabel="Signing and sending…" onConfirm={submit} />}
                {errorMessage}
              </div>
            )}
            {signing && <div className="transaction-state" role="status"><span className="transaction-spinner" aria-hidden="true"></span><p>Signing and sending. Awaiting finalization…</p></div>}
            {result && <p className="watch-note">{result.status}: <code>{shortHash(result.hash)}</code></p>}
            {noticeMessage}
          </div>
        )}
        {account.kind === 'watchOnly' && <p className="watch-note">Watch-only accounts cannot create, mint or transfer assets.</p>}
        {loadError && <p className="form-error" role="alert">{friendlyError(loadError)}</p>}

        <section className="asset-history">
          <h3>Asset history</h3>
          {historyError && <p className="form-error" role="alert">{friendlyError(historyError)}</p>}
          {historyPage?.source === 'local' && <p className="watch-note">Explorer is unavailable. Showing local asset history only.</p>}
          {history.length ? history.slice(0, 5).map((entry) => (
            <article className="history-row" key={entry.id || entry.hash}>
              <span className="history-amount">{historyAmount(entry)}</span>
              <small>#{entry.assetId} · {historyStatus(entry)}</small>
              <button className="history-copy" type="button" title="Copy Explorer link" aria-label="Copy Explorer link" onClick={() => void copyHistoryLink(entry)}>
                <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><rect x="9" y="9" width="11" height="11" rx="2"></rect><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path></svg>
                {copiedHash === (entry.hash || entry.id) && <span className="history-copy-feedback" role="status">Link copied</span>}
              </button>
              {entry.status === 'metadataRequired' && <button className="secondary-button" type="button" disabled={busy || signing} onClick={() => reviewMetadata(entry)}>Review metadata</button>}
            </article>
          )) : <p className="watch-note">No asset operations yet.</p>}
        </section>
      </div>
    </details>
  );
}
