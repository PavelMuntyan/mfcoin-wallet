import { useState } from 'react';
import { sendChainRequest } from './api';

/**
 * Two proven histories of the network. The warning always stays; a person may let exactly one payment through,
 * for ten minutes, after reading it (owner decision 2026-12-26).
 */
export function AlarmNotice() {
  const [allowed, setAllowed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function allowOne() {
    setBusy(true);
    setError('');
    try {
      await sendChainRequest({ type: 'chain.allowOnePayment', request: {} });
      setAllowed(true);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Not allowed');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="proven-alarm" role="alert">
      <p>Two histories of the network were found. Do not send or accept payments.</p>
      {allowed ? (
        <p className="proven-alarm-allowed">One payment is allowed in the next 10 minutes. The warning stays.</p>
      ) : (
        <button className="secondary-button proven-alarm-button" type="button" disabled={busy} onClick={allowOne}>Allow one payment with warning</button>
      )}
      {error && <p className="proven-alarm-allowed">{error}</p>}
    </div>
  );
}

/** The validators changed in a way this release cannot follow: balances stay unproven until the wallet is updated. */
export function UpdateNotice() {
  return (
    <div className="update-notice" role="status">
      <strong>A new wallet version is available — update required</strong>
      <span>This version can no longer prove balances after a change of the validators. Payments still work.</span>
      <a href="https://mf.life/wallet/" target="_blank" rel="noreferrer">Get the new version</a>
    </div>
  );
}
