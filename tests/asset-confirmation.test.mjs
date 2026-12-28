import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';

const require = createRequire(import.meta.url);
const { assertPreviewMatches, assertCreatePreviewMatches, assertDecimalsShown, assertCanLockMint, assertCanClearMetadata } = require(join(process.env.MFC_TEST_BUILD, 'asset-confirmation.cjs'));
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

test('turning mint off is not signed if the admin or freezer changed after review', () => {
  const lock = { ...confirmed, operation: 'lockMint', admin: '0x' + '11'.repeat(32), freezer: '0x' + '22'.repeat(32) };
  assert.doesNotThrow(() => assertPreviewMatches(lock, { ...lock }));
  assert.throws(() => assertPreviewMatches(lock, { ...lock, admin: '0x' + '33'.repeat(32) }), /changed after review/);
  assert.throws(() => assertPreviewMatches(lock, { ...lock, freezer: '0x' + '33'.repeat(32) }), /changed after review/);
});

test('a token with more than 18 decimals is refused before anything is signed', () => {
  for (const decimals of [0, 6, 18]) assert.doesNotThrow(() => assertDecimalsShown(decimals));
  for (const decimals of [19, 24, 255, -1, 1.5]) assert.throws(() => assertDecimalsShown(decimals), /will not sign it/);
  const assets = readFileSync('src/background/assets.ts', 'utf8');
  const check = assets.indexOf('assertDecimalsShown(metadata.decimals)');
  assert.ok(check > 0 && check < assets.indexOf("const amount = parseAssetAmount(input.amount || '', metadata.decimals)"));
  assert.ok(readFileSync('src/background/multisend.ts', 'utf8').includes('if (token) assertDecimalsShown(token.decimals)'));
});

test('turning mint off and clearing the details need the asset owner, as the chain does', () => {
  const me = `0x${'11'.repeat(32)}`;
  const other = `0x${'22'.repeat(32)}`;
  assert.doesNotThrow(() => assertCanLockMint({ issuer: me, owner: me }, me));
  assert.throws(() => assertCanLockMint({ issuer: me, owner: other }, me), /Only the asset owner/);
  assert.throws(() => assertCanLockMint({ issuer: other, owner: me }, me), /also the issuer/);
  assert.throws(() => assertCanLockMint({ issuer: `0x${'00'.repeat(32)}`, owner: me }, me), /already off/);
  assert.doesNotThrow(() => assertCanClearMetadata({ owner: me, supply: 0n }, me));
  assert.throws(() => assertCanClearMetadata({ owner: other, supply: 0n }, me), /Only the asset owner/);
  assert.throws(() => assertCanClearMetadata({ owner: me, supply: 1n }, me), /Burn all remaining supply/);
});

test('the wallet never calls turning mint off or clearing the details permanent', () => {
  const panel = readFileSync('src/ui/DappRequestPanel.tsx', 'utf8');
  assert.ok(panel.includes('Not permanent: the token owner can turn it on again'));
  assert.ok(panel.includes('The asset stays on chain, and its owner can set them and mint again'));
  assert.ok(!/Disabled permanently/.test(panel));
  assert.ok(!/permanent mint locking/.test(readFileSync('README.md', 'utf8')));
});
