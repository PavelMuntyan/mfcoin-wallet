import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { join } from 'node:path';

const require = createRequire(import.meta.url);
const { formatMfcShort, isEmptyAssetBalance } = require(join(process.env.MFC_TEST_BUILD, 'format.cjs'));
const MFC = 10n ** 12n;

test('account list balance: three decimals, thousands separators, cut not rounded', () => {
  assert.equal(formatMfcShort('0'), '0.000 MFC');
  assert.equal(formatMfcShort((1234n * MFC + 567_890_000_000n).toString()), '1,234.567 MFC');
  assert.equal(formatMfcShort(900_000_000n.toString()), '0.000 MFC'); // 0.0009
  assert.equal(formatMfcShort((999n * MFC + 999_999_999_999n).toString()), '999.999 MFC');
  assert.equal(formatMfcShort((1_234_567n * MFC).toString(), 'tMFC'), '1,234,567.000 tMFC');
  assert.equal(formatMfcShort('not-a-number'), '—');
});

test('community assets: zero and missing balances are empty, unreadable ones stay visible', () => {
  assert.equal(isEmptyAssetBalance('0'), true);
  assert.equal(isEmptyAssetBalance(''), true);
  assert.equal(isEmptyAssetBalance(undefined), true);
  assert.equal(isEmptyAssetBalance('000'), true);
  assert.equal(isEmptyAssetBalance('1'), false);
  assert.equal(isEmptyAssetBalance('117000000000000000'), false);
  assert.equal(isEmptyAssetBalance('garbage'), false);
});
