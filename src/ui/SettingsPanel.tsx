import { FormEvent, useEffect, useRef, useState } from 'react';
import { sendWalletRequest } from './api';
import type { PublicAccount, SecretFormat, WalletState } from '../shared/accounts';
import { copySecret as copySecretToClipboard } from './clipboard';
import { NetworksSettings } from './Networks';
import ConnectedSite, { sitesCanConnect } from './ConnectedSite';
import { formProblem, friendlyError } from './messages';
import { disableBiometric, getBiometricStatus, type BiometricStatus } from '../web/biometric';

/** A revealed phrase or key stays until «Hide», but never longer than this. */
const SECRET_VISIBLE_MS = 90_000;
type Spot = 'biometric' | 'reveal' | 'secret' | 'delete';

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
  const [error, setError] = useState<{ at: Spot; text: string }>();
  const [notice, setNotice] = useState<{ at: Spot; text: string }>();
  // A reply that arrives after the panel was closed or the account changed must not show a secret.
  const revealGeneration = useRef(0);
  const secretBox = useRef<HTMLDivElement>(null);
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);
  const [showDelete, setShowDelete] = useState(false);
  const [biometric, setBiometric] = useState<BiometricStatus>({ supported: false, available: false, enabled: false });

  useEffect(() => {
    setFormat(account.kind === 'seed' ? 'seedPhrase' : 'privateKey');
    setPassword('');
    setDeletePassword('');
    setConfirmation('');
    revealGeneration.current += 1;
    setSecret('');
    setShowDelete(false);
    setError(undefined);
    setNotice(undefined);
    void getBiometricStatus().then(setBiometric);
  }, [account.id, account.kind]);

  useEffect(() => {
    if (!secret) return;
    secretBox.current?.scrollIntoView({ block: 'nearest' });
    const timer = setTimeout(() => setSecret(''), SECRET_VISIBLE_MS);
    return () => clearTimeout(timer);
  }, [secret]);

  // Leaving the wallet (another app or tab, screen off) hides the secret at once.
  useEffect(() => {
    const hide = () => {
      if (!document.hidden) return;
      revealGeneration.current += 1;
      setSecret('');
    };
    document.addEventListener('visibilitychange', hide);
    return () => document.removeEventListener('visibilitychange', hide);
  }, []);

  /** The wallet's own words for an empty field instead of the browser's bubble. */
  function incomplete(at: Spot, event: FormEvent<HTMLFormElement>): boolean {
    event.preventDefault();
    const problem = formProblem(event.currentTarget);
    if (problem) {
      setNotice(undefined);
      setError({ at, text: problem });
    }
    return Boolean(problem);
  }

  function messages(at: Spot) {
    return (
      <>
        {error?.at === at && <p className="form-error" role="alert">{friendlyError(error.text)}</p>}
        {notice?.at === at && <p className="form-notice" role="status">{notice.text}</p>}
      </>
    );
  }

  async function reveal(event: FormEvent<HTMLFormElement>) {
    if (incomplete('reveal', event)) return;
    const generation = ++revealGeneration.current;
    setBusy(true);
    setError(undefined);
    setNotice(undefined);
    setSecret('');
    try {
      const response = await sendWalletRequest({ type: 'accounts.exportSecret', request: { id: account.id, password, format } });
      if (!response.secret) throw new Error('Secret export failed');
      if (generation === revealGeneration.current && !document.hidden) setSecret(response.secret);
      setPassword('');
      onChange(response.state);
    } catch (caught) {
      setError({ at: 'reveal', text: caught instanceof Error ? caught.message : 'Secret export failed' });
    } finally {
      setBusy(false);
    }
  }

  async function copySecret() {
    if (!secret) return;
    try {
      await copySecretToClipboard(secret);
      setNotice({ at: 'secret', text: 'Secret copied. The wallet empties the clipboard in 30 seconds. Clipboard history and other applications can still keep a copy.' });
    } catch {
      setError({ at: 'secret', text: 'Clipboard access was denied' });
    }
  }

  function disableBiometrics() {
    setError(undefined);
    setNotice(undefined);
    try {
      disableBiometric();
      setBiometric({ ...biometric, enabled: false });
      setNotice({ at: 'biometric', text: 'Biometric unlock is disabled. Your wallet password is still required.' });
    } catch (caught) {
      setError({ at: 'biometric', text: caught instanceof Error ? caught.message : 'Unable to disable biometric unlock' });
    }
  }

  async function remove(event: FormEvent<HTMLFormElement>) {
    if (incomplete('delete', event)) return;
    setBusy(true);
    setError(undefined);
    setNotice(undefined);
    try {
      const response = await sendWalletRequest({ type: 'accounts.remove', request: { id: account.id, password: deletePassword } });
      setDeletePassword('');
      setConfirmation('');
      setSecret('');
      onDeleted(response.state);
    } catch (caught) {
      setError({ at: 'delete', text: caught instanceof Error ? caught.message : 'Account deletion failed' });
    } finally {
      setBusy(false);
    }
  }

  return (
    <details className="settings-panel" onToggle={(event) => {
      setOpen(event.currentTarget.open);
      if (!event.currentTarget.open) {
        revealGeneration.current += 1;
        setSecret('');
        setPassword('');
      }
    }}>
      <summary>Settings</summary>
      <div className="settings-content">
        {sitesCanConnect() && <ConnectedSite open={open} />}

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
          {messages('biometric')}
          {account.kind !== 'watchOnly' ? (
            <>
              <p>Export only in a private place. Anyone with this secret controls your funds. Screenshots, screen recordings, other applications and clipboard history can expose it.</p>
              <form className="form-stack" onSubmit={reveal} noValidate>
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
                <button className={`secondary-button reveal-secret-button${secret ? '' : ' glow'}`} type="submit" disabled={busy}>{format === 'seedPhrase' ? 'Show seed phrase' : 'Show private key'}</button>
                {messages('reveal')}
              </form>
              <div className="secret-export" ref={secretBox}>
                {secret && format === 'seedPhrase' ? (
                  <ol className="seed-grid" aria-label="Seed phrase words">
                    {secret.trim().split(/\s+/).map((word, index) => <li key={index}>{word}</li>)}
                  </ol>
                ) : (
                  <code>{secret || '••••••••••••••••••••••••••••••••'}</code>
                )}
                {secret && (
                  <>
                    <p className="secret-hint">Hides by itself after 90 seconds or when you leave the wallet.</p>
                    <div className="secret-actions">
                      <button className="secondary-button" type="button" onClick={() => setSecret('')}>Hide</button>
                      <button className="text-button copy-secret-button" type="button" onClick={copySecret}><CopyIcon /> Copy secret</button>
                    </div>
                  </>
                )}
                {messages('secret')}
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
            <form className="form-stack" onSubmit={remove} noValidate>
              <p>This removes the account and its local history. Without a seed phrase or private key backup, funds cannot be recovered.</p>
              <label>Type DELETE to confirm<input value={confirmation} onChange={(event) => setConfirmation(event.target.value)} autoComplete="off" required pattern="DELETE" /></label>
              <label>Wallet password<input type="password" value={deletePassword} onChange={(event) => setDeletePassword(event.target.value)} autoComplete="off" required /></label>
              <div className="delete-actions">
                <button className="secondary-button" type="button" onClick={() => { setShowDelete(false); setConfirmation(''); setDeletePassword(''); }}>Cancel</button>
                <button className="danger-button" type="submit" disabled={busy || confirmation !== 'DELETE'}>Delete account</button>
              </div>
              {messages('delete')}
            </form>
          )}
        </section>
      </div>
    </details>
  );
}
