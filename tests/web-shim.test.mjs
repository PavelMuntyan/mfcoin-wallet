import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const values = new Map();
globalThis.localStorage = {
  getItem(key) { return values.has(key) ? values.get(key) : null; },
  setItem(key, value) { values.set(key, String(value)); },
  removeItem(key) { values.delete(key); }
};
const { installWebChrome } = require(`${process.env.MFC_TEST_BUILD}/chrome-shim.cjs`);
installWebChrome();

test('web storage preserves JSON values and removes keys', async () => {
  await new Promise((resolve) => chrome.storage.local.set({ account: { id: 7 }, enabled: true }, resolve));
  const stored = await new Promise((resolve) => chrome.storage.local.get('account', resolve));
  assert.deepEqual(stored.account, { id: 7 });
  await new Promise((resolve) => chrome.storage.local.remove('account', resolve));
  const removed = await new Promise((resolve) => chrome.storage.local.get('account', resolve));
  assert.equal(removed.account, undefined);
});

test('web runtime delivers a request through the background listener', async () => {
  const backgroundListener = (request, sender, sendResponse) => {
    assert.equal(sender.id, chrome.runtime.id);
    sendResponse({ ok: true, balance: request.amount * 2n });
    return false;
  };
  chrome.runtime.onMessage.addListener(backgroundListener);
  try {
    const response = await chrome.runtime.sendMessage({ amount: 21n });
    assert.deepEqual(response, { ok: true, balance: 42n });
    assert.equal(chrome.runtime.getManifest().version, '0.7.33.2');
  } finally {
    chrome.runtime.onMessage.removeListener(backgroundListener);
  }
});

test('web runtime keeps background and UI listeners independent', async () => {
  const backgroundListener = (request, sender, sendResponse) => {
    if (request.type !== 'wallet.getState') return false;
    setTimeout(() => sendResponse({ state: { initialized: false, unlocked: false } }), 0);
    return true;
  };
  const openDappListener = (request, sender, sendResponse) => {
    if (request.type !== 'wallet.openDapp') return false;
    sendResponse({ navigated: true });
    return true;
  };
  chrome.runtime.onMessage.addListener(backgroundListener);
  chrome.runtime.onMessage.addListener(openDappListener);
  try {
    const response = await chrome.runtime.sendMessage({ type: 'wallet.getState' });
    assert.deepEqual(response, { state: { initialized: false, unlocked: false } });
    chrome.runtime.onMessage.removeListener(openDappListener);
    const afterRemoval = await chrome.runtime.sendMessage({ type: 'wallet.getState' });
    assert.deepEqual(afterRemoval, response);
  } finally {
    chrome.runtime.onMessage.removeListener(backgroundListener);
    chrome.runtime.onMessage.removeListener(openDappListener);
  }
});

test('web session storage is independent from persistent storage', async () => {
  await new Promise(resolve => chrome.storage.session.set({ unlock: 'session-only' }, resolve));
  assert.equal(localStorage.getItem('unlock'), null);
  const stored = await new Promise(resolve => chrome.storage.session.get('unlock', resolve));
  assert.equal(stored.unlock, 'session-only');
  await new Promise(resolve => chrome.storage.session.remove('unlock', resolve));
  const removed = await new Promise(resolve => chrome.storage.session.get('unlock', resolve));
  assert.equal(removed.unlock, undefined);
});
