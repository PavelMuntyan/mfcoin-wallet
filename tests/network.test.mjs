import test from 'node:test';
import assert from 'node:assert/strict';

const network = await import(`${process.env.MFC_TEST_BUILD}/network.cjs`);

test('default build preserves Testnet labels and storage keys', () => {
  assert.equal(network.WALLET_NETWORK, 'testnet');
  assert.equal(network.NETWORK_LABEL, 'Testnet 2');
  assert.equal(network.ADDRESS_HRP, 'tmfcx');
  assert.equal(network.networkStorageKey('mfcoin.accounts.v1'), 'mfcoin.accounts.v1');
  assert.doesNotThrow(() => network.assertWalletNetwork('testnet'));
  assert.throws(() => network.assertWalletNetwork('mainnet'), /does not match/);
});

test('each build names its network in the extension name', async () => {
  const { readFileSync } = await import('node:fs');
  const build = readFileSync('scripts/build.mjs', 'utf8');
  assert.ok(build.includes("manifest.name = network === 'mainnet' ? 'MFCoin Wallet Main Net' : 'MFCoin Wallet Testnet 2';"));
});
