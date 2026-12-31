import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const manifest = JSON.parse(readFileSync('public/manifest.json', 'utf8'));
const app = readFileSync('src/App.tsx', 'utf8');
const styles = readFileSync('public/styles.css', 'utf8');
const sidePanel = readFileSync('public/sidepanel.html', 'utf8');
const entry = readFileSync('src/index.tsx', 'utf8');

test('extension supports a right browser side panel and preserves the popup', () => {
  assert.equal(manifest.version, '0.7.33.2');
  assert.equal(manifest.minimum_chrome_version, '116');
  assert.ok(manifest.permissions.includes('sidePanel'));
  assert.equal(manifest.side_panel.default_path, 'sidepanel.html');
  assert.equal(manifest.action.default_popup, 'index.html');
  assert.equal(manifest.action.openPanelOnActionClick, true);
  assert.ok(sidePanel.includes('<html lang="en" class="side-panel"'));
});

test('wallet UI opens the current window in the browser side panel', () => {
  assert.ok(app.includes('chrome.sidePanel.open({ windowId: currentWindow.id })'));
  assert.ok(app.includes('chrome.windows.getCurrent()'));
  assert.ok(app.includes('className="side-panel-button"'));
  assert.ok(styles.includes('.topbar-actions'));
});

test('side panel normalizes narrow viewports caused by browser zoom', () => {
  assert.ok(entry.includes('Math.min(1, window.innerWidth / 320)'));
  assert.ok(entry.includes("window.addEventListener('resize', fitSidePanel)"));
  assert.ok(styles.includes('@media (max-width: 319px)'));
  assert.ok(styles.includes('zoom: var(--side-panel-scale)'));
});

test('dApp confirmation reuses an open panel and never falls back to a browser tab', () => {
  const dapp = readFileSync('src/background/dapp.ts', 'utf8');
  assert.ok(dapp.includes("type: 'wallet.openDapp', path"));
  assert.ok(dapp.includes('response?.navigated === true'));
  assert.ok(!dapp.includes('chrome.tabs.create'));
  assert.ok(!dapp.includes('fallbackToTab'));
  assert.ok(app.includes("message.type !== 'wallet.openDapp'"));
  assert.ok(app.includes('sendResponse({ navigated: true })'));
});

test('dApp signing shows finalization progress and keeps the wallet panel open', () => {
  const panel = readFileSync('src/ui/DappRequestPanel.tsx', 'utf8');
  assert.ok(panel.includes("setPhase('signing')"));
  assert.ok(panel.includes('Signing and sending.'));
  assert.ok(panel.includes('Transaction finalized.'));
  assert.ok(panel.includes('Back to wallet'));
  assert.ok(!panel.includes('window.close'));
  assert.ok(styles.includes('.transaction-spinner'));
  assert.ok(styles.includes('.dapp-confirmation .preview-card p { display: grid; grid-template-columns: 1fr;'));
});

test('account proof list uses wallet-styled rows, not native checkboxes or bullets', () => {
  const panel = readFileSync('src/ui/DappRequestPanel.tsx', 'utf8');
  assert.ok(!panel.includes('type="checkbox"'));
  assert.ok(panel.includes('className="proof-account" type="button" role="checkbox" aria-checked='));
  assert.ok(styles.includes('.proof-accounts { display: grid; gap: 8px; margin: 14px 0 18px; padding: 0; list-style: none; }'));
  assert.ok(styles.includes('.proof-account-text { display: grid; gap: 4px; min-width: 0; }'));
  assert.match(styles, /\.proof-account-text code \{[^}]*word-break: break-all;/);
  assert.ok(styles.includes('.proof-account[aria-checked="true"] .proof-check::after'));
});

test('dApp connect request picks the account with a wallet-styled listbox, not a native select', () => {
  const panel = readFileSync('src/ui/DappRequestPanel.tsx', 'utf8');
  assert.ok(!/<select|<option/.test(panel));
  assert.ok(panel.includes('<DappAccountPicker accounts={state.accounts.filter(account => account.kind !== \'watchOnly\')} value={accountId} onChange={setAccountId} />'));
  assert.ok(panel.includes('className="dapp-account-switch" type="button" aria-haspopup="listbox" aria-expanded={open}'));
  assert.ok(panel.includes('className="account-options dapp-account-options" role="listbox"'));
  assert.ok(panel.includes('role="option" aria-selected={account.id === selected.id}'));
  for (const key of ['ArrowDown', 'ArrowUp', 'Home', 'End', 'Escape']) assert.ok(panel.includes(`event.key === '${key}'`), key);
  assert.ok(styles.includes('.dapp-account-picker { position: relative;'));
  assert.ok(styles.includes('.dapp-account-switch:focus-visible { outline: 2px solid var(--accent);'));
});

test('an open side panel navigates to every kind of dApp confirmation', () => {
  const kinds = readFileSync('src/shared/dapp.ts', 'utf8').match(/kind: ((?:'[a-z]+'(?: \| )?)+);/)[1].match(/[a-z]+/g);
  assert.deepEqual(kinds, ['connect', 'sign', 'prove', 'signature', 'digital']);
  const alternatives = kinds.join('|');
  // The hash route that renders the confirmation and the message that moves an open panel to it.
  assert.ok(app.includes(`window.location.hash.match(/^#\\/dapp\\/(?:${alternatives})\\/`), 'panel route');
  assert.ok(app.includes(`!/^sidepanel\\.html#\\/dapp\\/(${alternatives})\\/[a-z0-9-]+$/.test(message.path`), 'panel navigation');
});

test('every kind of dApp request has its own path through the wallet', () => {
  const kinds = readFileSync('src/shared/dapp.ts', 'utf8').match(/kind: ((?:'[a-z]+'(?: \| )?)+);/)[1].match(/[a-z]+/g);
  const background = readFileSync('src/background/dapp.ts', 'utf8');
  const panel = readFileSync('src/ui/DappRequestPanel.tsx', 'utf8');
  // The two expressions as the browser runs them, not only their text.
  const route = new RegExp(app.match(/location\.hash\.match\(\/(.+?)\/\)\?/)[1]);
  const navigation = new RegExp(app.match(/!\/(\^sidepanel.+?)\/\.test/)[1]);
  const id = '3f2b8c1e-9a4d-4e6f-8b2a-1c3d5e7f9a0b';
  for (const kind of kinds) {
    assert.equal(`#/dapp/${kind}/${id}`.match(route)?.[1], id, `${kind}: panel route`);
    assert.ok(navigation.test(`sidepanel.html#/dapp/${kind}/${id}`), `${kind}: panel navigation`);
    assert.ok(background.includes(`kind: '${kind}', origin: request.origin`), `${kind}: opened by a method`);
    // «sign» (token operation) is what remains after the other kinds, in the background and in the panel.
    if (kind === 'sign') continue;
    assert.ok(background.includes(`if (request.kind === '${kind}')`), `${kind}: resolved in the background`);
    assert.ok(panel.includes(`pending?.kind === '${kind}'`) || panel.includes(`pending.kind === '${kind}'`), `${kind}: has its own screen`);
  }
  assert.ok(!navigation.test(`sidepanel.html#/dapp/other/${id}`));
});

test('the page bridge and the background accept the same provider methods', () => {
  const list = (file) => readFileSync(file, 'utf8').match(/METHODS = new Set(?:<DappMethod>)?\(\[([^\]]+)\]\)/)[1].match(/mfc_\w+/g).sort();
  const declared = readFileSync('src/shared/dapp.ts', 'utf8').match(/type DappMethod = ([^;]+);/)[1].match(/mfc_\w+/g).sort();
  assert.deepEqual(list('src/background/dapp.ts'), declared);
  assert.deepEqual(list('src/content/bridge.ts'), declared);
});
