import { FormEvent, useEffect, useState } from 'react';
import { sendWalletRequest } from './api';
import type { WalletState } from '../shared/accounts';
import { formProblem, friendlyError } from './messages';
import { enableBiometric, getBiometricStatus, requestBiometricUnlock, type BiometricStatus } from '../web/biometric';

/** What a new user came for: it decides which form is open after the password. */
export type FirstStep = 'new' | 'import';

interface Props {
  initialized: boolean;
  onComplete: (state: WalletState, notice?: string, firstStep?: FirstStep) => void;
}

export default function Onboarding({ initialized, onComplete }: Props) {
  const [firstStep, setFirstStep] = useState<FirstStep>();
  const [password, setPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [useBiometric, setUseBiometric] = useState(false);
  const [biometric, setBiometric] = useState<BiometricStatus>({ supported: false, available: false, enabled: false });

  useEffect(() => {
    // Older versions kept the last setup failure and repeated it on every lock screen.
    localStorage.removeItem('mfcoin.biometric.setupError.v1');
  }, []);

  useEffect(() => {
    if (!initialized) return;
    let active = true;
    void getBiometricStatus().then((status) => {
      if (active) setBiometric(status);
    });
    return () => { active = false; };
  }, [initialized]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError('');
    const form = event.currentTarget;
    if (password.length < 10) {
      setError('Password must contain at least 10 characters');
      return;
    }
    if (!initialized && password !== confirmation) {
      setError('Passwords do not match');
      return;
    }
    const problem = formProblem(form);
    if (problem) {
      setError(problem);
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
          biometricNotice = status.mode === 'assertion'
            ? 'Biometric unlock is enabled for this Chrome session. Your password will be required after restarting Chrome.'
            : 'Biometric unlock is enabled on this device.';
        } catch (caught) {
          const reason = caught instanceof Error ? caught.message : 'Unsupported authenticator';
          biometricNotice = `Biometric unlock was not enabled: ${reason}. Your wallet is unlocked with the password.`;
        }
      }
      setPassword('');
      setConfirmation('');
      onComplete(response.state, biometricNotice, firstStep);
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

  if (!initialized && !firstStep) {
    return (
      <section className="onboarding">
        <p className="eyebrow">WELCOME</p>
        <h1>Welcome to MFCoin Wallet.</h1>
        <p className="intro">Your seed phrase and keys stay on this device. Anyone who has them can take your MFC.</p>
        <div className="form-stack">
          <button className="primary-button" type="button" onClick={() => setFirstStep('new')}>Create a new wallet</button>
          <button className="secondary-button" type="button" onClick={() => setFirstStep('import')}>I already have a seed phrase</button>
        </div>
      </section>
    );
  }

  return (
    <section className="onboarding">
      <p className="eyebrow">{initialized ? 'WELCOME BACK' : 'PROTECT YOUR WALLET'}</p>
      <h1>{initialized ? 'Unlock your wallet.' : 'Create a strong password.'}</h1>
      {initialized && <p className="intro">{biometric.enabled && biometric.sessionReady !== false ? 'Use biometrics or enter your password to decrypt your accounts on this device.' : 'Enter your password to decrypt your accounts on this device.'}</p>}
      {initialized && biometric.enabled && biometric.sessionReady !== false && (
        <button className="secondary-button biometric-unlock" type="button" onClick={unlockWithBiometrics} disabled={busy}>
          <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M12 3a9 9 0 0 0-9 9m9-6a6 6 0 0 0-6 6m6-3a3 3 0 0 0-3 3c0 4-2 6-2 6m5-12a6 6 0 0 1 6 6m-9 3c0 3-1 5-2 7m5-10c0 4-1 7-2 9m5-15a9 9 0 0 1 3 6m-6 0c0 4-1 7-2 9m5-9c0 3-1 6-2 8" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" /></svg>
          {busy ? 'Please wait…' : 'Unlock with biometrics'}
        </button>
      )}
      <form className="form-stack" onSubmit={submit} noValidate>
        <label>
          Password
          <input
            autoFocus
            type="password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            autoComplete="off"
            minLength={10}
            required
          />
          {!initialized && <small className="field-hint">At least 10 characters</small>}
        </label>
        {!initialized && (
          <label>
            Confirm password
            <input
              type="password"
              value={confirmation}
              onChange={(event) => setConfirmation(event.target.value)}
              autoComplete="off"
              minLength={10}
              required
            />
          </label>
        )}
        {initialized && biometric.enabled && biometric.sessionReady === false && <p className="form-info" role="status">Your biometric session expired after restarting Chrome. Log in with your password and select the option below to restore biometric unlock.</p>}
        {initialized && biometric.available && (!biometric.enabled || biometric.sessionReady === false) && (
          <button className="biometric-option" type="button" role="switch" aria-checked={useBiometric} onClick={() => setUseBiometric(current => !current)}>
            <span className="switch-track" aria-hidden="true"><span className="switch-thumb" /></span>
            <span>Enable biometric unlock after this password login</span>
          </button>
        )}
        {!initialized && <p className="form-info">If you forget the password, you need your seed phrase or private key to get your MFC back. MF Life cannot reset it.</p>}
        <button className="primary-button" type="submit" disabled={busy}>
          {busy ? 'Please wait…' : initialized ? 'Unlock with password' : 'Create password'}
        </button>
        {error && <p className="form-error" role="alert">{friendlyError(error)}</p>}
      </form>
    </section>
  );
}
