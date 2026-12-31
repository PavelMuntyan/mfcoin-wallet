import { FormEvent, ReactNode, useEffect, useState } from 'react';
import { getBiometricStatus, requestBiometricUnlock } from '../web/biometric';
import { friendlyError } from './messages';

interface Props {
  busy: boolean;
  disabled?: boolean;
  label: string;
  busyLabel: string;
  /** Default «Password to sign». */
  passwordLabel?: string;
  /** Default: the label «with biometrics». */
  biometricLabel?: string;
  /** The button of something that cannot be undone. */
  danger?: boolean;
  /** Fields above the password. */
  children?: ReactNode;
  onConfirm(password: string): Promise<void> | void;
}

/** D-09: a transaction signed in the wallet needs the password or biometrics each time. */
export function ConfirmSigning({ busy, disabled, label, busyLabel, passwordLabel = 'Password to sign', biometricLabel = `${label} with biometrics`, danger, children, onConfirm }: Props) {
  const [password, setPassword] = useState('');
  const [biometric, setBiometric] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    void getBiometricStatus().then((status) => {
      if (active) setBiometric(status.enabled && status.sessionReady !== false);
    }).catch(() => undefined);
    return () => { active = false; };
  }, []);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!password || busy || disabled) return;
    const value = password;
    setPassword('');
    await onConfirm(value);
  }

  async function useBiometrics() {
    setError('');
    try {
      const value = await requestBiometricUnlock();
      await onConfirm(value);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Biometric confirmation failed. Use your password');
    }
  }

  return (
    <form className="form-stack confirm-signing" onSubmit={submit} noValidate>
      {children}
      <label>{passwordLabel}<input type="password" value={password} onChange={(event) => setPassword(event.target.value)} autoComplete="off" required /></label>
      <button className={danger ? 'danger-button' : 'primary-button'} type="submit" disabled={busy || disabled || !password}>{busy ? busyLabel : label}</button>
      {biometric && <button className="secondary-button" type="button" disabled={busy || disabled} onClick={useBiometrics}>{busy ? busyLabel : biometricLabel}</button>}
      {error && <p className="form-error" role="alert">{friendlyError(error)}</p>}
    </form>
  );
}
