import { KeyboardEvent, useEffect, useRef, useState } from 'react';
import { toDataURL } from 'qrcode';
import { ConfirmSigning } from './ConfirmSigning';
import { sendMultichainRequest } from './api';
import { formatMfcShort } from './format';
import type { PublicAccount } from '../shared/accounts';
import type { ChainAddress, ExternalChain, MultichainSettings, NativeBalance } from '../shared/multichain';
import { CHAIN_INFO } from '../shared/multichain';
import { NETWORK_LABEL, WALLET_NETWORK } from '../shared/network';
import {
  balanceErrorText, CHAIN_GROUPS, CHAIN_META, formatAmount, formatUnits, GROUP_NOTE, isZero, LIST_FRESH_MS, matchesSearch,
  receiveAddress, shortChainAddress, shownBalance, type BalanceState, type NetworkView
} from './multichain-view';
import type { MultichainModel } from './useMultichain';

const IS_TEST = WALLET_NETWORK !== 'mainnet';
const MFC_TITLE = `MFCoin 2.0 ${IS_TEST ? NETWORK_LABEL.replace(/^Testnet/, 'Test Net') : 'Main Net'}`;
const MFC_LIST_NAME = `MFC ${IS_TEST ? 'Test Net' : 'Main Net'}`;
const MFC_SYMBOL = IS_TEST ? 'tMFC' : 'MFC';

function Chevron() {
  return <svg className="account-chevron" viewBox="0 0 20 20" width="20" height="20" aria-hidden="true"><path d="m5 7.5 5 5 5-5" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" /></svg>;
}

function SearchIcon() {
  return <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="6.5" fill="none" stroke="currentColor" strokeWidth="1.8" /><path d="m16 16 4.5 4.5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" /></svg>;
}

/** Neutral placeholder shapes with the ticker (not brand logos); MFC uses the project logo. */
export function NetworkIcon({ chain, size = 30 }: { chain: ExternalChain | 'mfc' | 'all'; size?: number }) {
  if (chain === 'all') {
    return <svg className="net-icon" width={size} height={size} viewBox="0 0 30 30" aria-hidden="true"><g fill="none" stroke="var(--accent)" strokeWidth="1.6"><rect x="5" y="5" width="8.5" height="8.5" rx="2" /><rect x="16.5" y="5" width="8.5" height="8.5" rx="2" /><rect x="5" y="16.5" width="8.5" height="8.5" rx="2" /><rect x="16.5" y="16.5" width="8.5" height="8.5" rx="2" /></g></svg>;
  }
  if (chain === 'mfc') {
    return (
      <svg className="net-icon mfc" width={size} height={size} viewBox="0 0 30 30" aria-hidden="true">
        <image href="images/mfcoin-original.svg" x={IS_TEST ? 3 : 0} y={IS_TEST ? 3 : 0} width={IS_TEST ? 24 : 30} height={IS_TEST ? 24 : 30} />
        {IS_TEST && <><circle cx="15" cy="15" r="14" fill="none" stroke="var(--test)" strokeWidth="1.6" strokeDasharray="3 2.2" /><circle cx="24.5" cy="24.5" r="5.5" fill="var(--test)" /><text x="24.5" y="27.2" textAnchor="middle" fontSize="7.5" fill="var(--bg)">T</text></>}
      </svg>
    );
  }
  const meta = CHAIN_META[chain];
  const fontSize = meta.mono.length >= 4 ? 7.2 : 8.8;
  const shape = {
    circle: <circle cx="15" cy="15" r="14" />,
    square: <rect x="1" y="1" width="28" height="28" rx="8" />,
    hex: <path d="M15 1 27.1 8v14L15 29 2.9 22V8z" />,
    diamond: <rect x="5.1" y="5.1" width="19.8" height="19.8" rx="4" transform="rotate(45 15 15)" />
  }[meta.shape];
  return (
    <svg className="net-icon" width={size} height={size} viewBox="0 0 30 30" aria-hidden="true">
      <g fill="var(--panel-soft)" stroke="var(--line)" strokeWidth="1.2">{shape}</g>
      <text x="15" y={15 + fontSize * 0.36} textAnchor="middle" fontSize={fontSize} fill="var(--text)">{meta.mono}</text>
    </svg>
  );
}

function listBalance(chain: ExternalChain, state: BalanceState | undefined): { text: string; zero: boolean } | undefined {
  if (state?.status === 'loading') return { text: '…', zero: true };
  if (state?.status === 'error') return { text: 'No answer', zero: true };
  const balance = shownBalance(state, Date.now(), LIST_FRESH_MS);
  if (!balance) return undefined;
  if (chain === 'hedera' && !balance.accountIds?.length) return { text: 'No account', zero: true };
  return { text: formatAmount(balance.amount, balance.decimals, balance.symbol, 6), zero: isZero(balance.amount) };
}

function mfcListBalance(value: string | null | undefined): string | undefined {
  if (value === undefined) return undefined;
  return value === null ? '—' : formatMfcShort(value, MFC_SYMBOL);
}

interface SwitcherProps {
  view: NetworkView;
  open: boolean;
  model: MultichainModel;
  /** The MFC number below comes from the node and is not the proven one. Other networks are never marked. */
  mfcUnproven: boolean;
  onOpenChange(open: boolean): void;
  onSelect(view: NetworkView): void;
}

/** The network bar under the brand row and its searchable pop-over (same style as the account picker). */
export function NetworkSwitcher({ view, open, model, mfcUnproven, onOpenChange, onSelect }: SwitcherProps) {
  const [query, setQuery] = useState('');
  const rootRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const { addresses, list, balances, mfcBalance } = model;
  const total = 1 + (list?.length ?? 18);

  useEffect(() => {
    if (!open) { setQuery(''); return; }
    const closeOnOutside = (event: MouseEvent) => { if (!rootRef.current?.contains(event.target as Node)) onOpenChange(false); };
    document.addEventListener('mousedown', closeOnOutside);
    return () => document.removeEventListener('mousedown', closeOnOutside);
  }, [open, onOpenChange]);

  function choose(next: NetworkView) {
    onOpenChange(false);
    onSelect(next);
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === 'Escape') { event.preventDefault(); onOpenChange(false); return; }
    if (event.key === '/' && document.activeElement !== searchRef.current) { event.preventDefault(); searchRef.current?.focus(); return; }
    const options = [...(listRef.current?.querySelectorAll<HTMLButtonElement>('[role="option"]') || [])];
    if (!options.length) return;
    const index = options.indexOf(document.activeElement as HTMLButtonElement);
    let next: number | undefined;
    if (event.key === 'ArrowDown') next = index < 0 ? 0 : Math.min(options.length - 1, index + 1);
    if (event.key === 'ArrowUp') next = index <= 0 ? 0 : index - 1;
    if (event.key === 'Home') next = 0;
    if (event.key === 'End') next = options.length - 1;
    if (next === undefined) return;
    event.preventDefault();
    options[next]!.focus();
  }

  const current = view === 'mfc' || view === 'all' ? undefined : view;
  const title = view === 'mfc' ? MFC_TITLE : view === 'all' ? 'All networks' : CHAIN_INFO[view].name;
  const subtitle = view === 'mfc' ? (IS_TEST ? 'Test coins · no value' : 'Send and receive') : view === 'all' ? `${total} networks · one seed phrase` : 'View only in this version';
  const withBalance = list?.filter((entry) => { const b = shownBalance(balances[entry.chain]); return b && !isZero(b.amount); }).length;

  return (
    <div className="wallet-header" ref={rootRef} onKeyDown={onKeyDown}>
      <button
        className={`network-bar${view === 'mfc' && IS_TEST ? ' is-test' : ''}`}
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={`Choose network. Current: ${title}`}
        onClick={() => onOpenChange(!open)}
      >
        <NetworkIcon chain={view} size={30} />
        <span className="network-bar-copy"><strong>{title}</strong><small>{subtitle}</small></span>
        {view === 'mfc' && IS_TEST && <span className="badge test">Test</span>}
        {current && <span className="badge">View only</span>}
        <Chevron />
      </button>
      {open && (
        <div className="network-menu" role="listbox" aria-label="Networks" ref={listRef}>
          <label className="search-field">
            <SearchIcon />
            <input ref={searchRef} value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search networks" aria-label="Search networks" autoComplete="off" spellCheck={false} />
            {!query && <kbd>/</kbd>}
          </label>
          <div className="network-menu-scroll">
            {!query && (
              <button className="network-option" type="button" role="option" aria-selected={view === 'all'} onClick={() => choose('all')}>
                <NetworkIcon chain="all" size={28} />
                <span className="network-option-copy"><strong>All networks</strong><small>Overview{withBalance ? ` · ${withBalance} with a balance` : ` · ${total} networks`}</small></span>
                <span className="account-selected" aria-hidden="true">{view === 'all' ? '✓' : ''}</span>
              </button>
            )}
            {matchesSearch('mfc', query) && (
              <>
                <div className="network-group">MFCOIN</div>
                <button className="network-option" type="button" role="option" aria-selected={view === 'mfc'} onClick={() => choose('mfc')}>
                  <NetworkIcon chain="mfc" size={28} />
                  <span className="network-option-copy"><strong>{MFC_LIST_NAME}{IS_TEST && <span className="badge test">Test</span>}</strong><small>{model.mfcAddress ? shortChainAddress(model.mfcAddress) : ''}</small></span>
                  {mfcListBalance(mfcBalance) && <span className={`network-option-balance${IS_TEST ? ' test' : ''}${mfcUnproven ? ' is-unproven' : ''}`}>{mfcListBalance(mfcBalance)}{mfcUnproven && <small className="unproven-mark">not proven</small>}</span>}
                  <span className="account-selected" aria-hidden="true">{view === 'mfc' ? '✓' : ''}</span>
                </button>
              </>
            )}
            {addresses.status === 'loading' && <p className="menu-footnote">Calculating addresses…</p>}
            {addresses.status === 'needsPassword' && (
              <div className="menu-unlock">
                <p>Addresses on {total - 1} other networks are calculated on this device from this account&apos;s seed phrase. Confirm once with your password; nothing is sent anywhere.</p>
                <ConfirmSigning busy={model.unlocking} label="Show addresses" busyLabel="Calculating…" passwordLabel="Wallet password" onConfirm={model.unlockAddresses} />
                {addresses.error && <p className="form-error" role="alert">{addresses.error}</p>}
              </div>
            )}
            {addresses.status === 'unsupported' && <p className="menu-footnote">Other networks are shown only for a plain 12- or 24-word seed phrase of this wallet. This account&apos;s phrase cannot be used for them.</p>}
            {addresses.status === 'error' && <p className="form-error menu-footnote" role="alert">{addresses.error}</p>}
            {list && CHAIN_GROUPS.map((group) => {
              const rows = list.filter((entry) => CHAIN_META[entry.chain].group === group && matchesSearch(entry.chain, query));
              if (!rows.length) return null;
              return (
                <div key={group}>
                  <div className="network-group">{group}<small>{GROUP_NOTE[group]}</small></div>
                  {rows.map((entry) => {
                    const shown = listBalance(entry.chain, balances[entry.chain]);
                    const evm = group === 'EVM';
                    return (
                      <button key={entry.chain} className="network-option" type="button" role="option" aria-selected={view === entry.chain} onClick={() => choose(entry.chain)}>
                        <NetworkIcon chain={entry.chain} size={28} />
                        <span className="network-option-copy"><strong>{CHAIN_INFO[entry.chain].name}</strong><small>{entry.chain === 'hedera' ? 'Account ID from a mirror node' : shortChainAddress(entry.address, evm ? 6 : 8, evm ? 4 : 6)}</small></span>
                        {shown && <span className={`network-option-balance${shown.zero ? ' zero' : ''}`}>{shown.text}</span>}
                        <span className="account-selected" aria-hidden="true">{view === entry.chain ? '✓' : ''}</span>
                      </button>
                    );
                  })}
                </div>
              );
            })}
            {list && query && !matchesSearch('mfc', query) && !list.some((entry) => matchesSearch(entry.chain, query)) && <p className="menu-footnote">No network matches “{query}”.</p>}
            <p className="menu-footnote">Addresses are calculated on this device from the account&apos;s seed phrase. Balances outside MFCoin are read from third-party public services, and only if you allow it.</p>
          </div>
        </div>
      )}
      {view === 'mfc' && IS_TEST && <div className="test-strip" role="note">● {NETWORK_LABEL}: test coins have no value</div>}
    </div>
  );
}

function useQr(value: string | undefined) {
  const [qr, setQr] = useState('');
  useEffect(() => {
    let active = true;
    setQr('');
    if (value) {
      toDataURL(value, { errorCorrectionLevel: 'M', margin: 2, width: 220, color: { dark: '#0b0d0a', light: '#d9ff63' } })
        .then((data) => { if (active) setQr(data); })
        .catch(() => undefined);
    }
    return () => { active = false; };
  }, [value]);
  return qr;
}

function useCopy() {
  const [copied, setCopied] = useState('');
  async function copy(value: string, key = value) {
    await navigator.clipboard.writeText(value);
    setCopied(key);
    setTimeout(() => setCopied((currentKey) => (currentKey === key ? '' : currentKey)), 1200);
  }
  return { copied, copy };
}

function timeOf(timestamp: number): string {
  const date = new Date(timestamp);
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

function hostOf(source: string): string {
  try { return new URL(source).host; } catch { return source; }
}

function BalanceBlock({ chain, state, settings, onRefresh, onAsk }: { chain: ExternalChain; state: BalanceState | undefined; settings?: MultichainSettings; onRefresh(): void; onAsk(): void }) {
  const info = CHAIN_INFO[chain];
  const balance = shownBalance(state);
  const optedIn = Boolean(settings?.balancesOptIn);
  const hedera = chain === 'hedera';
  let value: JSX.Element | string = '—';
  if (balance && !(hedera && !balance.accountIds?.length)) {
    const { whole, fraction } = formatUnits(balance.amount, balance.decimals);
    value = <>{whole}<small>{fraction ? `.${fraction}` : ''} {balance.symbol}</small></>;
  } else if (state?.status === 'loading') {
    value = 'Loading…';
  }
  const pending = balance?.pending && !isZero(balance.pending) ? balance.pending : undefined;
  return (
    <div className="balance-line" aria-live="polite">
      <div className="balance-topline">
        <span>Available</span>
        {!optedIn
          ? <button className="text-button" type="button" onClick={onAsk}>Show balance</button>
          : <button className="text-button" type="button" onClick={onRefresh} disabled={state?.status === 'loading'}>{hedera && balance && !balance.accountIds?.length ? 'Check again' : state?.status === 'error' ? 'Try again' : 'Refresh'}</button>}
      </div>
      <strong className="balance-value" title={balance ? formatAmount(balance.amount, balance.decimals, balance.symbol) : ''}>{value}</strong>
      {!optedIn && <span>Balance not loaded. It needs a request to a third-party {info.name} service.</span>}
      {optedIn && state?.status === 'loading' && <span>Asking a public {info.name} service…</span>}
      {optedIn && balance && <span>{hedera && !balance.accountIds?.length ? 'Checked' : 'Read'} on {hostOf(balance.source)} · {timeOf(balance.fetchedAt)}</span>}
      {optedIn && pending && <span>Unconfirmed: {pending.startsWith('-') ? '' : '+'}{formatAmount(pending, balance!.decimals, balance!.symbol)}</span>}
      {optedIn && state?.status === 'error' && <p className="form-error balance-error" role="alert">{balanceErrorText(chain, state.error)}</p>}
    </div>
  );
}

function ViewOnlyNotice({ chain }: { chain: ExternalChain }) {
  const info = CHAIN_INFO[chain];
  return <p className="update-notice"><strong>View only in this version</strong><span>You can receive {info.symbol} to this address. Sending from {info.name} will come in a later version.</span></p>;
}

function Advanced({ entry, balance }: { entry: ChainAddress; balance?: NativeBalance }) {
  const { copied, copy } = useCopy();
  const meta = CHAIN_META[entry.chain];
  const info = CHAIN_INFO[entry.chain];
  const rows: [string, JSX.Element | string][] = [];
  if (entry.curve === 'sr25519') {
    rows.push(['Key', <>Sr25519 from the phrase, no path <em>· {meta.compat}</em></>]);
    rows.push(['Note', 'Same public key as your MFC account, in another address format. Anyone can see that the two belong together.']);
  } else {
    rows.push(['Derivation path', <><code>{entry.path}</code> <em>· {meta.compat}</em></>]);
    rows.push(['Key', `${entry.curve === 'secp256k1' ? 'secp256k1' : 'Ed25519'}, from this account's seed phrase`]);
  }
  if (meta.group === 'EVM') rows.push(['Same address on', 'Ethereum, BNB Chain, Polygon, Arbitrum One, Base, Avalanche C-Chain']);
  if (entry.chain === 'ton') rows.push(['Wallet contract', <>v4R2 <em>· not Tonkeeper&apos;s own phrase format</em></>]);
  if (entry.chain === 'hedera') {
    rows.push(['Public key', <button className="text-button kv-copy" type="button" onClick={() => copy(entry.address, 'pk')}><code>{shortChainAddress(entry.address, 10, 8)}</code> {copied === 'pk' ? 'Copied' : 'Copy'}</button>]);
  }
  for (const [form, value] of Object.entries(entry.forms || {})) {
    if (entry.chain === 'hedera' && form !== 'alias') continue;
    rows.push([form === 'raw' ? 'Raw address' : form === 'bounceable' ? 'Bounceable form' : form === 'alias' ? 'DER alias' : form, <button className="text-button kv-copy" type="button" onClick={() => copy(value, form)}><code>{shortChainAddress(value, 10, 8)}</code> {copied === form ? 'Copied' : 'Copy'}</button>]);
  }
  for (const alternate of entry.alternates || []) {
    rows.push([`Also check · ${alternate.label}`, <><button className="text-button kv-copy" type="button" onClick={() => copy(alternate.address, alternate.path)}><code>{shortChainAddress(alternate.address, 10, 8)}</code> {copied === alternate.path ? 'Copied' : 'Copy'}</button> <em>· {alternate.path}</em></>]);
  }
  for (const [key, value] of Object.entries(balance?.details || {})) {
    if (isZero(value)) continue;
    rows.push([key[0]!.toUpperCase() + key.slice(1), formatAmount(value, balance!.decimals, balance!.symbol)]);
  }
  if (balance?.accountIds && balance.accountIds.length > 1) rows.push(['Other account IDs', balance.accountIds.slice(1).join(', ')]);
  rows.push(['Balance source', `Public ${info.name} service (third party), only when you allow it`]);
  return (
    <details>
      <summary>Advanced</summary>
      <dl className="kv">{rows.map(([key, value]) => <div key={key}><dt>{key}</dt><dd>{value}</dd></div>)}</dl>
    </details>
  );
}

interface ChainViewProps {
  account: PublicAccount;
  entry: ChainAddress;
  model: MultichainModel;
  onAskPrivacy(): void;
}

/** One other network: the same card / balance / Receive pattern as MFC, view only. */
export function ChainView({ account, entry, model, onAskPrivacy }: ChainViewProps) {
  const chain = entry.chain;
  const info = CHAIN_INFO[chain];
  const meta = CHAIN_META[chain];
  const state = model.balances[chain];
  const balance = shownBalance(state);
  const receive = receiveAddress(entry);
  const hederaId = chain === 'hedera' ? balance?.accountIds?.[0] : undefined;
  const qr = useQr(receive);
  const { copied, copy } = useCopy();
  const receiveLabel = meta.group === 'EVM' && chain !== 'ethereum' ? `Receive ${info.symbol} on ${info.name}` : `Receive ${info.symbol}`;

  return (
    <section className="dashboard chain-view">
      <article className="account-card">
        <div className="account-card-switch static">
          <span className="account-card-heading">
            <NetworkIcon chain={chain} size={42} />
            <span className="account-card-copy"><span className="account-card-title">{account.name}</span><span className="account-card-meta">{info.name} · View only</span></span>
          </span>
        </div>
        {chain === 'hedera' ? (
          hederaId
            ? <div className="id-missing"><span>Account ID · not verified</span><strong>{hederaId}</strong></div>
            : <div className="id-missing"><span>Account ID</span><strong>{balance ? 'No Hedera account for this key yet' : 'Appears after a check on a Hedera mirror node'}</strong></div>
        ) : (
          <button className="address-button" type="button" onClick={() => copy(entry.address, 'card')} title={entry.address} aria-label={`Copy ${info.name} address`}>
            {shortChainAddress(entry.address, 12, 8)} <span>{copied === 'card' ? 'Copied' : 'Copy'}</span>
          </button>
        )}
      </article>
      <section className="chain-panel">
        <BalanceBlock chain={chain} state={state} settings={model.settings} onRefresh={() => void model.fetchBalance(chain)} onAsk={onAskPrivacy} />
        {chain === 'ton' && <p className="update-notice note-test"><strong>Trust Wallet and Ledger format</strong><span>For the same seed phrase this TON address matches Trust Wallet and Ledger. Tonkeeper uses its own phrase format, so the same words can show a different address there.</span></p>}
        {chain === 'hedera' && !hederaId && <p className="update-notice"><strong>An account ID appears only if one exists</strong><span>Hedera addresses are account IDs like 0.0.1234567. When an account for this key exists, its ID appears here.</span></p>}
        {hederaId && <p className="update-notice"><strong>Do not receive HBAR on this ID yet</strong><span>The ID comes from a public Hedera service, and this wallet cannot check it. A wrong ID would send your HBAR to someone else.</span></p>}
        {chain === 'polkadot' && <p className="update-notice note-test"><strong>Same key as your MFC account</strong><span>Polkadot uses the Sr25519 key of this MFC account in another address format. Balances are read on Polkadot Asset Hub.</span></p>}
        {(meta.group === 'BITCOIN FAMILY') && <p className="update-notice"><strong>One address</strong><span>The balance is the balance of this one address. Wallets that use change addresses can hold more under other addresses of the same phrase.</span></p>}
        {receive && <ViewOnlyNotice chain={chain} />}
        {receive && (
          <details className="receive-panel">
            <summary>{receiveLabel}</summary>
            <div className="receive-content">
              {qr && <img className="receive-qr" src={qr} alt={`QR code for ${receive}`} />}
              <code className="full-address">{receive}</code>
              <div className="receive-actions">
                <button className="secondary-button" type="button" onClick={() => copy(receive, 'receive')}>{copied === 'receive' ? 'Copied' : 'Copy address'}</button>
                <a className="explorer-link" href={meta.explorerUrl(receive)} target="_blank" rel="noreferrer">Open in explorer ↗<small>{meta.explorerName}</small></a>
              </div>
            </div>
          </details>
        )}
        <Advanced entry={entry} balance={balance} />
      </section>
    </section>
  );
}

interface PortfolioProps {
  account: PublicAccount;
  model: MultichainModel;
  /** As in the network list. */
  mfcUnproven: boolean;
  onSelect(view: NetworkView): void;
  onAskPrivacy(): void;
  onLock(): void;
}

/** «All networks»: native balance per network, no fiat sum. */
export function PortfolioView({ account, model, mfcUnproven, onSelect, onAskPrivacy, onLock }: PortfolioProps) {
  const [tab, setTab] = useState<'balance' | 'all'>('balance');
  const { list, balances, settings, mfcBalance, addresses } = model;
  const total = 1 + (list?.length ?? 18);
  const loaded = list?.filter((entry) => shownBalance(balances[entry.chain])) || [];
  const nonZero = list?.filter((entry) => { const b = shownBalance(balances[entry.chain]); return b && !isZero(b.amount) && !(entry.chain === 'hedera' && !b.accountIds?.length); }) || [];
  const mfcHas = typeof mfcBalance === 'string' && !isZero(mfcBalance);
  const withBalanceCount = nonZero.length + (mfcHas ? 1 : 0);
  const anyLoaded = loaded.length > 0;
  const effectiveTab = anyLoaded ? tab : 'all';
  const latest = loaded.reduce((max, entry) => Math.max(max, shownBalance(balances[entry.chain])!.fetchedAt), 0);
  const loading = list?.some((entry) => balances[entry.chain]?.status === 'loading');
  const failed = list?.filter((entry) => balances[entry.chain]?.status === 'error') || [];
  const shown = (list || []).filter((entry) => effectiveTab === 'all' || nonZero.includes(entry));

  return (
    <section className="dashboard">
      <div className="section-heading">
        <div>
          <p className="eyebrow">OVERVIEW</p>
          <h1>All networks.</h1>
        </div>
        <button className="secondary-button" type="button" onClick={onLock}>Lock</button>
      </div>
      <div className="portfolio-summary">
        <div>
          <strong>{anyLoaded ? `${withBalanceCount} of ${total} networks` : `${total} networks`}</strong>
          {settings?.balancesOptIn
            ? list && <button className="text-button" type="button" onClick={model.checkAll} disabled={loading}>{anyLoaded ? 'Refresh all' : 'Check all'}</button>
            : <button className="text-button" type="button" onClick={onAskPrivacy}>Show balances</button>}
        </div>
        <span>
          {anyLoaded
            ? <>have a balance on account “{account.name}” · updated {timeOf(latest)}. Native coins only; tokens come later. No prices.</>
            : settings?.balancesOptIn && settings.oneAtATime
              ? <>Addresses of account “{account.name}”. One network at a time: a balance is asked when you open the network, or for all with Check all.</>
              : <>Addresses of account “{account.name}”, one seed phrase. Balances are not loaded.</>}
        </span>
        {failed.length > 0 && <span className="portfolio-failed" role="alert">No answer from {failed.map((entry) => CHAIN_INFO[entry.chain].name).join(', ')}. No balance is shown for {failed.length === 1 ? 'it' : 'them'}.</span>}
      </div>
      {anyLoaded && (
        <div className="account-tabs portfolio-tabs" role="tablist" aria-label="Networks shown">
          <button type="button" role="tab" aria-selected={effectiveTab === 'balance'} onClick={() => setTab('balance')}>With balance · {withBalanceCount}</button>
          <button type="button" role="tab" aria-selected={effectiveTab === 'all'} onClick={() => setTab('all')}>All · {total}</button>
        </div>
      )}
      <div className="portfolio-list">
        {(effectiveTab === 'all' || mfcHas) && (
          <>
            <div className="network-group">MFCOIN</div>
            <button className={`portfolio-row${IS_TEST ? ' test' : ''}`} type="button" onClick={() => onSelect('mfc')}>
              <NetworkIcon chain="mfc" size={30} />
              <span className="network-option-copy"><strong>{MFC_TITLE}</strong><small>{shortChainAddress(account.address)}</small></span>
              <span className="portfolio-amount"><b className={mfcUnproven ? 'is-unproven' : undefined}>{mfcListBalance(mfcBalance) ?? '…'}{mfcUnproven && <small className="unproven-mark">not proven</small>}</b><span className="badges">{IS_TEST ? <span className="badge test">Test · no value</span> : <span className="badge send">Send</span>}</span></span>
            </button>
          </>
        )}
        {addresses.status === 'needsPassword' && <p className="hidden-note">Open the network list above and confirm with your password to calculate the addresses on other networks.</p>}
        {CHAIN_GROUPS.map((group) => {
          const rows = shown.filter((entry) => CHAIN_META[entry.chain].group === group);
          if (!rows.length) return null;
          return (
            <div className="portfolio-group" key={group}>
              <div className="network-group">{group}</div>
              {rows.map((entry) => {
                const state = balances[entry.chain];
                const amount = listBalance(entry.chain, state);
                return (
                  <button className="portfolio-row" key={entry.chain} type="button" onClick={() => onSelect(entry.chain)}>
                    <NetworkIcon chain={entry.chain} size={30} />
                    <span className="network-option-copy"><strong>{CHAIN_INFO[entry.chain].name}</strong><small>{entry.chain === 'hedera' ? 'Account ID from a mirror node' : shortChainAddress(entry.address)}</small></span>
                    <span className="portfolio-amount"><b className={!amount || amount.zero ? 'zero' : ''}>{amount ? amount.text : '—'}</b><span className="badges"><span className="badge">View only</span></span></span>
                  </button>
                );
              })}
            </div>
          );
        })}
        <p className="hidden-note">
          {effectiveTab === 'balance' && list ? `${total - withBalanceCount} networks with no balance are hidden. ` : ''}
          MFCoin balances come from MFCoin nodes; all other balances come from third-party public services.
        </p>
      </div>
    </section>
  );
}

interface PrivacySheetProps {
  settings?: MultichainSettings;
  onAnswer(balancesOptIn: boolean, oneAtATime: boolean): Promise<void> | void;
  onClose(): void;
}

/** Asked once, before the first balance request on another network. Addresses are shown without it. */
export function PrivacySheet({ settings, onAnswer, onClose }: PrivacySheetProps) {
  const [oneAtATime, setOneAtATime] = useState(settings?.oneAtATime !== false);
  const [busy, setBusy] = useState(false);
  const primaryRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    primaryRef.current?.focus();
    const onKey = (event: globalThis.KeyboardEvent) => { if (event.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  async function answer(optIn: boolean) {
    setBusy(true);
    try { await onAnswer(optIn, oneAtATime); } finally { setBusy(false); }
  }

  return (
    <>
      <div className="sheet-backdrop" onClick={onClose} />
      <div className="sheet" role="dialog" aria-modal="true" aria-labelledby="privacy-sheet-title">
        <p className="eyebrow">PRIVACY · ONE-TIME CHOICE</p>
        <h2 id="privacy-sheet-title">Show balances on other networks?</h2>
        <p>Your addresses are calculated on this device. No request is needed for that.</p>
        <ul className="privacy-points">
          <li className="warn">To show balances, the wallet asks third-party public services (nodes and explorers of each network). They see your IP address and the addresses asked. One service (publicnode) answers for several networks, so it could link these addresses to each other and to you.</li>
          <li>MFCoin balances still come only from MFCoin nodes.</li>
          <li>You can change this later in Settings → Networks.</li>
        </ul>
        <button className="biometric-option" type="button" role="switch" aria-checked={oneAtATime} onClick={() => setOneAtATime(!oneAtATime)}>
          <span className="switch-track" aria-hidden="true"><span className="switch-thumb" /></span>
          Ask one network at a time, only when I open it
        </button>
        <div className="sheet-actions">
          <button className="secondary-button" type="button" disabled={busy} onClick={() => answer(false)}>Not now</button>
          <button className="primary-button" type="button" disabled={busy} ref={primaryRef} onClick={() => answer(true)}>Show balances</button>
        </div>
      </div>
    </>
  );
}

/** Settings → Networks: the same two choices as the privacy question. */
export function NetworksSettings() {
  const [settings, setSettings] = useState<MultichainSettings>();
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    sendMultichainRequest<MultichainSettings>({ type: 'multichain.settings' })
      .then((value) => { if (active) setSettings(value); })
      .catch(() => undefined);
    return () => { active = false; };
  }, []);

  async function save(balancesOptIn: boolean, oneAtATime: boolean) {
    setError('');
    try {
      setSettings(await sendMultichainRequest<MultichainSettings>({ type: 'multichain.setBalancesOptIn', request: { enabled: balancesOptIn, oneAtATime } }));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Unable to save');
    }
  }

  if (!settings) return null;
  return (
    <section className="networks-settings">
      <h3>Networks</h3>
      <p>Addresses on other networks come from this seed phrase and are calculated on this device. Balances there are read from third-party public services, which see your IP address and the addresses asked.</p>
      <button className="biometric-option" type="button" role="switch" aria-checked={settings.balancesOptIn} onClick={() => save(!settings.balancesOptIn, settings.oneAtATime)}>
        <span className="switch-track" aria-hidden="true"><span className="switch-thumb" /></span>
        Show balances on other networks
      </button>
      <button className="biometric-option" type="button" role="switch" aria-checked={settings.oneAtATime} disabled={!settings.balancesOptIn} onClick={() => save(settings.balancesOptIn, !settings.oneAtATime)}>
        <span className="switch-track" aria-hidden="true"><span className="switch-thumb" /></span>
        Ask one network at a time, only when I open it
      </button>
      {error && <p className="form-error" role="alert">{error}</p>}
    </section>
  );
}
