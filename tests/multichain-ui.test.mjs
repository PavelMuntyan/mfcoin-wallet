import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const view = require(`${process.env.MFC_TEST_BUILD}/multichain-view.cjs`);
const { HDKey } = require('@scure/bip32');
const { mnemonicToSeedSync } = require('@scure/bip39');

const CHAINS = ['bitcoin', 'litecoin', 'dogecoin', 'ethereum', 'bsc', 'polygon', 'arbitrum', 'base', 'avalanche', 'solana', 'cosmos', 'tron', 'ton', 'near', 'aptos', 'sui', 'hedera', 'polkadot'];
const settings = (balancesOptIn, oneAtATime = true, prompted = balancesOptIn) => ({ balancesOptIn, oneAtATime, prompted });

test('the network switcher is shown only for MFC seed accounts', () => {
  assert.equal(view.showsNetworkSwitcher({ kind: 'seed' }), true);
  for (const kind of ['privateKey', 'watchOnly', 'hardware', 'ledger', undefined]) assert.equal(view.showsNetworkSwitcher({ kind }), false, String(kind));
  assert.equal(view.showsNetworkSwitcher(undefined), false);
  // A remembered view of another network falls back to MFC for any other account.
  assert.equal(view.effectiveView({ kind: 'privateKey' }, 'ethereum'), 'mfc');
  assert.equal(view.effectiveView({ kind: 'watchOnly' }, 'all'), 'mfc');
  assert.equal(view.effectiveView({ kind: 'seed' }, 'ethereum'), 'ethereum');
});

test('the dashboard renders the switcher only through showsNetworkSwitcher and keeps no import path for other chains', () => {
  const dashboard = readFileSync('src/ui/AccountDashboard.tsx', 'utf8');
  assert.match(dashboard, /const networks = showsNetworkSwitcher\(current\) && current \?/);
  assert.match(dashboard, /effectiveView\(current, selectedView\)/);
  const ui = readFileSync('src/ui/Networks.tsx', 'utf8') + readFileSync('src/ui/useMultichain.ts', 'utf8');
  assert.ok(!/importSeed|importPrivateKey|mnemonic|privateKey/i.test(ui), 'no phrase or key input in the multi-chain UI');
});

test('no balance request before the opt-in, whatever is open', () => {
  for (const s of [undefined, settings(false), settings(false, false), settings(false, true, true)]) {
    for (const v of ['mfc', 'all', ...CHAINS]) {
      for (const context of [{}, { menuOpen: true }, { checkAll: true }]) assert.deepEqual(view.balancesToFetch(s, v, context), [], `${JSON.stringify(s)} ${v} ${JSON.stringify(context)}`);
    }
  }
});

test('after the opt-in: one network at a time by default, all only when allowed or asked', () => {
  const one = settings(true, true);
  assert.deepEqual(view.balancesToFetch(one, 'ton'), ['ton']);
  assert.deepEqual(view.balancesToFetch(one, 'mfc', { menuOpen: true }), []);
  assert.deepEqual(view.balancesToFetch(one, 'all'), []);
  assert.deepEqual(view.balancesToFetch(one, 'all', { checkAll: true }), CHAINS);
  const all = settings(true, false);
  assert.deepEqual(view.balancesToFetch(all, 'mfc'), []);
  assert.deepEqual(view.balancesToFetch(all, 'mfc', { menuOpen: true }), CHAINS);
  assert.deepEqual(view.balancesToFetch(all, 'all'), CHAINS);
  assert.deepEqual(view.balancesToFetch(all, 'solana', { menuOpen: true }), ['solana']);
});

test('the privacy question opens once, before the first balance on another network', () => {
  assert.equal(view.needsPrivacyPrompt(settings(false, true, false), 'ethereum'), true);
  assert.equal(view.needsPrivacyPrompt(settings(false, true, false), 'all'), true);
  assert.equal(view.needsPrivacyPrompt(settings(false, true, false), 'mfc'), false);
  assert.equal(view.needsPrivacyPrompt(settings(false, true, true), 'ethereum'), false, '«Not now» is remembered');
  assert.equal(view.needsPrivacyPrompt(settings(true), 'ethereum'), false);
  assert.equal(view.needsPrivacyPrompt(undefined, 'ethereum'), false);
});

test('error state: a failed or running request never shows a number, and says which network failed', () => {
  const balance = { chain: 'ethereum', address: '0x', amount: '42100000000000000', decimals: 18, symbol: 'ETH', source: 'https://x', fetchedAt: 1_000 };
  assert.equal(view.shownBalance({ status: 'ok', balance }, 2_000), balance);
  assert.equal(view.shownBalance({ status: 'error', error: 'Ethereum: no endpoint answered' }), undefined);
  assert.equal(view.shownBalance({ status: 'loading' }), undefined);
  assert.equal(view.shownBalance({ status: 'off' }), undefined);
  assert.equal(view.shownBalance(undefined), undefined);
  // In the switcher list an old answer is dropped instead of being shown as current.
  assert.equal(view.shownBalance({ status: 'ok', balance }, 1_000 + view.LIST_FRESH_MS + 1, view.LIST_FRESH_MS), undefined);
  const text = view.balanceErrorText('polkadot', 'Polkadot: no endpoint answered');
  assert.match(text, /^Polkadot: /);
  assert.match(text, /not shown/);
  assert.ok(!/\d/.test(text));
  assert.match(view.balanceErrorText('ton', 'Balances on other networks are turned off'), /Settings → Networks/);
  // The hook clears the old value before each request and on failure.
  const hook = readFileSync('src/ui/useMultichain.ts', 'utf8');
  assert.match(hook, /\[chain\]: \{ status: 'loading' \}/);
  assert.match(hook, /\[chain\]: \{ status: 'error'/);
});

test('amounts are formatted with BigInt, exactly, no USD', () => {
  assert.deepEqual(view.formatUnits('42100000000000000', 18), { whole: '0', fraction: '0421', truncated: false });
  assert.deepEqual(view.formatUnits('69275457582523329944268221650', 24), { whole: '69,275', fraction: '45758252332994426822165', truncated: false });
  assert.deepEqual(view.formatUnits('184000', 8, 4), { whole: '0', fraction: '0018', truncated: true });
  assert.deepEqual(view.formatUnits('-5', 8), { whole: '-0', fraction: '00000005', truncated: false });
  assert.equal(view.formatAmount('12000000000', 9, 'TON'), '12 TON');
  assert.equal(view.formatAmount('0', 18, 'ETH'), '0 ETH');
  assert.throws(() => view.formatUnits('1.5', 8));
  const ui = readFileSync('src/ui/Networks.tsx', 'utf8');
  assert.ok(!/USD|\$\{?price|parseFloat|Number\(balance/i.test(ui));
});

test('only an address derived on this device is offered for receiving; a looked-up Hedera account ID is not', () => {
  assert.equal(view.receiveAddress({ chain: 'hedera', address: 'ab'.repeat(32) }, undefined), undefined);
  assert.equal(view.receiveAddress({ chain: 'hedera', address: 'ab'.repeat(32) }, { accountIds: ['0.0.3000003'] }), undefined);
  const ui = readFileSync('src/ui/Networks.tsx', 'utf8');
  assert.ok(ui.includes('<span>Account ID · not verified</span>'));
  assert.ok(!/copy\([^)]*accountId/i.test(ui) && !/useQr\([^)]*accountId/i.test(ui) && !/explorerUrl\([^)]*accountId/i.test(ui));
  assert.equal(view.receiveAddress({ chain: 'ton', address: 'UQx' }), 'UQx');
  assert.equal(view.matchesSearch('arbitrum', 'eth'), true, 'Arbitrum pays in ETH');
  assert.equal(view.matchesSearch('solana', 'eth'), false);
  assert.equal(view.matchesSearch('mfc', 'mfc'), true);
});

// ---- background: password before the phrase is read, and no key of another chain is stored ----
const values = new Map();
globalThis.localStorage = {
  getItem(key) { return values.has(key) ? values.get(key) : null; },
  setItem(key, value) { values.set(key, String(value)); },
  removeItem(key) { values.delete(key); }
};
const { installWebChrome } = require(`${process.env.MFC_TEST_BUILD}/chrome-shim.cjs`);
installWebChrome();
const api = require(`${process.env.MFC_TEST_BUILD}/multichain-test-api.cjs`);
after(() => api.lockVault());
const PASSWORD = 'correct horse battery staple';
const PHRASE = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';

test('deriving needs the wallet password, once per account', async () => {
  await api.createVault(PASSWORD);
  const state = await api.importSeed('Seed', PHRASE);
  const id = state.currentAccountId;
  await assert.rejects(api.getMultichainAddresses(id), /Confirm with your password or biometrics/);
  await assert.rejects(api.getMultichainAddresses(id, 'wrong password'), /Incorrect password/);
  const result = await api.getMultichainAddresses(id, PASSWORD);
  assert.equal(result.supported, true);
  assert.equal(result.addresses.find((entry) => entry.chain === 'ethereum').address, '0x9858EfFD232B4033E47d90003D41EC34EcaEda94');
  // Then from the cache of public addresses, without the password.
  assert.equal((await api.getMultichainAddresses(id)).addresses.length, 18);
});

test('no private key, seed or phrase of any chain is persisted', async () => {
  const seed = mnemonicToSeedSync(PHRASE);
  const root = HDKey.fromMasterSeed(seed);
  const hex = (bytes) => Buffer.from(bytes).toString('hex');
  const secrets = [
    hex(seed),
    hex(root.derive("m/44'/60'/0'/0/0").privateKey),
    hex(root.derive("m/84'/0'/0'/0/0").privateKey),
    hex(root.derive("m/44'/195'/0'/0/0").privateKey),
    'abandon abandon'
  ];
  const stored = [...values.entries()].filter(([key]) => !key.startsWith('mfcoin.secret.') && !key.startsWith('mfcoin.vault.'));
  assert.ok(stored.some(([key]) => key.includes('multichain.addresses')));
  for (const [key, value] of stored) {
    const lower = value.toLowerCase();
    for (const secret of secrets) assert.ok(!lower.includes(secret), `${key} holds secret material`);
    assert.ok(!/"(privateKey|secretKey|seed|mnemonic|phrase|xprv)"\s*:/i.test(value), `${key} has a secret field`);
  }
  const vaultSecret = [...values.entries()].filter(([key]) => key.startsWith('mfcoin.secret.'));
  for (const [, value] of vaultSecret) assert.ok(!value.includes('abandon'), 'the MFC phrase itself stays encrypted');
});

test('settings: balances off, one network at a time on, question not asked yet; any answer is remembered', async () => {
  assert.deepEqual(await api.getMultichainSettings(), { balancesOptIn: false, oneAtATime: true, prompted: false });
  assert.deepEqual(await api.setBalancesOptIn(false), { balancesOptIn: false, oneAtATime: true, prompted: true });
  assert.deepEqual(await api.setBalancesOptIn(true, false), { balancesOptIn: true, oneAtATime: false, prompted: true });
  assert.deepEqual(await api.setBalancesOptIn(true), { balancesOptIn: true, oneAtATime: false, prompted: true });
  await assert.rejects(api.setBalancesOptIn(true, 'yes'), /Bad setting/);
});
