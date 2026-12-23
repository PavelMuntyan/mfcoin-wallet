import { FormEvent, useState } from 'react';
import { sendChainRequest } from './api';

interface Props {
  onCleared(): void;
}

/**
 * Two finalized histories of the network were proven. Signing stays blocked until the person
 * clears the alarm with the wallet password (owner decision 2026-12-24), after MFCoin support
 * has confirmed which history is right.
 */
export function ProvenAlarm({ onCleared }: Props) {
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function clear(event: FormEvent) {
    event.preventDefault();
    if (!password) return;
    const value = password;
    setPassword('');
    setBusy(true);
    setError('');
    try {
      await sendChainRequest<boolean>({ type: 'chain.clearProvenAlarm', request: { password: value } });
      onCleared();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Unable to clear the alarm');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="proven-alarm" role="alert">
      <p className="form-error">Two histories of the network were found. Do not send or accept payments. The wallet signs nothing until the alarm is cleared.</p>
      <details>
        <summary>Clear the alarm</summary>
        <p className="watch-note">Clear it only after MFCoin support has confirmed which history is right. The wallet then checks balances again from the checkpoint of this release.</p>
        <form className="form-stack" onSubmit={clear}>
          <label>Wallet password<input type="password" value={password} onChange={(event) => setPassword(event.target.value)} autoComplete="current-password" required /></label>
          <button className="secondary-button" type="submit" disabled={busy || !password}>{busy ? 'Clearing…' : 'Clear the alarm'}</button>
          {error && <p className="form-error">{error}</p>}
        </form>
      </details>
    </div>
  );
}
