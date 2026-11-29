import { FormEvent, useEffect, useState } from 'react';
import { sendWalletRequest } from './api';
import type { WalletState } from '../shared/accounts';
import { enableBiometric, getBiometricStatus, requestBiometricUnlock, type BiometricStatus } from '../web/biometric';

interface Props {
  initialized: boolean;
  onComplete: (state: WalletState, notice?: string) => void;
}

export default function Onboarding({ initialized, onComplete }: Props) {
  const [password, setPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [useBiometric, setUseBiometric] = useState(false);
  const [biometric, setBiometric] = useState<BiometricStatus>({ supported: false, available: false, enabled: false });
  const [biometricError, setBiometricError] = useState(() => localStorage.getItem('mfcoin.biometric.setupError.v1') || '');

  useEffect(() => {
    if (!initialized) return;
    let active = true;
    void getBiometricStatus().then((status) => {
      if (active) setBiometric(status);
    });
    return () => { active = false; };
  }, [initialized]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setError('');
    if (password.length < 10) {
      setError('Password must contain at least 10 characters');
      return;
    }
    if (!initialized && password !== confirmation) {
      setError('Passwords do not match');
      return;
    }

    setBusy(true);
    try {
      const response = await sendWalletRequest({
        type: initialized ? 'wallet.unlock' : 'wallet.createPassword',
        request: { password }
      });
      let biometricNotice = '';
      if (initialized && useBiometric) {
        try {
          await enableBiometric(password);
          const status = await getBiometricStatus();
          if (!status.enabled) throw new Error('The biometric credential was not saved on this device');
          localStorage.removeItem('mfcoin.biometric.setupError.v1');
          setBiometricError('');
          biometricNotice = status.mode === 'assertion'
            ? 'Biometric unlock is enabled for this Chrome session. Your password will be required after restarting Chrome.'
            : 'Biometric unlock is enabled on this device.';
        } catch (caught) {
          const reason = caught instanceof Error ? caught.message : 'Unsupported authenticator';
          localStorage.setItem('mfcoin.biometric.setupError.v1', reason);
          setBiometricError(reason);
          biometricNotice = `Biometric unlock was not enabled: ${reason}. Your wallet is unlocked with the password.`;
        }
      }
      setPassword('');
      setConfirmation('');
      onComplete(response.state, biometricNotice);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Unable to unlock wallet');
    } finally {
      setBusy(false);
    }
  }

  async function unlockWithBiometrics() {
    setBusy(true);
    setError('');
    try {
      const credential = await requestBiometricUnlock();
      const response = await sendWalletRequest({ type: 'wallet.unlock', request: { password: credential } });
      onComplete(response.state);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Biometric unlock failed. Use your password');
      const status = await getBiometricStatus();
      setBiometric(status);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="onboarding">
      <p className="eyebrow">{initialized ? 'WELCOME BACK' : 'PROTECT YOUR WALLET'}</p>
      <h1>{initialized ? 'Unlock your wallet.' : 'Create a strong password.'}</h1>
      <p className="intro">
        {initialized
          ? biometric.enabled && biometric.sessionReady !== false ? 'Use biometrics or enter your password to decrypt your accounts on this device.' : 'Enter your password to decrypt your accounts on this device.'
          : 'This password encrypts your seed phrases and private keys. It cannot be recovered by MF Life.'}
      </p>
      {initialized && biometric.enabled && biometric.sessionReady !== false && (
        <button className="secondary-button biometric-unlock" type="button" onClick={unlockWithBiometrics} disabled={busy}>
          <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M12 3a9 9 0 0 0-9 9m9-6a6 6 0 0 0-6 6m6-3a3 3 0 0 0-3 3c0 4-2 6-2 6m5-12a6 6 0 0 1 6 6m-9 3c0 3-1 5-2 7m5-10c0 4-1 7-2 9m5-15a9 9 0 0 1 3 6m-6 0c0 4-1 7-2 9m5-9c0 3-1 6-2 8" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" /></svg>
          {busy ? 'Please wait…' : 'Unlock with biometrics'}
        </button>
      )}
      <form className="form-stack" onSubmit={submit}>
        <label>
          Password
          <input
            autoFocus
            type="password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            autoComplete={initialized ? 'current-password' : 'new-password'}
            minLength={10}
            required
          />
        </label>
        {!initialized && (
          <label>
            Confirm password
            <input
              type="password"
              value={confirmation}
              onChange={(event) => setConfirmation(event.target.value)}
              autoComplete="new-password"
              minLength={10}
              required
            />
          </label>
        )}
        {initialized && biometricError && !biometric.enabled && <p className="form-notice" role="status">Biometric unlock is not enabled: {biometricError}. Your password remains available.</p>}
        {initialized && biometric.enabled && biometric.sessionReady === false && <p className="form-notice" role="status">Your biometric session expired after restarting Chrome. Log in with your password and select the option below to restore biometric unlock.</p>}
        {initialized && biometric.available && (!biometric.enabled || biometric.sessionReady === false) && (
          <label className="biometric-option">
            <input type="checkbox" checked={useBiometric} onChange={(event) => setUseBiometric(event.target.checked)} />
            <span>Enable biometric unlock after this password login</span>
          </label>
        )}
        {error && <p className="form-error" role="alert">{error}</p>}
        <button className="primary-button" type="submit" disabled={busy}>
          {busy ? 'Please wait…' : initialized ? 'Unlock with password' : 'Create password'}
        </button>
      </form>
    </section>
  );
}
