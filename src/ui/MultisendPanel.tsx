import { FormEvent, useEffect, useMemo, useRef, useState } from 'react';
import { ConfirmSigning } from './ConfirmSigning';
import { sendChainRequest } from './api';
import { batchAssetTitle, formatAsset, formatMfc, shortHash, tokenTabLabel, tokenText } from './format';
import { friendlyError, pendingError, reviewIsOver } from './messages';
import ReviewRecipients from './ReviewRecipients';
import CheckCard, { useOpenWith } from './CheckCard';
import { useSystemBack } from './useSystemBack';
import { dropReview, useReview } from './useReview';
import { lastSent, type Outcome } from './last-sent';
import type { PublicAccount } from '../shared/accounts';
import type { AssetBalances, CheckView, CommunityAsset, MultisendPreview, MultisendRequestInput, MultisendResult, MultisendRowStatus, ReviewStamp } from '../shared/chain';
import { formatUnits, MFC_DECIMALS, MULTISEND_MAX_RECIPIENTS, parseMultisendCsv, validateMultisendRows } from '../shared/multisend';
import { ADDRESS_HRP, EXPLORER_WEB_URL, NETWORK_LABEL, WALLET_NETWORK } from '../shared/network';

interface Row { key: number; address: string; amount: string; asset?: string; line?: number }

interface Props {
  account: PublicAccount;
  /** False while another view covers the panel. */
  shown: boolean;
  /** Another transaction of this account is still pending. */
  hasPending: boolean;
  /** Batches a node refused, newest first. */
  checks: CheckView[];
  reloadChecks(): Promise<CheckView[]>;
  onCloseCheck(hash: string): Promise<void>;
  onSent(): Promise<void> | void;
}

const sent = lastSent<MultisendResult>();

function StatusRows({ rows, status, decimals }: { rows: Array<{ address: string; accountId: string; amount: string }>; status(index: number): MultisendRowStatus | 'checking'; decimals: number }) {
  const words = { paid: 'Paid', notPaid: 'Not paid', unknown: 'Check', checking: 'Checking' };
  return (
    <ol className="multisend-review-list multisend-status-list">
      {rows.map((row, index) => (
        <li key={`${row.accountId}-${index}`} data-status={status(index)}>
          <code title={row.address}>{row.address.slice(0, 12)}…{row.address.slice(-6)}</code>
          <strong>{formatUnits(row.amount, decimals)}</strong>
          <small>{words[status(index)]}</small>
        </li>
      ))}
    </ol>
  );
}

/** Roadmap item 14: one batch transaction (utility.batchAll) that pays up to 100 recipients in MFC or one token. */
export default function MultisendPanel({ account, shown, hasPending, checks, reloadChecks, onCloseCheck, onSent }: Props) {
  const [assets, setAssets] = useState<CommunityAsset[]>([]);
  const [assetId, setAssetId] = useState<number | null>(null);
  const [mode, setMode] = useState<'rows' | 'csv'>('rows');
  const [rows, setRows] = useState<Row[]>([{ key: 1, address: '', amount: '' }]);
  const [csv, setCsv] = useState('');
  const [csvErrors, setCsvErrors] = useState<string[]>([]);
  const [preview, setPreview] = useState<MultisendPreview & ReviewStamp>();
  const [result, setResult] = useState<MultisendResult>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const nextKey = useRef(2);
  const generation = useRef(0);
  /** Counts edits of the list: a review belongs only to the rows it was asked for. */
  const formRevision = useRef(0);
  const checking = checks.some((check) => check.state === 'checking');
  const panel = useOpenWith(checks);
  const returned = useRef('');
  const signingReview = useReview(preview?.reviewId);

  useEffect(() => {
    generation.current += 1;
    setPreview(undefined);
    setResult(undefined);
    // An answer for the account before no longer ends these.
    setBusy(false);
    setSubmitting(false);
    setError('');
    // The list belongs to the account before: left here, it invites to pay the same again.
    formRevision.current += 1;
    returned.current = '';
    setAssetId(null);
    setMode('rows');
    setRows([{ key: nextKey.current++, address: '', amount: '' }]);
    setCsv('');
    setCsvErrors([]);
    const current = generation.current;
    const run = sent.of(account.id);
    if (run) {
      if (panel.current) panel.current.open = true;
      void follow(run, current);
    }
    void sendChainRequest<AssetBalances>({ type: 'chain.assets', request: { accountId: account.accountId } })
      .then((response) => { if (current === generation.current) setAssets(response.data.assets.filter((asset) => !asset.destroyed && BigInt(asset.balance || '0') > 0n)); })
      .catch(() => undefined);
  }, [account.id]);

  // A batch that no block has comes back to the form once; it is reviewed and signed again.
  useEffect(() => {
    const [last] = checks;
    if (last?.state !== 'notIncluded' || last.superseded || !last.rows || returned.current === last.hash || filled.length) return;
    returned.current = last.hash;
    formRevision.current += 1;
    setAssetId(last.assetId ?? null);
    setMode('rows');
    setRows(last.rows.map((row) => ({ key: nextKey.current++, address: row.address, amount: formatUnits(row.amount, last.decimals ?? MFC_DECIMALS) })));
  }, [checks[0]?.hash, checks[0]?.state]);

  // Send or Receive covers this panel: nothing may be signed here that nobody sees.
  useEffect(() => { if (!shown) leaveReview(); }, [shown]);
  useSystemBack(shown && Boolean(preview), leaveReview);

  const selected = assetId === null ? null : assets.find((asset) => asset.assetId === assetId);
  const decimals = selected ? selected.decimals : MFC_DECIMALS;
  const symbol = selected ? (tokenText(selected.symbol) || `#${selected.assetId}`) : 'MFC';
  const filled = rows.filter((row) => row.address.trim() || row.amount.trim());
  const check = useMemo(() => validateMultisendRows(filled, { network: WALLET_NETWORK, sender: account.accountId, assetId, decimals }), [rows, assetId, decimals, account.accountId]);
  const rowError = (index: number) => check.rows[filled.indexOf(rows[index]!)]?.error;

  /** Back to the list. A signature that was already confirmed goes on and is followed. */
  function leaveReview() {
    formRevision.current += 1;
    if (!preview) return;
    setPreview(undefined);
    setError('');
  }

  /** Every change of the list or the asset ends here. */
  function reset() {
    formRevision.current += 1;
    setPreview(undefined);
    setResult(undefined);
    setError('');
  }

  function updateRow(key: number, field: 'address' | 'amount', value: string) {
    setRows((current) => current.map((row) => row.key === key ? { ...row, [field]: value } : row));
    reset();
  }

  function addRow() {
    if (rows.length >= MULTISEND_MAX_RECIPIENTS) return;
    setRows((current) => [...current, { key: nextKey.current++, address: '', amount: '' }]);
    reset();
  }

  function removeRow(key: number) {
    setRows((current) => current.length > 1 ? current.filter((row) => row.key !== key) : [{ key: nextKey.current++, address: '', amount: '' }]);
    reset();
  }

  function loadCsv() {
    const parsed = parseMultisendCsv(csv);
    setCsvErrors(parsed.errors);
    if (parsed.errors.length || !parsed.rows.length) {
      if (!parsed.errors.length) setCsvErrors(['No recipients found']);
      return;
    }
    // A list that names one token for every row selects that token.
    const named = [...new Set(parsed.rows.map((row) => row.asset?.toUpperCase()).filter(Boolean))];
    if (named.length === 1) {
      const value = named[0]!;
      if (value === 'MFC') setAssetId(null);
      else if (/^\d+$/.test(value) && assets.some((asset) => asset.assetId === Number(value))) setAssetId(Number(value));
    }
    setRows(parsed.rows.map((row) => ({ ...row, key: nextKey.current++ })));
    setMode('rows');
    reset();
  }

  function requestInput(): MultisendRequestInput {
    return { assetId, rows: filled.map(({ address, amount, asset, line }) => ({ address: address.trim(), amount: amount.trim(), ...(asset ? { asset } : {}), ...(line ? { line } : {}) })) };
  }

  async function review(event: FormEvent) {
    event.preventDefault();
    if (!check.valid) return;
    const started = generation.current;
    setBusy(true);
    reset();
    sent.forget(account.id);
    const revision = formRevision.current;
    const current = () => started === generation.current && revision === formRevision.current;
    try {
      const response = await sendChainRequest<MultisendPreview & ReviewStamp>({ type: 'chain.multisendPreview', request: { sender: account.accountId, input: requestInput() } });
      if (current()) setPreview(response.data);
      else dropReview(response.data.reviewId);
    } catch (caught) {
      if (current()) setError(caught instanceof Error ? caught.message : 'Unable to calculate the batch fee');
    } finally {
      if (started === generation.current) setBusy(false);
    }
  }

  async function confirm(password: string) {
    if (!preview || hasPending) return;
    const { reviewId } = preview;
    signingReview.begin(reviewId);
    const current = generation.current;
    setBusy(true);
    setError('');
    const run = sent.start(account.id, sendChainRequest<MultisendResult>({ type: 'chain.multisendSubmit', request: { accountId: account.id, input: requestInput(), maxFee: preview.fee, confirmedPreview: preview, password } }).then((response) => response.data));
    await follow(run, current, true);
    signingReview.end(reviewId);
  }

  /** Shows a signed batch until it has a result. `own`: the form still has its list; after a switch it has none of it. */
  async function follow(run: Promise<Outcome<MultisendResult>>, current: number, own = false) {
    setSubmitting(true);
    try {
      const outcome = await run;
      if ('failure' in outcome) throw outcome.failure;
      const { data } = outcome;
      const refused = (await reloadChecks().catch(() => [])).some((check) => check.hash === data.hash);
      if (current !== generation.current) return;
      // A refused batch has its own card.
      if (refused || !own) sent.forget(account.id);
      setResult(refused ? undefined : data);
      setPreview(undefined);
      if (own && (refused || data.status === 'finalized')) setRows([{ key: nextKey.current++, address: '', amount: '' }]);
      await onSent();
    } catch (caught) {
      if (current === generation.current) {
        sent.forget(account.id);
        if (reviewIsOver(caught)) setPreview(undefined);
        setError(caught instanceof Error ? caught.message : 'Batch send failed');
        // The reason may be another transaction of this account.
        await onSent();
      }
    } finally {
      if (current === generation.current) {
        setBusy(false);
        setSubmitting(false);
      }
    }
  }

  // Anyone can choose a token symbol: shown without characters that are not drawn, like everywhere else.
  const previewSymbol = preview && (tokenText(preview.symbol) || `#${preview.assetId}`);
  const amountText = (value: string, units = decimals, unit = symbol) => formatAsset(value, units, unit);

  const errorMessage = error && <p className="form-error" role="alert">{friendlyError(error)}</p>;

  return (
    <details className="send-panel multisend-panel" ref={panel}>
      <summary>Send to many{checking && <span className="badge">Checking</span>}</summary>
      <div className="multisend-content">
        {checks.map((check) => (
          <div className="multisend-result" key={check.hash}>
            <CheckCard check={check} onClose={() => void onCloseCheck(check.hash)} />
            {check.rows && <StatusRows rows={check.rows} decimals={check.decimals ?? MFC_DECIMALS} status={(index) => check.state === 'checking' ? 'checking' : check.rowStatus?.[index] ?? 'unknown'} />}
          </div>
        ))}
        {!checking && <>
        <p className="multisend-intro">One transaction pays up to {MULTISEND_MAX_RECIPIENTS} recipients. It is all or nothing: if one payment cannot be made, nobody is paid and only the fee is charged.</p>

        <div className="account-tabs multisend-assets" role="tablist" aria-label="Batch asset">
          <button type="button" role="tab" aria-selected={assetId === null} onClick={() => { setAssetId(null); reset(); }}>MFC</button>
          {assets.map((asset) => (
            <button key={asset.assetId} type="button" role="tab" aria-selected={assetId === asset.assetId} title={`Unverified community asset #${asset.assetId}`} onClick={() => { setAssetId(asset.assetId); reset(); }}>
              {tokenTabLabel(asset.assetId, asset.symbol)}
            </button>
          ))}
        </div>
        {selected && <p className="watch-note">Token ID {selected.assetId} · balance {formatAsset(selected.balance || '0', selected.decimals, selected.symbol)} · fee is paid in MFC</p>}

        <div className="account-tabs multisend-mode" role="tablist" aria-label="Recipient input">
          <button type="button" role="tab" aria-selected={mode === 'rows'} onClick={() => setMode('rows')}>Recipients ({filled.length})</button>
          <button type="button" role="tab" aria-selected={mode === 'csv'} onClick={() => setMode('csv')}>Paste CSV</button>
        </div>

        {mode === 'csv' ? (
          <div className="form-stack multisend-csv">
            <label>One recipient per line<textarea value={csv} onChange={(event) => { setCsv(event.target.value); setCsvErrors([]); }} rows={6} spellCheck={false} autoComplete="off" placeholder={`address,amount[,asset]\n${ADDRESS_HRP}1…,12.5\n${ADDRESS_HRP}1…,0.75`} /></label>
            <p className="multisend-hint">Columns: address, amount, optional asset (MFC or token ID). Comma, semicolon or tab. Amounts use a dot, no thousands separators. A header line and # comments are skipped.</p>
            {csvErrors.map((item) => <p className="form-error" role="alert" key={item}>{friendlyError(item)}</p>)}
            <button className="secondary-button" type="button" onClick={loadCsv} disabled={!csv.trim()}>Load list (replaces rows)</button>
          </div>
        ) : (
          <form className="form-stack multisend-rows" onSubmit={review}>
            <ol className="multisend-row-list">
              {rows.map((row, index) => (
                <li key={row.key} className={rowError(index) ? 'has-error' : undefined}>
                  <span className="multisend-row-number">{index + 1}</span>
                  <input aria-label={`Recipient ${index + 1} address`} value={row.address} onChange={(event) => updateRow(row.key, 'address', event.target.value)} placeholder={`${ADDRESS_HRP}1…`} autoComplete="off" spellCheck={false} />
                  <input aria-label={`Recipient ${index + 1} amount`} value={row.amount} onChange={(event) => updateRow(row.key, 'amount', event.target.value)} placeholder="0.00" inputMode="decimal" autoComplete="off" />
                  <button className="multisend-remove" type="button" aria-label={`Remove recipient ${index + 1}`} onClick={() => removeRow(row.key)}>×</button>
                  {rowError(index) && <small className="multisend-row-error">{friendlyError(rowError(index)!.replace(/^(Line|Row) \d+: /, ''))}</small>}
                </li>
              ))}
            </ol>
            <button className="secondary-button" type="button" onClick={addRow} disabled={rows.length >= MULTISEND_MAX_RECIPIENTS}>+ Add recipient</button>
            <div className="multisend-summary">
              <span>{filled.length} / {MULTISEND_MAX_RECIPIENTS} recipients</span>
              <strong>{amountText(check.total)}</strong>
            </div>
            {filled.length > 0 && check.errors.filter((item) => !/^(Line|Row) /.test(item)).map((item) => <p className="form-error" role="alert" key={item}>{friendlyError(item)}</p>)}
            {check.warnings.map((item) => <p className="watch-note" key={item}>{item}</p>)}
            {hasPending && !submitting && <p className="watch-note">A transaction is pending. Wait for a final status before sending another one.</p>}
            <button className="primary-button" type="submit" disabled={busy || submitting || hasPending || !check.valid}>{busy && !submitting ? 'Calculating…' : 'Review batch'}</button>
            {!preview && errorMessage}
          </form>
        )}

        {preview && (
          <div className="preview-card multisend-review">
            <div className="confirmation-address"><span>Batch · {NETWORK_LABEL} · {batchAssetTitle(preview.assetId, preview.symbol)}</span><code>{preview.count} recipients in one transaction</code></div>
            <ReviewRecipients rows={preview.rows} decimals={preview.decimals} />
            <p>Recipients <strong>{preview.count}</strong></p>
            <p>Total <strong>{amountText(preview.total, preview.decimals, preview.symbol)}</strong></p>
            <p>Network fee, about <strong>{formatMfc(preview.fee)}</strong></p>
            {preview.assetId === null
              ? <p>Total with fee <strong>{formatMfc(preview.nativeTotal)}</strong></p>
              : <p>{previewSymbol} remaining <strong>{formatUnits(preview.tokenRemaining || '0', preview.decimals)}</strong></p>}
            <p>MFC remaining <strong>{formatMfc(preview.remaining)}</strong></p>
            {preview.warnings.map((item) => <p className="watch-note" key={item}>{item}</p>)}
            <ConfirmSigning key={preview.reviewId} busy={busy} disabled={hasPending} label={`Sign and send to ${preview.count}`} busyLabel="Signing and sending…" onConfirm={confirm} />
            {errorMessage}
          </div>
        )}

        {submitting && <p className="transaction-progress" role="status"><span className="transaction-spinner" aria-hidden="true" />Batch is on its way. Waiting for finalization…</p>}
        {mode === 'csv' && !preview && errorMessage}

        {result && (
          <div className="multisend-result">
            <p className={`transaction-result${result.status === 'failed' || result.status === 'dropped' ? ' is-failed' : result.status === 'pending' ? ' is-pending' : ''}`}>
              <span>{result.status === 'finalized' ? '✓ ' : result.status === 'pending' ? '' : '! '}
                {result.status === 'finalized' ? `Batch finalized: ${result.rowStatus.filter((item) => item === 'paid').length} of ${result.count} paid`
                : result.status === 'failed' ? 'Batch included but failed: nobody was paid, only the fee was charged'
                : result.status === 'pending' ? 'Batch submitted. Waiting for finalization; do not submit it again.'
                : 'Batch expired or was dropped. Nobody was paid.'}</span>
              <a className="transaction-link" href={`${EXPLORER_WEB_URL}/#/tx/${result.hash}`} target="_blank" rel="noreferrer"><code>{result.hash}</code><span>Open in Explorer ↗</span></a>
            </p>
            {result.error && <p className="form-error" role="alert">{result.status === 'pending' ? pendingError(result.error) : friendlyError(result.error)}</p>}
            <StatusRows rows={result.rows} decimals={result.decimals} status={(index) => result.rowStatus[index]!} />
            <p className="multisend-hint">Fee {formatMfc(result.fee)} · tx {shortHash(result.hash)}</p>
          </div>
        )}
        </>}
      </div>
    </details>
  );
}
