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

test('a test build is named after its pinned genesis; Testnet 2 is the default', () => {
  assert.equal(network.GENESIS_HASH, '0xfb9eb1e056d815df2090d33f049d1e823430eb7d700cc12eb6949acac470382a');
  assert.equal(network.EXPLORER_WEB_URL, 'https://mf.life/testnet-explorer');
  assert.equal(network.networkLabel('testnet', network.TESTNET_2_GENESIS.toUpperCase().replace('0X', '0x')), 'Testnet 2');
  assert.equal(network.networkLabel('testnet', '0xdb6842ad250eddde81a55be24cd1ef203bce74515ecca97eaac70fed44039092'), 'Testnet 115');
  assert.equal(network.networkLabel('testnet', `0x${'11'.repeat(32)}`), 'Testnet');
  assert.equal(network.networkLabel('mainnet', '0x1a468127d7396489006914e0b82cbf7638f0447b044b41e0b64a456e1be2be7e'), 'Main Net');
  assert.equal(network.TREASURY_ACCOUNT, '');
});

test('a Testnet 2 debug APK can be built from npm scripts and installs beside the Main Net app', async () => {
  const { readFileSync } = await import('node:fs');
  const scripts = JSON.parse(readFileSync('package.json', 'utf8')).scripts;
  assert.ok(scripts['build:testnet2'].includes('MFCOIN_GENESIS_HASH=0xfb9eb1e056d815df2090d33f049d1e823430eb7d700cc12eb6949acac470382a'));
  assert.ok(scripts['build:testnet2'].includes('MFCOIN_NETWORK=testnet'));
  assert.ok(scripts['android:testnet2'].includes('MFC_ANDROID_DEBUG_APPLICATION_ID_SUFFIX=.testnet2'));
  assert.ok(scripts['android:testnet2'].endsWith('assembleDebug'));
  const gradle = readFileSync('android/app/build.gradle', 'utf8');
  assert.ok(gradle.includes("applicationIdSuffix System.getenv('MFC_ANDROID_DEBUG_APPLICATION_ID_SUFFIX') ?: ''"));
  assert.ok(readFileSync('android/app/src/main/AndroidManifest.xml', 'utf8').includes('android:label="${appLabel}"'));
});
