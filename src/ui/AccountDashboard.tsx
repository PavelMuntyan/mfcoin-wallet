import { FormEvent, useEffect, useRef, useState } from 'react';
import { sendChainRequest, sendWalletRequest } from './api';
import { formatMfcShort } from './format';
import { needsUnprovenMark, type AccountProof } from './balance-view';
import { formProblem, friendlyError } from './messages';
import ChainPanel from './ChainPanel';
import { ChainView, NetworkSwitcher, PortfolioView, PrivacySheet } from './Networks';
import { useMultichain } from './useMultichain';
import { effectiveView, needsPrivacyPrompt, showsNetworkSwitcher, type NetworkView } from './multichain-view';
import type { AccountResponse, BackupChallenge, PublicAccount, WalletState } from '../shared/accounts';
import { ADDRESS_HRP, NETWORK_LABEL, WALLET_NETWORK } from '../shared/network';

interface Props {
  state: WalletState;
  onChange: (state: WalletState) => void;
  onLock: () => void;
}

type AccountTab = 'new' | 'import' | 'watchOnly';
/** Which button a message belongs to; 'top' is under the heading. */
type Spot = 'top' | 'backup' | 'create' | 'seed' | 'key' | 'watch';

// Balances in the account list: tMFC on test networks, MFC on Main Net.
const BALANCE_SYMBOL = WALLET_NETWORK === 'mainnet' ? 'MFC' : 'tMFC';

const ACCOUNT_TABS: { id: AccountTab; label: string }[] = [
  { id: 'new', label: 'New' },
  { id: 'import', label: 'Import' },
  { id: 'watchOnly', label: 'Watch-only' }
];

function shortAddress(account?: PublicAccount): string {
  if (!account) return '';
  return `${account.address.slice(0, 12)}…${account.address.slice(-8)}`;
}

function accountType(account: PublicAccount): string {
  if (account.kind === 'watchOnly') return 'Watch-only';
  return account.kind === 'seed' ? 'Seed phrase' : 'Private key';
}

function Chevron() {
  return <svg className="account-chevron" viewBox="0 0 20 20" width="20" height="20" aria-hidden="true"><path d="m5 7.5 5 5 5-5" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" /></svg>;
}

export default function AccountDashboard({ state, onChange, onLock }: Props) {
  const [name, setName] = useState(`Account ${state.accounts.length + 1}`);
  const [mnemonic, setMnemonic] = useState('');
  const [privateKey, setPrivateKey] = useState('');
  const [watchAddress, setWatchAddress] = useState('');
  const [activeTab, setActiveTab] = useState<AccountTab>('new');
  const [accountMenuOpen, setAccountMenuOpen] = useState(false);
  // undefined = loading, null = failed; refreshed every time the list opens.
  const [menuBalances, setMenuBalances] = useState<Record<string, string> | null | undefined>(undefined);
  const [proof, setProof] = useState<AccountProof>();
  const [backup, setBackup] = useState<BackupChallenge>();
  const [backupWords, setBackupWords] = useState<string[]>([]);
  const [backupHidden, setBackupHidden] = useState(false);
  const [error, setError] = useState<{ at: Spot; text: string }>();
  const [notice, setNotice] = useState<{ at: Spot; text: string }>();
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [hexCopied, setHexCopied] = useState(false);
  const accountMenuRef = useRef<HTMLElement>(null);

  const current = state.accounts.find((account) => account.id === state.currentAccountId) || state.accounts[0];
  const [selectedView, setSelectedView] = useState<NetworkView>('mfc');
  const [networkMenuOpen, setNetworkMenuOpen] = useState(false);
  const [privacyOpen, setPrivacyOpen] = useState(false);
  // Owner rule: other networks only for an MFC seed account; any other account always shows MFC.
  const view = effectiveView(current, selectedView);
  const multichain = useMultichain(current, view, networkMenuOpen);
  const chainEntry = view !== 'mfc' && view !== 'all' ? multichain.list?.find((entry) => entry.chain === view) : undefined;

  useEffect(() => { setSelectedView('mfc'); setNetworkMenuOpen(false); setPrivacyOpen(false); }, [current?.id]);
  useEffect(() => {
    if (needsPrivacyPrompt(multichain.settings, view) && (view === 'all' || chainEntry)) setPrivacyOpen(true);
  }, [multichain.settings, view, chainEntry]);

  useEffect(() => {
    if (!accountMenuOpen) return;
    const closeOnOutsideClick = (event: MouseEvent) => {
      if (!accountMenuRef.current?.contains(event.target as Node)) setAccountMenuOpen(false);
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setAccountMenuOpen(false);
    };
    document.addEventListener('mousedown', closeOnOutsideClick);
    document.addEventListener('keydown', closeOnEscape);
    return () => {
      document.removeEventListener('mousedown', closeOnOutsideClick);
      document.removeEventListener('keydown', closeOnEscape);
    };
  }, [accountMenuOpen]);

  useEffect(() => {
    if (!accountMenuOpen) return;
    let stopped = false;
    setMenuBalances((previous) => previous || undefined);
    void sendChainRequest<Record<string, string>>({ type: 'chain.accountBalances', request: {} })
      .then((response) => { if (!stopped) setMenuBalances(response.data); })
      .catch(() => { if (!stopped) setMenuBalances(null); });
    return () => { stopped = true; };
  }, [accountMenuOpen]);

  function menuBalance(account: PublicAccount) {
    const value = menuBalances?.[account.accountId];
    if (value === undefined) return <span className="account-option-balance">{menuBalances === undefined ? '…' : '—'}</span>;
    const unproven = needsUnprovenMark(proof, account.accountId, value);
    return <span className={`account-option-balance${unproven ? ' is-unproven' : ''}`}>{formatMfcShort(value, BALANCE_SYMBOL)}{unproven && <small className="unproven-mark">not proven</small>}</span>;
  }

  async function run(at: Spot, action: () => Promise<Extract<AccountResponse, { ok: true }>>): Promise<Extract<AccountResponse, { ok: true }> | undefined> {
    setBusy(true);
    setError(undefined);
    setNotice(undefined);
    try {
      const response = await action();
      onChange(response.state);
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
        {notice?.at === at && <p className="form-notice" role="status">{notice.text}</p>}
      </>
    );
  }

  async function create(event: FormEvent<HTMLFormElement>) {
    if (incomplete('create', event)) return;
    const response = await run('create', () => sendWalletRequest({ type: 'accounts.create', request: { name } }));
    if (response?.backup) {
      setBackup(response.backup);
      setBackupHidden(false);
      setBackupWords(response.backup.wordIndexes.map(() => ''));
      setName(`Account ${response.state.accounts.length + 2}`);
    }
  }

  async function confirmBackup(event: FormEvent<HTMLFormElement>) {
    if (incomplete('backup', event) || !backup) return;
    const response = await run('backup', () => sendWalletRequest({ type: 'accounts.confirmBackup', request: { creationId: backup.creationId, words: backupWords } }));
    if (response) {
      setBackup(undefined);
      setBackupWords([]);
      setNotice({ at: 'top', text: 'Backup verified. Account created.' });
    }
  }

  async function importSeed(event: FormEvent<HTMLFormElement>) {
    if (incomplete('seed', event)) return;
    const response = await run('seed', () => sendWalletRequest({ type: 'accounts.importSeed', request: { name, mnemonic } }));
    if (response) {
      setMnemonic('');
      setNotice({ at: 'seed', text: 'Seed phrase imported' });
    }
  }

  async function importKey(event: FormEvent<HTMLFormElement>) {
    if (incomplete('key', event)) return;
    const response = await run('key', () => sendWalletRequest({ type: 'accounts.importPrivateKey', request: { name, privateKey } }));
    if (response) {
      setPrivateKey('');
      setNotice({ at: 'key', text: 'Private key imported' });
    }
  }

  async function addWatchOnly(event: FormEvent<HTMLFormElement>) {
    if (incomplete('watch', event)) return;
    const response = await run('watch', () => sendWalletRequest({ type: 'accounts.watchOnly', request: { name, address: watchAddress, network: WALLET_NETWORK } }));
    if (response) {
      setWatchAddress('');
      setNotice({ at: 'watch', text: 'Watch-only account added' });
    }
  }

  async function chooseAccount(id: string) {
    setAccountMenuOpen(false);
    await run('top', () => sendWalletRequest({ type: 'accounts.select', request: { id } }));
  }

  async function copyAddress() {
    if (!current) return;
    await navigator.clipboard.writeText(current.address);
    setCopied(true);
    setTimeout(() => setCopied(false), 1200);
  }

  async function copyAccountId() {
    if (!current) return;
    await navigator.clipboard.writeText(current.accountId);
    setHexCopied(true);
    setTimeout(() => setHexCopied(false), 1200);
  }

  const mfcUnproven = Boolean(current) && typeof multichain.mfcBalance === 'string' && needsUnprovenMark(proof, current!.accountId, multichain.mfcBalance);
  const networks = showsNetworkSwitcher(current) && current ? (
    <>
      <NetworkSwitcher view={view} open={networkMenuOpen} model={multichain} mfcUnproven={mfcUnproven} onOpenChange={setNetworkMenuOpen} onSelect={setSelectedView} />
      {privacyOpen && (
        <PrivacySheet
          settings={multichain.settings}
          onClose={() => setPrivacyOpen(false)}
          onAnswer={async (optIn, oneAtATime) => { await multichain.saveSettings(optIn, oneAtATime); setPrivacyOpen(false); }}
        />
      )}
    </>
  ) : null;

  if (current && view === 'all') {
    return <>{networks}<PortfolioView account={current} model={multichain} mfcUnproven={mfcUnproven} onSelect={setSelectedView} onAskPrivacy={() => setPrivacyOpen(true)} onLock={onLock} /></>;
  }
  if (current && view !== 'mfc') {
    return (
      <>
        {networks}
        {chainEntry
          ? <ChainView account={current} entry={chainEntry} model={multichain} onAskPrivacy={() => setPrivacyOpen(true)} />
          : <section className="dashboard"><p className="watch-note chain-view-wait">{multichain.addresses.status === 'needsPassword' ? 'Open the network list above and confirm with your password to calculate this address.' : 'Calculating the address…'}</p></section>}
      </>
    );
  }

  return (
    <>
    {networks}
    <section className="dashboard">
      <div className="section-heading">
        <div>
          <p className="eyebrow">ACCOUNTS</p>
          <h1>Your wallet.</h1>
        </div>
        <button className="secondary-button" type="button" onClick={onLock}>Lock</button>
      </div>

      {messages('top')}

      {backup && (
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
      )}

      {current ? (
        <article className="account-card" ref={accountMenuRef}>
          <button className="account-card-switch" type="button" aria-label={`Choose account. Current: ${current.name}`} aria-haspopup="listbox" aria-expanded={accountMenuOpen} onClick={() => setAccountMenuOpen((open) => !open)} disabled={busy}>
            <span className="account-card-heading">
              <img src="images/mfcoin-original.svg" alt="" width="42" height="42" />
              <span className="account-card-copy">
                <span className="account-card-title">{current.name}</span>
                <span className="account-card-meta">{accountType(current)} · {NETWORK_LABEL}</span>
              </span>
            </span>
            <Chevron />
          </button>
          <button className="address-button" type="button" onClick={copyAddress} title={current.address}>
            {shortAddress(current)} <span>{copied ? 'Copied' : 'Copy'}</span>
          </button>
          <button className="address-button" type="button" onClick={copyAccountId} title={current.accountId} aria-label="Copy AccountId (Hex) for mining">
            AccountId (Hex) for mining <span>{hexCopied ? 'Copied' : 'Copy'}</span>
          </button>
          {accountMenuOpen && (
            <div className="account-options" role="listbox" aria-label="Available accounts">
              {state.accounts.map((account) => (
                <button key={account.id} type="button" role="option" aria-selected={account.id === current.id} onClick={() => chooseAccount(account.id)}>
                  <span className="account-option-copy"><strong>{account.name}</strong><small>{accountType(account)} · {NETWORK_LABEL}</small></span>
                  {menuBalance(account)}
                  <span className="account-selected" aria-hidden="true">{account.id === current.id ? '✓' : ''}</span>
                </button>
              ))}
            </div>
          )}
        </article>
      ) : (
        <article className="account-card empty-account">
          <h2>No accounts yet</h2>
          <p>Create your first Sr25519 account or add a public watch-only address.</p>
        </article>
      )}

      {current && <ChainPanel account={current} onProof={(accountId, view) => setProof({ accountId, view })} onChange={onChange} onDeleted={(nextState) => { onChange(nextState); setNotice({ at: 'top', text: 'Account deleted from this device' }); }} />}

      <div className="account-actions">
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
      </div>
    </section>
    </>
  );
}
