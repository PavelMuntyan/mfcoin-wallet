import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { friendlyError, pendingError } from './messages';
import type { PendingDappRequest, SignatureResult } from '../shared/dapp';
import type { DigitalAsset, DigitalAssetsResult } from '../shared/digital-assets';
import type { PublicAccount, WalletState } from '../shared/accounts';
import { NETWORK_LABEL } from '../shared/network';
import { cleanText } from '../shared/text';
import { isBurn } from '../shared/chain';
import { BurnWarning } from './Burn';
import { sendDappRequest } from './dapp-api';
import { ConfirmSigning } from './ConfirmSigning';
import CheckCard, { useChecks } from './CheckCard';
import { formatAsset, formatMfcExact, recipientDisplay, shortHash, tokenText } from './format';

interface Props {
  id: string;
  state: WalletState;
}

function shortAddress(address: string): string {
  return address.length > 24 ? `${address.slice(0, 12)}…${address.slice(-8)}` : address;
}

/** Account picker for the connect request: wallet-styled listbox instead of a native select (owner 26.12). */
function DappAccountPicker({ accounts, value, onChange }: { accounts: PublicAccount[]; value: string; onChange: (id: string) => void }) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const rootRef = useRef<HTMLDivElement>(null);
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const selected = accounts.find(account => account.id === value) || accounts[0];

  useEffect(() => {
    if (!open) return;
    const close = (event: MouseEvent) => { if (!rootRef.current?.contains(event.target as Node)) setOpen(false); };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open]);

  useEffect(() => { if (open) optionRefs.current[active]?.focus(); }, [open, active]);

  function openMenu() {
    setActive(Math.max(0, accounts.findIndex(account => account.id === selected?.id)));
    setOpen(true);
  }

  function choose(id: string) {
    onChange(id);
    setOpen(false);
    rootRef.current?.querySelector<HTMLButtonElement>('.dapp-account-switch')?.focus();
  }

  function onMenuKey(event: KeyboardEvent) {
    if (event.key === 'ArrowDown') { event.preventDefault(); setActive(index => Math.min(accounts.length - 1, index + 1)); }
    else if (event.key === 'ArrowUp') { event.preventDefault(); setActive(index => Math.max(0, index - 1)); }
    else if (event.key === 'Home') { event.preventDefault(); setActive(0); }
    else if (event.key === 'End') { event.preventDefault(); setActive(accounts.length - 1); }
    else if (event.key === 'Escape') { event.preventDefault(); setOpen(false); rootRef.current?.querySelector<HTMLButtonElement>('.dapp-account-switch')?.focus(); }
    else if (event.key === 'Tab') setOpen(false);
  }

  if (!selected) return <p className="form-error" role="alert">No account with keys in this wallet.</p>;
  return (
    <div className="dapp-account-picker" ref={rootRef}>
      <span className="dapp-account-label" id="dapp-account-label">Account</span>
      <button className="dapp-account-switch" type="button" aria-haspopup="listbox" aria-expanded={open} aria-labelledby="dapp-account-label dapp-account-current"
        onClick={() => (open ? setOpen(false) : openMenu())}
        onKeyDown={event => { if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); openMenu(); } }}>
        <span className="account-option-copy" id="dapp-account-current"><strong>{selected.name}</strong><small>{shortAddress(selected.address)}</small></span>
        <svg className="account-chevron" viewBox="0 0 20 20" width="20" height="20" aria-hidden="true"><path d="m5 7.5 5 5 5-5" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" /></svg>
      </button>
      {open && (
        <div className="account-options dapp-account-options" role="listbox" aria-labelledby="dapp-account-label" onKeyDown={onMenuKey}>
          {accounts.map((account, index) => (
            <button key={account.id} ref={element => { optionRefs.current[index] = element; }} type="button" role="option" aria-selected={account.id === selected.id} tabIndex={index === active ? 0 : -1} onClick={() => choose(account.id)}>
              <span className="account-option-copy"><strong>{account.name}</strong><small title={account.address}>{shortAddress(account.address)}</small></span>
              <span className="account-selected" aria-hidden="true">{account.id === selected.id ? '✓' : ''}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** The assets of one Digital Assets request: short values, the full CID and hash of a row on demand. */
function DigitalAssetList({ assets }: { assets: DigitalAsset[] }) {
  const [open, setOpen] = useState<number[]>([]);
  const toggle = (index: number) => setOpen(current => current.includes(index) ? current.filter(candidate => candidate !== index) : [...current, index]);
  return (
    <ol className="digital-assets" aria-label="Digital Assets to record">
      {assets.map((asset, index) => {
        const full = open.includes(index);
        return (
          <li key={`${asset.metadataCid}:${asset.contentSha256}`}>
            <span className="digital-asset-label">{index + 1} · Name given by the site</span>
            <strong>{asset.name}</strong>
            <dl>
              <dt>Metadata CID</dt><dd><code title={asset.metadataCid}>{full ? asset.metadataCid : shortHash(asset.metadataCid)}</code></dd>
              <dt>Content SHA-256</dt><dd><code title={asset.contentSha256}>{full ? asset.contentSha256 : shortHash(asset.contentSha256)}</code></dd>
            </dl>
            <button type="button" aria-expanded={full} aria-label={`${full ? 'Hide' : 'Show'} full values of asset ${index + 1}`} onClick={() => toggle(index)}>{full ? 'Hide full values' : 'Show full values'}</button>
          </li>
        );
      })}
    </ol>
  );
}

export default function DappRequestPanel({ id, state }: Props) {
  const [pending, setPending] = useState<PendingDappRequest>();
  const [accountId, setAccountId] = useState(state.currentAccountId || state.accounts[0]?.id || '');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [phase, setPhase] = useState<'review' | 'signing' | 'complete'>('review');
  const [resultStatus, setResultStatus] = useState('');
  const [signatureResult, setSignatureResult] = useState<SignatureResult>();
  const [digitalResult, setDigitalResult] = useState<DigitalAssetsResult>();
  const [confirmReady, setConfirmReady] = useState(false);
  const [proofIds, setProofIds] = useState<string[]>();
  const [resultHash, setResultHash] = useState('');
  const [resultError, setResultError] = useState('');
  const { checks, reload: reloadChecks, close: closeCheck } = useChecks(state.accounts.find(account => account.id === pending?.account?.id)?.accountId);
  const check = resultHash ? checks.find(candidate => candidate.hash === resultHash) : undefined;

  useEffect(() => {
    setConfirmReady(false);
    const timer = setTimeout(() => setConfirmReady(true), 750);
    void sendDappRequest<PendingDappRequest>('dapp.getPending', { id })
      .then(request => { setPending(request); setProofIds((request.accounts || []).map(account => account.id)); })
      .catch(caught => setError(caught instanceof Error ? caught.message : 'Unable to load confirmation'));
    return () => clearTimeout(timer);
  }, [id]);

  function backToWallet() {
    window.location.hash = '';
    window.location.reload();
  }

  async function resolve(approved: boolean, password?: string) {
    setBusy(true);
    setError('');
    if (approved) setPhase('signing');
    try {
      const result = await sendDappRequest<{ status?: string; hash?: string; extrinsicHash?: string; error?: string }>('dapp.resolve', { id, approved, accountId, ...(pending?.kind === 'prove' ? { accountIds: proofIds } : {}), ...(password ? { password } : {}) });
      if (!approved) {
        backToWallet();
        return;
      }
      if (pending?.kind === 'signature') setSignatureResult(result as SignatureResult);
      if (pending?.kind === 'digital') setDigitalResult(result as DigitalAssetsResult);
      if (pending?.kind !== 'connect' && pending?.kind !== 'prove') {
        setResultHash(result.extrinsicHash || result.hash || '');
        setResultError(result.error || '');
        await reloadChecks().catch(() => undefined);
      }
      setResultStatus(result.status || 'finalized');
      setPhase('complete');
    } catch (caught) {
      setPhase('review');
      setError(caught instanceof Error ? caught.message : 'Unable to complete request');
      setBusy(false);
    }
  }

  // The node refused the transaction: the same card as in the wallet, which keeps it after this window is left.
  if (phase === 'complete' && check) return (
    <section className="onboarding dapp-confirmation">
      <CheckCard check={check} onClose={() => void closeCheck(check.hash).then(backToWallet)} />
      <button className="primary-button" type="button" onClick={backToWallet}>Back to wallet</button>
    </section>
  );

  if (pending?.kind === 'prove') {
    if (phase === 'complete') return (
      <section className="onboarding dapp-confirmation transaction-state">
        <p className="eyebrow">ACCOUNTS LINKED</p>
        <span className="transaction-success" aria-hidden="true">✓</span>
        <h1>Proof sent.</h1>
        <p className="intro" role="status">Return to {pending.origin} to see the accounts in your profile.</p>
        <button className="primary-button" type="button" onClick={backToWallet}>Back to wallet</button>
      </section>
    );
    return (
      <section className="onboarding dapp-confirmation">
        <p className="eyebrow">ACCOUNT PROOF REQUEST</p>
        <h1>Link your accounts to your profile.</h1>
        <div className="confirmation-address"><span>Site</span><code>{pending.origin}</code></div>
        <div className="confirmation-address"><span>Profile</span><code>{pending.proof?.profile}</code></div>
        <p className="intro">The wallet signs a short text, “MFCoin account proof”, with each account you tick below, so the site can check that you hold them. It is not a transaction and moves no funds. No seed phrase, private key or password is shared. Watch-only addresses are not included.</p>
        <ul className="proof-accounts">
          {(pending.accounts || []).map(account => (
            <li key={account.id}>
              <button className="proof-account" type="button" role="checkbox" aria-checked={proofIds?.includes(account.id) ?? false} onClick={() => setProofIds(current => (current || []).includes(account.id) ? (current || []).filter(candidate => candidate !== account.id) : [...(current || []), account.id])}>
                <span className="proof-check" aria-hidden="true"></span>
                <span className="proof-account-text"><strong>{account.name}</strong><code>{account.address}</code></span>
              </button>
            </li>
          ))}
        </ul>
        {error && <p className="form-error" role="alert">{friendlyError(error)}</p>}
        <div className="delete-actions">
          <button className="secondary-button" type="button" disabled={busy} onClick={() => resolve(false)}>Reject</button>
          <button className="primary-button" type="button" disabled={!confirmReady || busy || !proofIds?.length} onClick={() => resolve(true)}>Sign and share</button>
        </div>
      </section>
    );
  }

  if (pending?.kind === 'signature' && pending.signature && pending.signaturePreview) {
    const request = pending.signature;
    const preview = pending.signaturePreview;
    const certificate = request.kind === 'certificate';
    if (phase === 'signing') return (
      <section className="onboarding dapp-confirmation transaction-state" aria-busy="true">
        <p className="eyebrow">{certificate ? 'CERTIFICATE REQUEST' : 'DOCUMENT SIGNATURE'}</p>
        <span className="transaction-spinner" aria-hidden="true"></span>
        <h1>Signing and sending.</h1>
        <p className="intro" role="status">Keep this panel open until the transaction is finalized.</p>
      </section>
    );
    if (phase === 'complete') return (
      <section className="onboarding dapp-confirmation transaction-state">
        <p className="eyebrow">{certificate ? 'CERTIFICATE REQUESTED' : 'DOCUMENT SIGNED'}</p>
        {resultStatus === 'finalized' && <span className="transaction-success" aria-hidden="true">✓</span>}
        <h1>{resultStatus === 'finalized' ? 'Transaction finalized.' : resultStatus === 'pending' ? 'Waiting for finalization.' : 'Transaction not completed.'}</h1>
        <p className="intro" role="status">
          {resultStatus === 'finalized'
            ? certificate ? `Return to ${pending.origin}: the issuer writes your certificate after checking this request.` : `Return to ${pending.origin} to download the signed document.`
            : (resultStatus === 'pending' && signatureResult?.error ? pendingError(signatureResult.error) : signatureResult?.error) || 'Check the transaction in the Explorer before trying again.'}
        </p>
        {signatureResult?.extrinsicHash && <div className="confirmation-address"><span>Transaction</span><code>{signatureResult.extrinsicHash}</code></div>}
        <button className="primary-button" type="button" onClick={backToWallet}>Back to wallet</button>
      </section>
    );
    return (
      <section className="onboarding dapp-confirmation">
        <p className="eyebrow">{certificate ? 'DIGITAL SIGNATURE CERTIFICATE' : 'SIGN A DOCUMENT'}</p>
        <h1>{certificate ? 'Request a signature certificate.' : 'Sign this document.'}</h1>
        <div className="confirmation-address"><span>Site</span><code>{pending.origin}</code></div>
        <div className="confirmation-address"><span>Account</span><code>{pending.account.address}</code></div>
        <div className="confirmation-address"><span>Certificate</span><code>{request.certificate}</code></div>
        {certificate
          ? <p className="intro">This transaction asks the passport issuer to link a signature certificate to this account. It pays the certificate fee to the MFCoin Treasury. Your name is not written on chain.</p>
          : <>
              <div className="confirmation-address"><span>File</span><code>{request.fileName}</code></div>
              <div className="confirmation-address"><span>SHA-256</span><code>{request.sha256}</code></div>
              <p className="intro">The wallet writes the file's hash on chain with this account. The file itself is not uploaded. Check that the hash matches the file you mean to sign.</p>
            </>}
        <div className="preview-card">
          <p>Text written on chain <strong>{preview.remark}</strong></p>
          <p>Network fee <strong>{formatMfcExact(preview.fee)}</strong></p>
          {certificate && <p>Certificate fee to the Treasury <strong>{formatMfcExact(preview.certificateFee)}</strong></p>}
          {certificate && preview.treasury && <div className="confirmation-address"><span>Treasury (fee recipient)</span><code>{recipientDisplay(preview.treasury).address}</code></div>}
          <p>Total <strong>{formatMfcExact(preview.nativeTotal)}</strong></p>
          <p>Remaining native balance <strong>{formatMfcExact(preview.remaining)}</strong></p>
        </div>
        <p className="intro">This is an electronic signature inside MF Life and MFCoin. It is not a qualified electronic signature under eIDAS or national law.</p>
        {error && <p className="form-error" role="alert">{friendlyError(error)}</p>}
        {/* The password or biometrics for every signature, as in the wallet itself */}
        <ConfirmSigning busy={busy} disabled={!confirmReady} label="Sign and send" busyLabel="Signing and sending…" onConfirm={(password) => resolve(true, password)} />
        <div className="delete-actions">
          <button className="secondary-button" type="button" disabled={busy} onClick={() => resolve(false)}>Reject</button>
        </div>
      </section>
    );
  }

  if (pending?.kind === 'digital' && pending.digitalAssets && pending.digitalAssetsPreview) {
    const { assets } = pending.digitalAssets;
    const preview = pending.digitalAssetsPreview;
    if (phase === 'signing') return (
      <section className="onboarding dapp-confirmation transaction-state" aria-busy="true">
        <p className="eyebrow">DIGITAL ASSETS</p>
        <span className="transaction-spinner" aria-hidden="true"></span>
        <h1>Signing and sending.</h1>
        <p className="intro" role="status">Keep this panel open until the transaction is finalized.</p>
      </section>
    );
    if (phase === 'complete') return (
      <section className="onboarding dapp-confirmation transaction-state">
        <p className="eyebrow">DIGITAL ASSETS</p>
        {resultStatus === 'finalized' && <span className="transaction-success" aria-hidden="true">✓</span>}
        <h1>{resultStatus === 'finalized' ? 'Transaction finalized.' : resultStatus === 'pending' ? 'Waiting for finalization.' : 'Transaction not completed.'}</h1>
        <p className="intro" role="status">
          {resultStatus === 'finalized'
            ? `${assets.length === 1 ? 'The record is' : `All ${assets.length} records are`} on the Main Net. Return to ${pending.origin} to continue.`
            : (resultStatus === 'pending' && digitalResult?.error ? pendingError(digitalResult.error) : digitalResult?.error) || 'Check the transaction in the Explorer before trying again.'}
        </p>
        {digitalResult?.extrinsicHash && <div className="confirmation-address"><span>Transaction</span><code>{digitalResult.extrinsicHash}</code></div>}
        <button className="primary-button" type="button" onClick={backToWallet}>Back to wallet</button>
      </section>
    );
    return (
      <section className="onboarding dapp-confirmation">
        <p className="eyebrow">DIGITAL ASSETS</p>
        <h1>Record Digital Assets</h1>
        <div className="confirmation-address"><span>Site</span><code>{pending.origin}</code></div>
        <div className="confirmation-address"><span>Account</span><code>{pending.account.address}</code></div>
        <p className="digital-assets-count">Assets <strong>{assets.length}</strong></p>
        <DigitalAssetList assets={assets} />
        <p className="intro">This writes public records to the Main Net. They cannot be deleted. It does not move tokens.</p>
        <div className="preview-card">
          <p>Network fee <strong>{formatMfcExact(preview.fee)}</strong></p>
          <p>Remaining native balance <strong>{formatMfcExact(preview.remaining)}</strong></p>
        </div>
        {error && <p className="form-error" role="alert">{friendlyError(error)}</p>}
        {/* The password or biometrics for every signature, as in the wallet itself */}
        <ConfirmSigning busy={busy} disabled={!confirmReady} label="Sign and send" busyLabel="Signing and sending…" onConfirm={(password) => resolve(true, password)} />
        <div className="delete-actions">
          <button className="secondary-button" type="button" disabled={busy} onClick={() => resolve(false)}>Reject</button>
        </div>
      </section>
    );
  }

  if (phase === 'signing') return (
    <section className="onboarding dapp-confirmation transaction-state" aria-busy="true">
      <p className="eyebrow">TRANSACTION IN PROGRESS</p>
      <span className="transaction-spinner" aria-hidden="true"></span>
      <h1>Signing and sending.</h1>
      <p className="intro" role="status">Keep this panel open. The transaction is being signed, broadcast and awaited until finalization. MF Tokens will advance when it completes.</p>
    </section>
  );

  if (phase === 'complete' && pending && pending.kind !== 'connect' && resultStatus !== 'finalized' && resultStatus !== 'metadataRequired') return (
    <section className="onboarding dapp-confirmation transaction-state">
      <h1>{resultStatus === 'pending' ? 'Waiting for finalization.' : 'Transaction not completed.'}</h1>
      <p className="intro" role="status">{resultError ? (resultStatus === 'pending' ? pendingError(resultError) : friendlyError(resultError)) : 'Check the transaction in the Explorer before trying again.'}</p>
      {resultHash && <div className="confirmation-address"><span>Transaction</span><code>{resultHash}</code></div>}
      <button className="primary-button" type="button" onClick={backToWallet}>Back to wallet</button>
    </section>
  );

  if (phase === 'complete' && pending) return (
    <section className="onboarding dapp-confirmation transaction-state">
      <p className="eyebrow">TRANSACTION COMPLETE</p>
      <span className="transaction-success" aria-hidden="true">✓</span>
      <h1>{resultStatus === 'metadataRequired' ? 'Asset created.' : 'Transaction finalized.'}</h1>
      <p className="intro" role="status">
        {pending.metadataId
          ? 'Metadata is finalized. Return to MF Tokens to continue with the initial mint.'
          : pending.input?.operation === 'create'
            ? resultStatus === 'metadataRequired'
              ? 'The asset is created, but its metadata was not set. Return to MF Tokens and sign the metadata.'
              : 'The asset and its metadata are finalized. Return to MF Tokens to continue with the initial mint.'
            : pending.input?.operation === 'mint'
              ? 'The initial mint is finalized. Return to MF Tokens to see your token.'
              : 'The operation is finalized. Return to MF Tokens to review your assets.'}
      </p>
      <button className="primary-button" type="button" onClick={backToWallet}>Back to wallet</button>
    </section>
  );

  if (error && !pending) return <section className="onboarding"><p className="eyebrow">DAPP REQUEST</p><h1>Request unavailable.</h1><p className="form-error" role="alert">{friendlyError(error)}</p><button className="secondary-button" type="button" onClick={backToWallet}>Back to wallet</button></section>;
  if (!pending) return <p className="intro">Loading confirmation…</p>;
  const preview = pending.preview;

  return (
    <section className={`onboarding dapp-confirmation${pending.kind === 'sign' ? ' token-request' : ''}`}>
      <p className="eyebrow">{pending.kind === 'connect' ? 'CONNECTION REQUEST' : 'SIGN TOKEN OPERATION'}</p>
      <h1>{pending.kind === 'connect' ? 'Connect to MF Tokens.' : 'Review token operation.'}</h1>
      <div className="confirmation-address"><span>Site</span><code>{pending.origin}</code></div>
      {pending.kind === 'connect' ? (
        <>
          <p className="intro">This site will see the address, name and type of the selected account and the date you added it. It gets no seed phrase, private key, password or automatic signing permission.</p>
          <DappAccountPicker accounts={state.accounts.filter(account => account.kind !== 'watchOnly')} value={accountId} onChange={setAccountId} />
        </>
      ) : (
        <>
          <p className="intro">Verify the network, asset, amount and fee. The wallet will show transaction progress until finalization.</p>
          <div className="confirmation-address"><span>Account “{cleanText(pending.account.name)}” · {NETWORK_LABEL}</span><code>{pending.account.address}</code></div>
          {isBurn(preview?.recipient) && <BurnWarning what="tokens" />}
          {preview && (
            <div className="preview-card">
              <p>Operation <strong>{preview.operation.toUpperCase()} · ASSET #{preview.assetId}</strong></p>
              {preview.name && <p>Name <strong>{tokenText(preview.name)} {tokenText(preview.symbol) ? `(${tokenText(preview.symbol)})` : ''}</strong> · UNVERIFIED</p>}
              {preview.logoMime && <p>Logo <strong>{preview.logoMime} · {Math.floor((preview.logoData || '').length * 3 / 4)} bytes</strong></p>}
              {preview.website && <p>Website <strong>{preview.website}</strong></p>}
              {preview.xHandle && <p>X <strong>{preview.xHandle}</strong></p>}
              {preview.operation === 'lockMint' && <p>Additional mint <strong>Off after this. Not permanent: the token owner can turn it on again</strong></p>}
              {preview.operation === 'destroy' && <p>Token details <strong>Name, symbol and decimals are cleared. The asset stays on chain, and its owner can set them and mint again</strong></p>}
              {preview.recipient && (() => { const shown = recipientDisplay(preview.recipient); return <div className={`confirmation-address${shown.burn ? ' burn-recipient' : ''}`}><span>{shown.label}</span><code>{shown.address}</code></div>; })()}
              {preview.operation === 'create' && <p>Transactions <strong>Create the asset, then set its name, symbol and decimals</strong></p>}
              {preview.operation === 'freeze' && <p>Transfers <strong>Disabled for every holder until the admin unfreezes the token</strong></p>}
              {preview.operation === 'thaw' && <p>Transfers <strong>Enabled again for every holder</strong></p>}
              {preview.recipientTouchRequired && <p>Recipient balance <strong>Opened by you first (refundable 0.001 MFC deposit), because the recipient has no MFC</strong></p>}
              {preview.operation !== 'create' && preview.operation !== 'destroy' && preview.operation !== 'lockMint' && preview.operation !== 'freeze' && preview.operation !== 'thaw' && preview.operation !== 'projectMetadata' && <p>Amount <strong>{formatAsset(preview.amount, preview.decimals, preview.symbol)}</strong></p>}
              <p>Network fee, about <strong>{formatMfcExact(preview.fee)}</strong></p>
              <p>Fee + refundable reserves <strong>{formatMfcExact(preview.nativeTotal)}</strong></p>
              <p>MFC balance after <strong>{formatMfcExact(preview.remaining)}</strong></p>
            </div>
          )}
        </>
      )}
      {error && <p className="form-error" role="alert">{friendlyError(error)}</p>}
      {pending.kind !== 'connect' && <ConfirmSigning busy={busy} disabled={!confirmReady} label="Sign and send" busyLabel="Signing and sending…" onConfirm={(password) => resolve(true, password)} />}
      <div className="delete-actions">
        <button className="secondary-button" type="button" disabled={busy} onClick={() => resolve(false)}>Reject</button>
        {pending.kind === 'connect' && <button className="primary-button" type="button" disabled={!confirmReady || busy || !accountId} onClick={() => resolve(true)}>Approve connection</button>}
      </div>
    </section>
  );
}
