import { FormEvent, useEffect, useState } from 'react';
import { sendWalletRequest } from './api';
import type { PublicAccount, SecretFormat, WalletState } from '../shared/accounts';
import { copySecret as copySecretToClipboard } from './clipboard';
import { NetworksSettings } from './Networks';
import { disableBiometric, getBiometricStatus, type BiometricStatus } from '../web/biometric';

interface Props {
  account: PublicAccount;
  onChange: (state: WalletState) => void;
  onDeleted: (state: WalletState) => void;
}

function CopyIcon() {
  return <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true"><rect x="5.5" y="5.5" width="8" height="8" rx="1.5" fill="none" stroke="currentColor" /><path d="M3.5 10.5h-1v-9h9v1" fill="none" stroke="currentColor" /></svg>;
}

export default function SettingsPanel({ account, onChange, onDeleted }: Props) {
  const [format, setFormat] = useState<SecretFormat>(account.kind === 'seed' ? 'seedPhrase' : 'privateKey');
  const [password, setPassword] = useState('');
  const [deletePassword, setDeletePassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [secret, setSecret] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [showDelete, setShowDelete] = useState(false);
  const [biometric, setBiometric] = useState<BiometricStatus>({ supported: false, available: false, enabled: false });

  useEffect(() => {
    setFormat(account.kind === 'seed' ? 'seedPhrase' : 'privateKey');
    setPassword('');
    setDeletePassword('');
    setConfirmation('');
    setSecret('');
    setShowDelete(false);
    setError('');
    setNotice('');
    void getBiometricStatus().then(setBiometric);
  }, [account.id, account.kind]);

  useEffect(() => {
    if (!secret) return;
    const timer = setTimeout(() => setSecret(''), 10_000);
    return () => clearTimeout(timer);
  }, [secret]);

  async function reveal(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError('');
    setNotice('');
    setSecret('');
    try {
      const response = await sendWalletRequest({ type: 'accounts.exportSecret', request: { id: account.id, password, format } });
      if (!response.secret) throw new Error('Secret export failed');
      setSecret(response.secret);
      setPassword('');
      onChange(response.state);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Secret export failed');
    } finally {
      setBusy(false);
    }
  }

  async function copySecret() {
    if (!secret) return;
    try {
      await copySecretToClipboard(secret);
      setNotice('Secret copied. The wallet empties the clipboard in 30 seconds. Clipboard history and other applications can still keep a copy.');
    } catch {
      setError('Clipboard access was denied');
    }
  }

  function disableBiometrics() {
    setError('');
    setNotice('');
    try {
      disableBiometric();
      setBiometric({ ...biometric, enabled: false });
      setNotice('Biometric unlock is disabled. Your wallet password is still required.');
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Unable to disable biometric unlock');
    }
  }

  async function remove(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const response = await sendWalletRequest({ type: 'accounts.remove', request: { id: account.id, password: deletePassword } });
      setDeletePassword('');
      setConfirmation('');
      setSecret('');
      onDeleted(response.state);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Account deletion failed');
    } finally {
      setBusy(false);
    }
  }

  return (
    <details className="settings-panel">
      <summary>Settings</summary>
      <div className="settings-content">
        <section>
          <h3>Security & backup</h3>
          {biometric.supported && (
            <div className="biometric-setting">
              <div>
                <h4>Biometric unlock</h4>
                <p>{biometric.enabled ? `Enabled on this device. The encrypted credential is protected by ${biometric.mode === 'prf' ? 'your passkey' : 'Android Keystore'}.` : biometric.available ? 'To enable biometrics, lock the wallet and select the biometric option during password login.' : 'No compatible biometric authentication is currently enrolled.'}</p>
              </div>
              {biometric.enabled && <button className="secondary-button" type="button" onClick={disableBiometrics}>Disable</button>}
            </div>
          )}
          {account.kind !== 'watchOnly' ? (
            <>
              <p>Export only in a private place. Anyone with this secret controls your funds. Screenshots, screen recordings, other applications and clipboard history can expose it.</p>
              <form className="form-stack" onSubmit={reveal}>
                {account.kind === 'seed' && (
                  <div className="export-format" role="group" aria-label="Export format">
                    <span className="field-label">Export format</span>
                    <div className="export-format-buttons">
                      <button type="button" aria-pressed={format === 'seedPhrase'} onClick={() => { setFormat('seedPhrase'); setSecret(''); }}>Seed phrase</button>
                      <button type="button" aria-pressed={format === 'privateKey'} onClick={() => { setFormat('privateKey'); setSecret(''); }}>Private key · Sr25519</button>
                    </div>
                    {format === 'privateKey' && <small>32-byte Sr25519 secret seed</small>}
                  </div>
                )}
                <label>Wallet password<input type="password" value={password} onChange={(event) => setPassword(event.target.value)} autoComplete="off" required /></label>
                <button className={`secondary-button reveal-secret-button${secret ? '' : ' glow'}`} type="submit" disabled={busy}>Reveal secret for 10 seconds</button>
              </form>
              <div className="secret-export">
                <code>{secret || '••••••••••••••••••••••••••••••••'}</code>
                {secret && (
                  <div className="secret-actions">
                    <button className="text-button" type="button" onClick={() => setSecret('')}>Hide now</button>
                    <button className="text-button copy-secret-button" type="button" onClick={copySecret}><CopyIcon /> Copy secret</button>
                  </div>
                )}
              </div>
            </>
          ) : (
            <p>This watch-only account contains a public address only. There is no private key to export.</p>
          )}
        </section>

        {account.kind === 'seed' && <NetworksSettings />}

        <section className="delete-section">
          <h3>Delete account</h3>
          {!showDelete ? (
            <button className="secondary-button" type="button" onClick={() => setShowDelete(true)}>Delete from this device</button>
          ) : (
            <form className="form-stack" onSubmit={remove}>
              <p>This removes the account and its local history. Without a seed phrase or private key backup, funds cannot be recovered.</p>
              <label>Type DELETE to confirm<input value={confirmation} onChange={(event) => setConfirmation(event.target.value)} autoComplete="off" required pattern="DELETE" /></label>
              <label>Wallet password<input type="password" value={deletePassword} onChange={(event) => setDeletePassword(event.target.value)} autoComplete="off" required /></label>
              <div className="delete-actions">
                <button className="secondary-button" type="button" onClick={() => { setShowDelete(false); setConfirmation(''); setDeletePassword(''); }}>Cancel</button>
                <button className="danger-button" type="submit" disabled={busy || confirmation !== 'DELETE'}>Delete account</button>
              </div>
            </form>
          )}
        </section>
        {error && <p className="form-error" role="alert">{error}</p>}
        {notice && <p className="form-notice" role="status">{notice}</p>}
      </div>
    </details>
  );
}
