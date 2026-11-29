import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { join } from 'node:path';

const require = createRequire(import.meta.url);
const { assertCreatePreviewMatches } = require(join(process.env.MFC_TEST_BUILD, 'asset-confirmation.cjs'));
const confirmed = { operation: 'create', assetId: 7, amount: '0', fee: '1', nativeTotal: '1', remaining: '1', name: 'Token', symbol: 'TKN', decimals: 6 };

test('asset creation keeps the exact reviewed ID and metadata', () => {
  assert.doesNotThrow(() => assertCreatePreviewMatches(confirmed, { ...confirmed }));
  assert.doesNotThrow(() => assertCreatePreviewMatches(undefined, { ...confirmed, assetId: 8 }));
  assert.doesNotThrow(() => assertCreatePreviewMatches({ ...confirmed, operation: 'mint' }, { ...confirmed, operation: 'mint', assetId: 8 }));
});

test('asset creation rejects a changed ID or metadata after review', () => {
  assert.throws(() => assertCreatePreviewMatches(confirmed, { ...confirmed, assetId: 8 }), /changed after review/);
  assert.throws(() => assertCreatePreviewMatches(confirmed, { ...confirmed, name: 'Other' }), /changed after review/);
  assert.throws(() => assertCreatePreviewMatches(confirmed, { ...confirmed, symbol: 'OTHER' }), /changed after review/);
  assert.throws(() => assertCreatePreviewMatches(confirmed, { ...confirmed, decimals: 12 }), /changed after review/);
  assert.throws(() => assertCreatePreviewMatches(confirmed, { ...confirmed, operation: 'mint' }), /changed after review/);
});
