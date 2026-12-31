import { useEffect, useRef, useState } from 'react';
import { sendChainRequest, sendWalletRequest } from './api';
import { formatMfcShort, shortAddress } from './format';
import { needsUnprovenMark, type AccountProof } from './balance-view';
import { friendlyError } from './messages';
import AddAccount from './AddAccount';
import ChainPanel, { type PanelView } from './ChainPanel';
import CopyButton from './CopyButton';
import { useSystemBack } from './useSystemBack';
import type { FirstStep } from './Onboarding';
import { ChainView, NetworkSwitcher, PortfolioView, PrivacySheet } from './Networks';
import { useMultichain } from './useMultichain';
import { effectiveView, needsPrivacyPrompt, showsNetworkSwitcher, type NetworkView } from './multichain-view';
import type { PublicAccount, WalletState } from '../shared/accounts';
import { NETWORK_LABEL, WALLET_NETWORK } from '../shared/network';

interface Props {
  state: WalletState;
  onChange: (state: WalletState) => void;
  /** What a new user chose before the password. */
  firstStep?: FirstStep;
}

// Balances in the account list: tMFC on test networks, MFC on Main Net.
const BALANCE_SYMBOL = WALLET_NETWORK === 'mainnet' ? 'MFC' : 'tMFC';

function accountType(account: PublicAccount): string {
  if (account.kind === 'watchOnly') return 'Watch-only';
  return account.kind === 'seed' ? 'Seed phrase' : 'Private key';
}

function Chevron() {
  return <svg className="account-chevron" viewBox="0 0 20 20" width="20" height="20" aria-hidden="true"><path d="m5 7.5 5 5 5-5" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" /></svg>;
}

export default function AccountDashboard({ state, onChange, firstStep = 'new' }: Props) {
  const [screen, setScreen] = useState<PanelView | 'add'>('main');
  const [accountMenuOpen, setAccountMenuOpen] = useState(false);
  // undefined = loading, null = failed; refreshed every time the list opens.
  const [menuBalances, setMenuBalances] = useState<Record<string, string> | null | undefined>(undefined);
  const [proof, setProof] = useState<AccountProof>();
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const accountMenuRef = useRef<HTMLElement>(null);
  const accountSwitchRef = useRef<HTMLButtonElement>(null);

  const current = state.accounts.find((account) => account.id === state.currentAccountId) || state.accounts[0];
  const [selectedView, setSelectedView] = useState<NetworkView>('mfc');
  const [networkMenuOpen, setNetworkMenuOpen] = useState(false);
  const [privacyOpen, setPrivacyOpen] = useState(false);
  // Owner rule: other networks only for an MFC seed account; any other account always shows MFC.
  const view = effectiveView(current, selectedView);
  const multichain = useMultichain(current, view, networkMenuOpen);
  const chainEntry = view !== 'mfc' && view !== 'all' ? multichain.list?.find((entry) => entry.chain === view) : undefined;

  useEffect(() => { setSelectedView('mfc'); setNetworkMenuOpen(false); setPrivacyOpen(false); setScreen('main'); }, [current?.id]);

  function openScreen(next: PanelView | 'add') {
    setAccountMenuOpen(false);
    setError('');
    setNotice('');
    setScreen(next);
  }

  const lastScreen = useRef(screen);
  useEffect(() => {
    if (screen === 'main' && lastScreen.current === 'add') accountSwitchRef.current?.focus();
    lastScreen.current = screen;
  }, [screen]);
  useSystemBack(screen !== 'main' && Boolean(current), () => setScreen('main'));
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

  async function chooseAccount(id: string) {
    setAccountMenuOpen(false);
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const response = await sendWalletRequest({ type: 'accounts.select', request: { id } });
      onChange(response.state);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Request failed');
    } finally {
      setBusy(false);
    }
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
    return <>{networks}<PortfolioView account={current} model={multichain} mfcUnproven={mfcUnproven} onSelect={setSelectedView} onAskPrivacy={() => setPrivacyOpen(true)} /></>;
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

  const messages = <>{error && <p className="form-error" role="alert">{friendlyError(error)}</p>}{notice && <p className="form-notice" role="status">{notice}</p>}</>;

  if (!current || screen === 'add') {
    return (
      <>
        {messages}
        <AddAccount
          accounts={state.accounts.length}
          firstTab={current ? 'new' : firstStep}
          onBack={current && (() => setScreen('main'))}
          onAdded={(nextState, text) => { onChange(nextState); setScreen('main'); setNotice(text); }}
        />
      </>
    );
  }

  return (
    <>
    {screen === 'main' && networks}
    <section className="dashboard">
      {messages}
      {screen === 'main' && (
        <article className="account-row" ref={accountMenuRef}>
          <button className="account-card-switch" type="button" ref={accountSwitchRef} aria-label={`Choose account. Current: ${current.name}`} aria-haspopup="true" aria-expanded={accountMenuOpen} onClick={() => setAccountMenuOpen((open) => !open)} disabled={busy}>
            <span className="account-card-copy">
              <span className="account-card-title">{current.name}</span>
              <span className="account-short" title={current.address}>{shortAddress(current.address)}</span>
              {!showsNetworkSwitcher(current) && <span className="account-card-meta">{accountType(current)} · {NETWORK_LABEL}</span>}
            </span>
            <Chevron />
          </button>
          <CopyButton className="secondary-button" value={current.address} label="Copy address" />
          {accountMenuOpen && (
            <div className="account-options">
              <div role="listbox" aria-label="Available accounts">
                {state.accounts.map((account) => (
                  <button key={account.id} type="button" role="option" aria-selected={account.id === current.id} onClick={() => chooseAccount(account.id)}>
                    <span className="account-option-copy"><strong>{account.name}</strong><small>{accountType(account)} · {NETWORK_LABEL}</small></span>
                    {menuBalance(account)}
                    <span className="account-selected" aria-hidden="true">{account.id === current.id ? '✓' : ''}</span>
                  </button>
                ))}
              </div>
              <button className="add-account-option" type="button" onClick={() => openScreen('add')}>
                <span className="account-option-copy"><strong>+ Add account</strong><small>New, import or watch-only</small></span>
              </button>
            </div>
          )}
        </article>
      )}
      <ChainPanel account={current} view={screen} onView={openScreen} onProof={(accountId, view) => setProof({ accountId, view })} onChange={onChange} onDeleted={(nextState) => { onChange(nextState); setNotice('Account deleted from this device'); }} />
    </section>
    </>
  );
}
