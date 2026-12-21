import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { join } from 'node:path';

const require = createRequire(import.meta.url);
const { shouldAnswer, providerNames } = require(join(process.env.MFC_TEST_BUILD, 'routing.cjs'));

test('D-10: a tagged request is answered only by the build for that network', () => {
  assert.equal(shouldAnswer('mainnet', 'mainnet', 'mfc_submitTokenOperation'), true);
  assert.equal(shouldAnswer('testnet', 'mainnet', 'mfc_submitTokenOperation'), false);
  assert.equal(shouldAnswer('testnet', 'testnet', 'mfc_signDocument'), true);
  assert.equal(shouldAnswer('mainnet', 'testnet', 'mfc_signDocument'), false);
  assert.equal(shouldAnswer('mainnet', 'other', 'mfc_getNetwork'), false);
});

test('D-10: untagged requests go to Main Net; the test build only reports its network', () => {
  assert.equal(shouldAnswer('mainnet', undefined, 'mfc_requestAccounts'), true);
  assert.equal(shouldAnswer('testnet', undefined, 'mfc_requestAccounts'), false);
  assert.equal(shouldAnswer('testnet', undefined, 'mfc_submitTokenOperation'), false);
  assert.equal(shouldAnswer('testnet', undefined, 'mfc_getNetwork'), true);
});

test('D-10: window.mfcoin belongs to Main Net whenever it is installed', () => {
  assert.deepEqual(providerNames('mainnet', true), ['mfcoin']);
  assert.deepEqual(providerNames('mainnet', false), ['mfcoin']);
  assert.deepEqual(providerNames('testnet', true), ['mfcoinTestnet']);
  assert.deepEqual(providerNames('testnet', false), ['mfcoin', 'mfcoinTestnet']);
});
