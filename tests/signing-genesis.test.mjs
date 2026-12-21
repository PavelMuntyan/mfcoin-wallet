import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { join } from 'node:path';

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
