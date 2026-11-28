import { useEffect, useState } from 'react';
import type { PendingDappRequest } from '../shared/dapp';
import type { WalletState } from '../shared/accounts';
import { sendDappRequest } from './dapp-api';
import { formatAsset, formatMfc } from './format';

interface Props {
  id: string;
  state: WalletState;
}

export default function DappRequestPanel({ id, state }: Props) {
  const [pending, setPending] = useState<PendingDappRequest>();
  const [accountId, setAccountId] = useState(state.currentAccountId || state.accounts[0]?.id || '');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void sendDappRequest<PendingDappRequest>('dapp.getPending', { id })
      .then(setPending)
      .catch(caught => setError(caught instanceof Error ? caught.message : 'Unable to load confirmation'));
  }, [id]);

  async function resolve(approved: boolean) {
    setBusy(true);
    setError('');
    try {
      await sendDappRequest('dapp.resolve', { id, approved, accountId });
      window.close();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Unable to complete request');
      setBusy(false);
    }
  }

  if (error && !pending) return <section className="onboarding"><p className="eyebrow">DAPP REQUEST</p><h1>Request unavailable.</h1><p className="form-error" role="alert">{error}</p><button className="secondary-button" type="button" onClick={() => window.close()}>Close</button></section>;
  if (!pending) return <p className="intro">Loading confirmation…</p>;
  const preview = pending.preview;

  return (
    <section className="onboarding dapp-confirmation">
      <p className="eyebrow">{pending.kind === 'connect' ? 'CONNECTION REQUEST' : 'SIGN TOKEN OPERATION'}</p>
      <h1>{pending.kind === 'connect' ? 'Connect to MF Tokens.' : 'Review token operation.'}</h1>
      <div className="confirmation-address"><span>Site</span><code>{pending.origin}</code></div>
      {pending.kind === 'connect' ? (
        <>
          <p className="intro">Share only the selected public address with this site. No seed phrase, private key, password or automatic signing permission is shared.</p>
          <label>Account
            <select value={accountId} onChange={event => setAccountId(event.target.value)}>
              {state.accounts.filter(account => account.kind !== 'watchOnly').map(account => <option key={account.id} value={account.id}>{account.name} · {account.address}</option>)}
            </select>
          </label>
        </>
      ) : (
        <>
          <p className="intro">Every operation requires your explicit signature. Verify the network, asset, amount and fee before continuing.</p>
          <div className="confirmation-address"><span>Account</span><code>{pending.account.address}</code></div>
          {preview && (
            <div className="preview-card">
              <p>Operation <strong>{preview.operation.toUpperCase()} · ASSET #{preview.assetId}</strong></p>
              {preview.name && <p>Name <strong>{preview.name} {preview.symbol ? `(${preview.symbol})` : ''}</strong></p>}
              {preview.recipient && <div className="confirmation-address"><span>Recipient</span><code>{preview.recipient}</code></div>}
              {preview.operation !== 'create' && <p>Amount <strong>{formatAsset(preview.amount, preview.decimals, preview.symbol)}</strong></p>}
              <p>Maximum total gas <strong>{formatMfc(preview.fee)}</strong></p>
              <p>Gas + refundable reserves <strong>{formatMfc(preview.nativeTotal)}</strong></p>
              <p>Remaining native MFC <strong>{formatMfc(preview.remaining)}</strong></p>
            </div>
          )}
        </>
      )}
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="delete-actions">
        <button className="secondary-button" type="button" disabled={busy} onClick={() => resolve(false)}>Reject</button>
        <button className="primary-button" type="button" disabled={busy || (pending.kind === 'connect' && !accountId)} onClick={() => resolve(true)}>{pending.kind === 'connect' ? 'Approve connection' : 'Sign and send'}</button>
      </div>
    </section>
  );
}
