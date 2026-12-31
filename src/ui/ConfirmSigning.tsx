import { FormEvent, ReactNode, useEffect, useRef, useState } from 'react';
import { getBiometricStatus, requestBiometricUnlock } from '../web/biometric';
import { createConfirmGate } from './confirm-gate';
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
  const [prompting, setPrompting] = useState(false);
  const [error, setError] = useState('');
  const [gate] = useState(createConfirmGate);
  const latest = useRef({ busy, disabled, onConfirm });
  latest.current = { busy, disabled, onConfirm };
  const confirmNow = () => latest.current.busy || latest.current.disabled ? undefined : latest.current.onConfirm;

  useEffect(() => {
    gate.show();
    return () => gate.hide();
  }, []);

  useEffect(() => {
    let active = true;
    void getBiometricStatus().then((status) => {
      if (active) setBiometric(status.enabled && status.sessionReady !== false);
    }).catch(() => undefined);
    return () => { active = false; };
  }, []);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!password || busy || disabled || prompting) return;
    const value = password;
    setPassword('');
    await gate.run(() => value, confirmNow);
  }

  async function useBiometrics() {
    if (busy || disabled || prompting) return;
    setError('');
    setPrompting(true);
    try {
      const answer = async () => { try { return await requestBiometricUnlock(); } finally { setPrompting(false); } };
      if (await gate.run(answer, confirmNow) === 'changed') setError('Something changed while you confirmed. Check it and confirm again');
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Biometric confirmation failed. Use your password');
    }
  }

  return (
    <form className="form-stack confirm-signing" onSubmit={submit} noValidate>
      {children}
      <label>{passwordLabel}<input type="password" value={password} onChange={(event) => setPassword(event.target.value)} autoComplete="off" required /></label>
      <button className={danger ? 'danger-button' : 'primary-button'} type="submit" disabled={busy || disabled || prompting || !password}>{busy ? busyLabel : label}</button>
      {biometric && <button className="secondary-button" type="button" disabled={busy || disabled || prompting} onClick={useBiometrics}>{busy ? busyLabel : prompting ? 'Waiting for biometrics…' : biometricLabel}</button>}
      {error && <p className="form-error" role="alert">{friendlyError(error)}</p>}
    </form>
  );
}
