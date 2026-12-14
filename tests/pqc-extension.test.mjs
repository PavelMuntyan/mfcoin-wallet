import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { TypeRegistry } from '@polkadot/types';
import { u8aToHex } from '@polkadot/util';

const require = createRequire(import.meta.url);
const { SIGNED_EXTENSIONS, CHAIN_TYPES } = require(join(process.env.MFC_TEST_BUILD, 'chain.cjs'));

// The bytes must match what a runtime with pallet_pqc_keys decodes for CheckPqcSignature:
// Option<PqcSignature>, PqcSignature::MlDsa65(BoundedVec<u8, 3309>) as variant 0.
test('the wallet registers CheckPqcSignature and sends None as one zero byte', () => {
  assert.deepEqual(SIGNED_EXTENSIONS.CheckPqcSignature, { extrinsic: { pqcSignature: 'Option<PqcSignatureEnc>' }, payload: {} });
  assert.deepEqual(SIGNED_EXTENSIONS.AuthorizeCall, { extrinsic: {}, payload: {} });
  const registry = new TypeRegistry();
  registry.register(CHAIN_TYPES);
  const type = SIGNED_EXTENSIONS.CheckPqcSignature.extrinsic.pqcSignature;
  assert.equal(u8aToHex(registry.createType(type).toU8a()), '0x00');
  assert.equal(u8aToHex(registry.createType(type, { MlDsa65: '0xabcd' }).toU8a()), '0x010008abcd');
});
