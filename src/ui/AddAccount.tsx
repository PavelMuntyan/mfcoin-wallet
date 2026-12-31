import { FormEvent, useEffect, useRef, useState } from 'react';
import { sendWalletRequest } from './api';
import { formProblem, friendlyError } from './messages';
import { useSystemBack } from './useSystemBack';
import ViewHeader from './ViewHeader';
import type { AccountResponse, BackupChallenge, WalletState } from '../shared/accounts';
import { ADDRESS_HRP, NETWORK_LABEL, WALLET_NETWORK } from '../shared/network';

export type AccountTab = 'new' | 'import' | 'watchOnly';
/** Which button a message belongs to. */
type Spot = 'backup' | 'create' | 'seed' | 'key' | 'watch';

interface Props {
  accounts: number;
  firstTab: AccountTab;
  /** Absent while there is no account to go back to. */
  onBack?(): void;
  onAdded(state: WalletState, notice: string): void;
}

const ACCOUNT_TABS: { id: AccountTab; label: string }[] = [
  { id: 'new', label: 'New' },
  { id: 'import', label: 'Import' },
  { id: 'watchOnly', label: 'Watch-only' }
];

function discard(creationId: string): void {
  void sendWalletRequest({ type: 'accounts.discardBackup', request: { creationId } }).catch(() => undefined);
}

/** New, import or watch-only. Everything typed here is gone when the view closes. */
export default function AddAccount({ accounts, firstTab, onBack, onAdded }: Props) {
  const [name, setName] = useState(`Account ${accounts + 1}`);
  const [mnemonic, setMnemonic] = useState('');
  const [privateKey, setPrivateKey] = useState('');
  const [watchAddress, setWatchAddress] = useState('');
  const [activeTab, setActiveTab] = useState<AccountTab>(firstTab);
  const [backup, setBackup] = useState<BackupChallenge>();
  const [backupWords, setBackupWords] = useState<string[]>([]);
  const [backupHidden, setBackupHidden] = useState(false);
  const [error, setError] = useState<{ at: Spot; text: string }>();
  const [notice, setNotice] = useState<{ at: Spot; text: string }>();
  const [busy, setBusy] = useState(false);

  const mounted = useRef(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

  /** The words belong to no account yet; whoever wrote them down must know that they are of no use. */
  function leaveBackup(): boolean {
    // The account is being created: too late to say that it was not.
    if (busy || !backup) return false;
    discard(backup.creationId);
    setBackup(undefined);
    setBackupWords([]);
    setError(undefined);
    setNotice({ at: 'create', text: 'The account was not created. Do not use the words you just saw: a new account gets new words.' });
    return true;
  }

  useSystemBack(Boolean(backup), leaveBackup);

  async function run(at: Spot, action: () => Promise<Extract<AccountResponse, { ok: true }>>): Promise<Extract<AccountResponse, { ok: true }> | undefined> {
    setBusy(true);
    setError(undefined);
    setNotice(undefined);
    try {
      const response = await action();
      return response;
    } catch (caught) {
      setError({ at, text: caught instanceof Error ? caught.message : 'Request failed' });
      return undefined;
    } finally {
      setBusy(false);
    }
  }

  /** The wallet's own words for an empty field, under the same button as other errors. */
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
        {error?.at === at && <p className="form-error" role="alert">{at === 'watch' ? friendlyError(error.text).replace(' from the recipient', '') : friendlyError(error.text)}</p>}
        {notice?.at === at && <p className="form-info" role="status">{notice.text}</p>}
      </>
    );
  }

  async function create(event: FormEvent<HTMLFormElement>) {
    if (incomplete('create', event)) return;
    const response = await run('create', () => sendWalletRequest({ type: 'accounts.create', request: { name } }));
    if (response?.backup && !mounted.current) discard(response.backup.creationId);
    else if (response?.backup) {
      setBackup(response.backup);
      setBackupHidden(false);
      setBackupWords(response.backup.wordIndexes.map(() => ''));
    }
  }

  async function confirmBackup(event: FormEvent<HTMLFormElement>) {
    if (incomplete('backup', event) || !backup) return;
    const response = await run('backup', () => sendWalletRequest({ type: 'accounts.confirmBackup', request: { creationId: backup.creationId, words: backupWords } }));
    if (response) onAdded(response.state, 'Backup verified. Account created.');
  }

  async function importSeed(event: FormEvent<HTMLFormElement>) {
    if (incomplete('seed', event)) return;
    const response = await run('seed', () => sendWalletRequest({ type: 'accounts.importSeed', request: { name, mnemonic } }));
    if (response) onAdded(response.state, 'Seed phrase imported');
  }

  async function importKey(event: FormEvent<HTMLFormElement>) {
    if (incomplete('key', event)) return;
    const response = await run('key', () => sendWalletRequest({ type: 'accounts.importPrivateKey', request: { name, privateKey } }));
    if (response) onAdded(response.state, 'Private key imported');
  }

  async function addWatchOnly(event: FormEvent<HTMLFormElement>) {
    if (incomplete('watch', event)) return;
    const response = await run('watch', () => sendWalletRequest({ type: 'accounts.watchOnly', request: { name, address: watchAddress, network: WALLET_NETWORK } }));
    if (response) onAdded(response.state, 'Watch-only account added');
  }

  if (backup) return (
    <section className="add-account">
      <ViewHeader title="Back up the new account" onBack={leaveBackup} />
      <section className="backup-card" aria-label="Seed phrase backup">
        <p className="eyebrow">SAVE THIS SEED PHRASE OFFLINE</p>
        <h2>Confirm your backup.</h2>
        <p>Write these words down. The account will not be activated until you confirm three randomly selected words.</p>
        {!backupHidden && (
          <ol className="seed-grid seed-backup" aria-label="Seed phrase words">
            {backup.mnemonic.split(' ').map((word, index) => <li key={index}>{word}</li>)}
          </ol>
        )}
        {!backupHidden ? (
          <button className="primary-button" type="button" onClick={() => setBackupHidden(true)}>I wrote down the seed phrase</button>
        ) : (
          <>
          <button className="secondary-button show-words" type="button" onClick={() => setBackupHidden(false)}>← Show the words again</button>
          <form className="form-stack" onSubmit={confirmBackup} noValidate>
            {backup.wordIndexes.map((wordIndex, index) => (
              <label key={wordIndex}>Word #{wordIndex + 1}<input value={backupWords[index] || ''} onChange={(event) => {
                const words = [...backupWords];
                words[index] = event.target.value;
                setBackupWords(words);
              }} autoComplete="off" spellCheck={false} required /></label>
            ))}
            <button className="primary-button" type="submit" disabled={busy}>Verify backup and create account</button>
            {messages('backup')}
          </form>
          </>
        )}
      </section>
    </section>
  );

  return (
    <section className="add-account">
      <ViewHeader title="Add account" onBack={onBack} />
      <div className="account-tabs" role="tablist" aria-label="Account management" onKeyDown={(event) => {
        const currentIndex = ACCOUNT_TABS.findIndex((tab) => tab.id === activeTab);
        let nextIndex: number | undefined;
        if (event.key === 'ArrowRight') nextIndex = (currentIndex + 1) % ACCOUNT_TABS.length;
        if (event.key === 'ArrowLeft') nextIndex = (currentIndex - 1 + ACCOUNT_TABS.length) % ACCOUNT_TABS.length;
        if (event.key === 'Home') nextIndex = 0;
        if (event.key === 'End') nextIndex = ACCOUNT_TABS.length - 1;
        if (nextIndex === undefined) return;
        event.preventDefault();
        const nextTab = ACCOUNT_TABS[nextIndex]!;
        setActiveTab(nextTab.id);
        document.getElementById(`account-tab-${nextTab.id}`)?.focus();
      }}>
        {ACCOUNT_TABS.map((tab) => (
          <button
            key={tab.id}
            id={`account-tab-${tab.id}`}
            type="button"
            role="tab"
            aria-selected={activeTab === tab.id}
            aria-controls={`account-panel-${tab.id}`}
            tabIndex={activeTab === tab.id ? 0 : -1}
            onClick={() => setActiveTab(tab.id)}
          >
            {tab.label}
          </button>
        ))}
      </div>

      <section className="account-tab-panel" id={`account-panel-${activeTab}`} role="tabpanel" aria-labelledby={`account-tab-${activeTab}`}>
        {activeTab === 'new' && (
          <form className="form-stack" onSubmit={create} noValidate>
            <h2>Create account</h2>
            <p>Generate a new Sr25519 account and back up its seed phrase offline.</p>
            <label>Account name<input value={name} onChange={(event) => setName(event.target.value)} maxLength={32} required /></label>
            <button className="primary-button" type="submit" disabled={busy}>Create account</button>
            {messages('create')}
          </form>
        )}

        {activeTab === 'import' && (
          <div className="import-forms">
            <form className="form-stack" onSubmit={importSeed} noValidate>
              <h2>Import seed phrase</h2>
              <label>Account name<input value={name} onChange={(event) => setName(event.target.value)} maxLength={32} required /></label>
              <label>Seed phrase<textarea value={mnemonic} onChange={(event) => setMnemonic(event.target.value)} autoComplete="off" spellCheck={false} rows={3} required /></label>
              <button className="primary-button" type="submit" disabled={busy}>Import seed phrase</button>
              {messages('seed')}
            </form>
            <form className="form-stack" onSubmit={importKey} noValidate>
              <h2>Import private key</h2>
              <label>Account name<input value={name} onChange={(event) => setName(event.target.value)} maxLength={32} required /></label>
              <label>Private key<input type="password" value={privateKey} onChange={(event) => setPrivateKey(event.target.value)} autoComplete="off" placeholder="0x…" required /></label>
              <button className="secondary-button" type="submit" disabled={busy}>Import private key</button>
              {messages('key')}
            </form>
          </div>
        )}

        {activeTab === 'watchOnly' && (
          <form className="form-stack" onSubmit={addWatchOnly} noValidate>
            <h2>Add watch-only account</h2>
            <p>Track a public address. Watch-only accounts can never sign transactions.</p>
            <label>Account name<input value={name} onChange={(event) => setName(event.target.value)} maxLength={32} required /></label>
            <p>Network: <strong>{NETWORK_LABEL}</strong></p>
            <label>Public address<input value={watchAddress} onChange={(event) => setWatchAddress(event.target.value)} placeholder={`${ADDRESS_HRP}1…`} autoComplete="off" required /></label>
            <button className="primary-button" type="submit" disabled={busy}>Add watch-only</button>
            {messages('watch')}
          </form>
        )}
      </section>
    </section>
  );
}
