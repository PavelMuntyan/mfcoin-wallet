import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { signatureVerify } from '@polkadot/util-crypto';

// A new copy of the background, as after a restart: unlocked on the page of the request, nothing else was asked before.
const require = createRequire(import.meta.url);
const values = new Map();
globalThis.localStorage = {
  getItem: (key) => values.get(key) ?? null,
  setItem: (key, value) => { values.set(key, String(value)); },
  removeItem: (key) => { values.delete(key); }
};
require(`${process.env.MFC_TEST_BUILD}/chrome-shim.cjs`).installWebChrome();
const opened = [];
globalThis.chrome.windows = { getCurrent: async () => ({ id: 1 }), onRemoved: { addListener() {} } };
globalThis.chrome.sidePanel = { open: async ({ path }) => { opened.push(path.split('/').at(-1)); } };
const file = require.resolve(`${process.env.MFC_TEST_BUILD}/dapp-test-api.cjs`);
function background() {
  delete require.cache[file];
  return require(file);
}

test('account proof right after a restart of the background', async () => {
  const PASSWORD = 'correct horse battery staple';
  const first = background();
  await first.createVault(PASSWORD);
  const { address, accountId } = (await first.importPrivateKey('Main', `0x${'11'.repeat(32)}`)).accounts[0];
  first.lockVault();

  const wallet = background();
  const challenge = 'ab'.repeat(32);
  const answer = wallet.handleDappRequest({ origin: 'https://mf.life', method: 'mfc_proveAccounts', params: { profile: 'MF-1', challenge } }, 'https://mf.life/account/');
  answer.catch(() => {});
  while (!opened.length) await new Promise((next) => setImmediate(next));
  await wallet.unlockVault(PASSWORD);
  await wallet.resolveDappRequest(opened[0], true);
  const [proof] = await answer;
  wallet.lockVault();
  const message = `<Bytes>${wallet.accountProofMessage('https://mf.life', 'testnet', { profile: 'MF-1', challenge }, address)}</Bytes>`;
  assert.ok(signatureVerify(message, proof.signature, accountId).isValid);
});
