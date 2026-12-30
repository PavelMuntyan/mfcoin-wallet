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
const api = require(`${process.env.MFC_TEST_BUILD}/multichain-test-api.cjs`);
const view = require(`${process.env.MFC_TEST_BUILD}/multichain-view.cjs`);
after(() => api.lockVault());

const PHRASE = 'shoot island position soft burden budget tooth cruel issue economy destroy above';
const realFetch = globalThis.fetch;
const fetched = [];
globalThis.fetch = async (url) => {
  fetched.push(String(url));
  return { ok: true, status: 200, text: async () => '{"ok":true,"result":"123456789"}' };
};
after(() => { globalThis.fetch = realFetch; });

let seedId;
let keyId;
let watchId;

test('setup: one seed, one private-key and one watch-only account', async () => {
  await api.createVault('correct horse battery staple');
  let state = await api.importSeed('Seed', PHRASE);
  seedId = state.currentAccountId;
  state = await api.importPrivateKey('Key', `0x${'22'.repeat(32)}`);
  keyId = state.currentAccountId;
  state = await api.addWatchOnly('Watch', api.encodeAddress('tmfcx', `0x${'33'.repeat(32)}`), 'testnet');
  watchId = state.currentAccountId;
  assert.ok(seedId && keyId && watchId);
});

test('only seed accounts get addresses; they match the vectors and are cached as public data only', async () => {
  assert.deepEqual((await api.getMultichainAddresses(keyId)).supported, false);
  assert.equal((await api.getMultichainAddresses(keyId)).reason, 'notSeedAccount');
  assert.equal((await api.getMultichainAddresses(watchId)).reason, 'notSeedAccount');
  const result = await api.getMultichainAddresses(seedId, 'correct horse battery staple');
  assert.equal(result.supported, true);
  const ton = result.addresses.find((entry) => entry.chain === 'ton');
  assert.equal(ton.address, 'UQDgEMqToTacHic7SnvnPFmvceG5auFkCcAw0mSCvzvKUaT4');
  const stored = [...values.entries()].filter(([key]) => key.includes('multichain'));
  assert.ok(stored.length >= 1);
  for (const [, value] of stored) {
    assert.ok(!value.includes('shoot'), 'phrase never stored by the engine');
    assert.ok(!/priv|seed|mnemonic/i.test(value.replace(/"kind":"seed"/g, '')));
  }
  // From the cache, even after the vault locks.
  api.lockVault();
  assert.equal((await api.getMultichainAddresses(seedId)).addresses.length, 17);
  await api.unlockVault('correct horse battery staple');
});

test('balances: nothing goes out before the opt-in, and only derived addresses are looked up', async () => {
  const ton = (await api.getMultichainAddresses(seedId)).addresses.find((entry) => entry.chain === 'ton').address;
  assert.equal((await api.getMultichainSettings()).balancesOptIn, false);
  await assert.rejects(api.getNativeBalance('ton', ton), /turned off/);
  assert.equal(fetched.length, 0);
  await api.setBalancesOptIn(true);
  await assert.rejects(api.getNativeBalance('ton', 'UQDYW_1eScJVxtitoBRksvoV9cCYo4uKGWLVNIHB1JqRRyQx'), /Unknown address/);
  await assert.rejects(api.getNativeBalance('ethereum', ton), /Unknown address/);
  assert.equal(fetched.length, 0);
  const balance = await api.getNativeBalance('ton', ton);
  assert.deepEqual([balance.amount, balance.decimals, balance.symbol], ['123456789', 9, 'TON']);
  assert.equal(fetched.length, 1);
  assert.ok(fetched[0].startsWith('https://toncenter.com/api/v2/getAddressBalance?address='));
  api.lockVault();
  await assert.rejects(api.getNativeBalance('ton', ton), /locked/);
  await api.unlockVault('correct horse battery staple');
  await api.setBalancesOptIn(false);
  await assert.rejects(api.getNativeBalance('ton', ton), /turned off/);
});

// Upgrade from 0.7.33: the last version with Hedera, whose saved address list names it.
test('upgrade: a saved list with a removed network loads without it, without the password, and is cleaned in storage', async () => {
  const key = [...values.keys()].find((name) => name.includes('multichain.addresses'));
  const saved = JSON.parse(values.get(key));
  const current = saved[seedId].addresses;
  const old = { chain: 'hedera', address: 'ab'.repeat(32), path: "m/44'/3030'/0'/0'/0'", curve: 'ed25519', forms: { alias: `0.0.302a300506032b6570032100${'ab'.repeat(32)}` } };
  const other = { accountId: 'other', derivationVersion: 1, addresses: [old] };
  values.set(key, JSON.stringify({ ...saved, [seedId]: { ...saved[seedId], addresses: [...current.slice(0, -1), old, ...current.slice(-1)] }, other }));
  api.lockVault();
  const result = await api.getMultichainAddresses(seedId);
  assert.equal(result.supported, true);
  assert.deepEqual(result.addresses, current);
  const stored = JSON.parse(values.get(key));
  assert.deepEqual(stored[seedId].addresses, current);
  assert.deepEqual(stored.other, other, 'another account is cleaned when it is opened');
  await api.unlockVault('correct horse battery staple');
  await api.setBalancesOptIn(true);
  const before = fetched.length;
  await assert.rejects(api.getNativeBalance('hedera', old.address), /Unsupported chain/);
  assert.equal(fetched.length, before);
  await api.setBalancesOptIn(false);
  assert.equal(view.effectiveView({ kind: 'seed' }, 'hedera'), 'mfc');
});

test('removing the cache forgets the addresses', async () => {
  await api.forgetMultichainAddresses(seedId);
  api.lockVault();
  await assert.rejects(api.getMultichainAddresses(seedId), /locked/);
});
