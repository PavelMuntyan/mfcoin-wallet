import { useEffect, useState } from 'react';
import { sendWalletRequest } from './ui/api';
import Onboarding, { type FirstStep } from './ui/Onboarding';
import AccountDashboard from './ui/AccountDashboard';
import DappRequestPanel from './ui/DappRequestPanel';
import type { WalletState } from './shared/accounts';
import { friendlyError } from './ui/messages';
import { startSystemBack } from './ui/useSystemBack';
import { syncSystemBars } from './web/android-shell';

export default function App() {
  const [theme, setTheme] = useState<'dark' | 'light'>(() => localStorage.getItem('mfcoin.theme') === 'light' ? 'light' : 'dark');
  const [state, setState] = useState<WalletState>();
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [firstStep, setFirstStep] = useState<FirstStep>();
  const dappId = window.location.hash.match(/^#\/dapp\/(?:connect|sign|prove|signature|digital)\/([a-z0-9-]+)$/)?.[1];

  useEffect(() => {
    const openDapp = (message: { type?: string; path?: string }, _sender: chrome.runtime.MessageSender, sendResponse: (response: { navigated: boolean }) => void) => {
      if (message.type !== 'wallet.openDapp' || !/^sidepanel\.html#\/dapp\/(connect|sign|prove|signature|digital)\/[a-z0-9-]+$/.test(message.path || '')) return false;
      const hash = message.path!.slice('sidepanel.html'.length);
      if (window.location.hash !== hash) {
        window.location.hash = hash;
        setTimeout(() => window.location.reload(), 0);
      }
      sendResponse({ navigated: true });
      return true;
    };
    chrome.runtime.onMessage.addListener(openDapp);
    return () => chrome.runtime.onMessage.removeListener(openDapp);
  }, []);

  useEffect(() => { syncSystemBars(theme); }, [theme]);
  useEffect(() => { startSystemBack(); }, []);

  useEffect(() => {
    sendWalletRequest({ type: 'wallet.getState' })
      .then((response) => setState(response.state))
      .catch((caught) => setError(caught instanceof Error ? caught.message : 'Unable to initialize wallet'));
  }, []);

  const supportsSidePanel = typeof chrome.sidePanel?.open === 'function';

  async function openSidePanel() {
    const currentWindow = await chrome.windows.getCurrent();
    if (currentWindow.id === undefined) throw new Error('Current browser window is unavailable');
    await chrome.sidePanel.open({ windowId: currentWindow.id });
    window.close();
  }

  function changeTheme() {
    const next = theme === 'dark' ? 'light' : 'dark';
    localStorage.setItem('mfcoin.theme', next);
    setTheme(next);
  }

  function complete(nextState: WalletState, nextNotice = '', nextStep?: FirstStep) {
    setNotice(nextNotice);
    setFirstStep(nextStep);
    setState(nextState);
  }

  async function lock() {
    const response = await sendWalletRequest({ type: 'wallet.lock' });
    setNotice('');
    setState(response.state);
  }

  return (
    <main className="wallet-shell" data-theme={theme}>
      <header className="topbar">
        <a className="brand" href="https://mf.life" target="_blank" rel="noreferrer" aria-label="MFCoin 2.0 home">
          <img src="images/mfcoin-original.svg" alt="" width="44" height="44" />
          <span className="brand-name">MFCOIN</span>
          <strong className="brand-version">2.0</strong>
        </a>
        <div className="topbar-actions">
          {supportsSidePanel && !dappId && (
            <button className="side-panel-button" type="button" onClick={openSidePanel} title="Open in browser side panel" aria-label="Open wallet in browser side panel">
              <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M3 4h18v16H3zM15 4v16M15 8h6M15 12h6M15 16h6" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" /></svg>
            </button>
          )}
          {state?.unlocked && !dappId && <button className="secondary-button lock-button" type="button" onClick={lock}>Lock</button>}
          <button className="theme-button" type="button" onClick={changeTheme} aria-label={`Switch to ${theme === 'dark' ? 'light' : 'dark'} theme`} aria-pressed={theme === 'dark'}>
            <span className="theme-icon" aria-hidden="true">{theme === 'dark' ? '☀' : '☾'}</span>
            <span className="theme-label">{theme === 'dark' ? 'Light' : 'Dark'} theme</span>
          </button>
        </div>
      </header>

      {error && <p className="form-error" role="alert">{friendlyError(error)}</p>}
      {notice.startsWith('Biometric unlock was not enabled')
        ? <p className="form-error" role="alert">{notice}</p>
        : <>{notice && <p className="form-notice" role="status">{notice}</p>}</>}
      {!state ? (
        <p className="intro">Initializing wallet…</p>
      ) : !state.unlocked ? (
        <Onboarding initialized={state.initialized} onComplete={complete} />
      ) : dappId ? (
        <DappRequestPanel id={dappId} state={state} />
      ) : (
        <AccountDashboard state={state} onChange={setState} firstStep={firstStep} />
      )}
      <footer className="wallet-version">MFCOIN WALLET · V{chrome.runtime.getManifest().version} · <a href="https://mf.life/wallet/privacy.html" target="_blank" rel="noreferrer">PRIVACY</a></footer>
    </main>
  );
}
