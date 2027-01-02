import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { build } from 'esbuild';

// The accounts and the vault of the wallet over the storage of the Android app (localStorage behind chrome-shim.ts).
const require = createRequire(import.meta.url);
const values = new Map();
globalThis.localStorage = {
  getItem: (key) => (values.has(key) ? values.get(key) : null),
  setItem: (key, value) => { values.set(key, String(value)); },
  removeItem: (key) => { values.delete(key); }
};
const outfile = join(process.env.MFC_TEST_BUILD, 'android-accounts.cjs');
await build({
  stdin: {
    resolveDir: resolve('.'), loader: 'ts',
    contents: `export { installWebChrome } from './src/web/chrome-shim';
      export { createVault, unlockVault } from './src/background/vault';
      export { getState, importPrivateKey, removeAccount } from './src/background/accounts';`
  },
  outfile, bundle: true, platform: 'node', format: 'cjs', target: ['node20'], logLevel: 'error'
});
const PASSWORD = 'correct horse battery';
const start = () => {
  delete require.cache[require.resolve(outfile)];
  const wallet = require(outfile);
  wallet.installWebChrome();
  return wallet;
};
const answered = (promise) => Promise.race([
  promise,
  new Promise((_, reject) => setTimeout(() => reject(new Error('no answer')), 5000))
]);

test('after the only account is removed the app opens and takes a new account', async () => {
  values.clear();
  let wallet = start();
  await wallet.createVault(PASSWORD);
  const { accounts } = await wallet.importPrivateKey('One', `0x${'1'.repeat(64)}`);
  assert.deepEqual((await answered(wallet.removeAccount(accounts[0].id, PASSWORD))).accounts, []);
  assert.ok(![...values.values()].includes('undefined'));
  wallet = start();
  assert.deepEqual((await answered(wallet.getState())).accounts, []);
  await wallet.unlockVault(PASSWORD);
  const added = await answered(wallet.importPrivateKey('Two', `0x${'2'.repeat(64)}`));
  assert.equal(added.accounts.find((account) => account.id === added.currentAccountId)?.name, 'Two');
});

test('a wallet that an older version left without a readable current account opens again', async () => {
  values.clear();
  let wallet = start();
  await wallet.createVault(PASSWORD);
  await wallet.importPrivateKey('One', `0x${'1'.repeat(64)}`);
  const current = [...values.keys()].find((key) => key.includes('currentAccount'));
  values.set(current, 'undefined');
  wallet = start();
  const state = await answered(wallet.getState());
  assert.equal(state.accounts.length, 1);
  assert.equal(state.currentAccountId, undefined);
});
