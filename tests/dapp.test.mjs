import test, { after } from 'node:test';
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
const popups = [];
globalThis.chrome.runtime.getURL = path => `chrome-extension://mfc-test/${path}`;
globalThis.chrome.windows = {
  getCurrent: async () => ({ id: 42 }),
  onRemoved: { addListener() {} }
};
globalThis.chrome.sidePanel = {
  async open(options) {
    popups.push(options);
  }
};
globalThis.chrome.tabs = {
  create: async options => {
    popups.push(options);
    return { windowId: 42 };
  },
  onRemoved: { addListener() {} }
};
const api = require(`${process.env.MFC_TEST_BUILD}/dapp-test-api.cjs`);
const origin = 'https://mf.life';
const senderUrl = 'https://mf.life/tokens/';
after(() => api.lockVault());

test('dApp exposes only the network before account approval', async () => {
  const network = await api.handleDappRequest({ origin, method: 'mfc_getNetwork' }, senderUrl);
  assert.equal(network.network, 'testnet');
  assert.ok(network.methods.includes('mfc_submitTokenMetadata'));
  await api.createVault('correct horse battery staple');
  await api.importPrivateKey('Main account', `0x${'11'.repeat(32)}`);
  assert.deepEqual(await api.handleDappRequest({ origin, method: 'mfc_getAccounts' }, senderUrl), []);
});

test('account sharing requires explicit approval and can be revoked', async () => {
  const pending = api.handleDappRequest({ origin, method: 'mfc_requestAccounts' }, senderUrl);
  while (popups.length === 0) await new Promise(resolve => setImmediate(resolve));
  assert.equal(popups.length, 1);
  const id = popups[0].path.split('/').pop();
  assert.ok(popups[0].path.startsWith('sidepanel.html#/dapp/'));
  const confirmation = await api.getPendingDappRequest(id);
  assert.equal(confirmation.kind, 'connect');
  assert.equal(confirmation.origin, origin);
  const accounts = await api.resolveDappRequest(id, true, confirmation.account.id);
  assert.equal(accounts.length, 1);
  assert.equal(accounts[0].address.startsWith('tmfcx1'), true);
  assert.equal(accounts[0].secretPhrase, undefined);
  assert.equal(accounts[0].privateKey, undefined);
  assert.equal((await api.handleDappRequest({ origin, method: 'mfc_getAccounts' }, senderUrl)).length, 1);
  assert.equal(await pending, accounts);
  assert.equal(await api.handleDappRequest({ origin, method: 'mfc_disconnect' }, senderUrl), true);
  assert.deepEqual(await api.handleDappRequest({ origin, method: 'mfc_getAccounts' }, senderUrl), []);
  api.lockVault();
});

test('provider rejects origin spoofing and unapproved sites', async () => {
  await assert.rejects(api.handleDappRequest({ origin, method: 'mfc_getNetwork' }, 'https://example.com'), /origin mismatch/);
  await assert.rejects(api.handleDappRequest({ origin: 'https://example.com', method: 'mfc_getNetwork' }, 'https://example.com'), /not allowed/);
});


test('a second confirmation cannot replace the active request', async () => {
  const before = popups.length;
  const first = api.handleDappRequest({ origin, method: 'mfc_requestAccounts' }, senderUrl);
  while (popups.length === before) await new Promise(resolve => setImmediate(resolve));
  const id = popups.at(-1).path.split('/').pop();
  await assert.rejects(
    api.handleDappRequest({ origin, method: 'mfc_requestAccounts' }, senderUrl),
    /Another wallet confirmation is already pending/
  );
  await assert.rejects(api.resolveDappRequest(id, false), /User rejected/);
  await assert.rejects(first, /User rejected/);
});
