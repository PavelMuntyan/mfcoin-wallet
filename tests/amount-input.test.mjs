import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { join } from 'node:path';

const require = createRequire(import.meta.url);
const { parseMfcAmount } = require(join(process.env.MFC_TEST_BUILD, 'chain.cjs'));
const UNIT = 10n ** 12n;

test('a comma works as the decimal separator', () => {
  assert.equal(parseMfcAmount('1,5'), 15n * UNIT / 10n);
  assert.equal(parseMfcAmount(' 0,001 '), UNIT / 1000n);
  assert.equal(parseMfcAmount('1000,25'), 100025n * UNIT / 100n);
  assert.equal(parseMfcAmount('1.5'), 15n * UNIT / 10n);
  assert.equal(parseMfcAmount('12,3456'), 123456n * UNIT / 10000n);
});

test('thousands separators are refused, never guessed', () => {
  assert.throws(() => parseMfcAmount('1,000'), /Is this 1000 or 1\.000\?/);
  assert.throws(() => parseMfcAmount('12,500'), /Is this 12500 or 12\.500\?/);
  assert.throws(() => parseMfcAmount('1.000,5'), /one decimal separator/);
  assert.throws(() => parseMfcAmount('1,000,000'), /one decimal separator/);
  assert.throws(() => parseMfcAmount('1,'), /positive decimal/);
  assert.throws(() => parseMfcAmount(',5'), /positive decimal/);
});
