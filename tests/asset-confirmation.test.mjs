import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { join } from 'node:path';

const require = createRequire(import.meta.url);
const { assertPreviewMatches, assertCreatePreviewMatches } = require(join(process.env.MFC_TEST_BUILD, 'asset-confirmation.cjs'));
const confirmed = { operation: 'create', assetId: 7, amount: '0', fee: '1', nativeTotal: '1', remaining: '1', name: 'Token', symbol: 'TKN', decimals: 6 };
const transfer = { ...confirmed, operation: 'transfer', amount: '1000000', recipient: '0x' + '11'.repeat(32) };

test('asset creation keeps the exact reviewed ID and metadata', () => {
  assert.doesNotThrow(() => assertCreatePreviewMatches(confirmed, { ...confirmed }));
  assert.doesNotThrow(() => assertPreviewMatches(confirmed, { ...confirmed, fee: '2', nativeTotal: '9', remaining: '0' }));
});

test('asset creation rejects a changed ID or metadata after review', () => {
  assert.throws(() => assertPreviewMatches(confirmed, { ...confirmed, assetId: 8 }), /changed after review/);
  assert.throws(() => assertPreviewMatches(confirmed, { ...confirmed, name: 'Other' }), /changed after review/);
  assert.throws(() => assertPreviewMatches(confirmed, { ...confirmed, symbol: 'OTHER' }), /changed after review/);
  assert.throws(() => assertPreviewMatches(confirmed, { ...confirmed, decimals: 12 }), /changed after review/);
  assert.throws(() => assertPreviewMatches(confirmed, { ...confirmed, operation: 'mint' }), /changed after review/);
});

test('D-02: every operation requires a reviewed preview', () => {
  assert.throws(() => assertPreviewMatches(undefined, { ...confirmed }), /Review the operation/);
  assert.throws(() => assertPreviewMatches(undefined, transfer), /Review the operation/);
});

test('D-02: transfers, mints and burns sign only the reviewed amount, recipient and decimals', () => {
  assert.doesNotThrow(() => assertPreviewMatches(transfer, { ...transfer, fee: '5' }));
  assert.throws(() => assertPreviewMatches(transfer, { ...transfer, amount: '1000001' }), /changed after review/);
  assert.throws(() => assertPreviewMatches(transfer, { ...transfer, recipient: '0x' + '22'.repeat(32) }), /changed after review/);
  assert.throws(() => assertPreviewMatches(transfer, { ...transfer, decimals: 9 }), /changed after review/);
  assert.throws(() => assertPreviewMatches(transfer, { ...transfer, assetId: 9 }), /changed after review/);
  const mint = { ...confirmed, operation: 'mint', amount: '5' };
  assert.throws(() => assertPreviewMatches(mint, { ...mint, amount: '50' }), /changed after review/);
  const burn = { ...transfer, operation: 'burn', recipient: '0x' + '00'.repeat(32) };
  assert.throws(() => assertPreviewMatches(burn, { ...burn, operation: 'transfer' }), /changed after review/);
});

test('D-02: project metadata signs only the reviewed logo and links', () => {
  const meta = { ...confirmed, operation: 'projectMetadata', logoMime: 'image/png', logoData: 'AAAA', website: 'https://a.example', xHandle: '@a' };
  assert.doesNotThrow(() => assertPreviewMatches(meta, { ...meta }));
  assert.throws(() => assertPreviewMatches(meta, { ...meta, logoData: 'BBBB' }), /changed after review/);
  assert.throws(() => assertPreviewMatches(meta, { ...meta, website: 'https://b.example' }), /changed after review/);
  assert.throws(() => assertPreviewMatches(meta, { ...meta, xHandle: '@b' }), /changed after review/);
});
