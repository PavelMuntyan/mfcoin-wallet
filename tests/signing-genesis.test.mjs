import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { decodeAddress } from '../src/lib/mfc-address.js';

const require = createRequire(import.meta.url);
const chain = require(join(process.env.MFC_TEST_BUILD, 'chain.cjs'));
const { GENESIS_HASH } = require(join(process.env.MFC_TEST_BUILD, 'network.cjs'));
const api = (hash) => ({ genesisHash: { toHex: () => hash } });

test('D-01: signing options pin the build genesis hash', () => {
  const options = chain.signingOptions(api(GENESIS_HASH), '0x' + 'ab'.repeat(32));
  assert.equal(options.genesisHash, GENESIS_HASH);
  assert.equal(options.blockHash, '0x' + 'ab'.repeat(32));
  assert.ok(options.era > 0);
});

test('D-01: a node reporting another genesis cannot get a signature', () => {
  assert.throws(() => chain.signingOptions(api('0x' + '00'.repeat(32)), '0x' + 'ab'.repeat(32)), /genesis mismatch/);
  assert.throws(() => chain.assertSigningGenesis(api('0x' + '00'.repeat(32))), /genesis mismatch/);
});

const format = require(join(process.env.MFC_TEST_BUILD, 'format.cjs'));

test('D-03: recipients show as the network address, burns show explicitly', () => {
  const id = '0x' + '11'.repeat(32);
  const shown = format.recipientDisplay(id);
  assert.equal(shown.burn, false);
  assert.match(shown.address, /^t?mfcx1/);
  assert.equal(decodeAddress(shown.address).accountId, id);
  const burn = format.recipientDisplay('0x' + '00'.repeat(32));
  assert.equal(burn.burn, true);
  assert.match(burn.label, /Burn/);
});

test('D-04: the certificate fee goes only to the pinned Treasury', async () => {
  const pinned = '0x00b50243647e8bbb0b9a1517b2193748884ed9b15fcbfdb5dc69110f34af3c2d';
  const { TREASURY_ACCOUNT } = require(join(process.env.MFC_TEST_BUILD, 'network.cjs'));
  assert.ok(TREASURY_ACCOUNT === '' || /^0x[0-9a-f]{64}$/.test(TREASURY_ACCOUNT));
  const src = (await import('node:fs')).readFileSync('src/shared/network.ts', 'utf8');
  assert.ok(src.includes(pinned), 'Main Net Treasury is pinned in the build');
  const signature = (await import('node:fs')).readFileSync('src/background/signature.ts', 'utf8');
  assert.match(signature, /value !== pinned/);
  assert.match(signature, /Treasury account changed after review/);
});

test('D-06: token names lose control, bidi and zero-width characters', () => {
  assert.equal(format.tokenText('US\u202eDT'), 'USDT');
  assert.equal(format.tokenText('M\u200bF\u200dC'), 'MFC');
  assert.equal(format.tokenText('a\n\tb   c'), 'a b c');
  assert.equal(format.tokenText(undefined), '');
  assert.equal(format.formatAsset('1500', 3, 'T\u202eK'), '1.5 TK');
});
