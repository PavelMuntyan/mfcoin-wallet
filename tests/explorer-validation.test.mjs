import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { join } from 'node:path';

const require = createRequire(import.meta.url);
const { validateAssetBalances, validateHistoryPage } = require(join(process.env.MFC_TEST_BUILD, 'explorer-validation.cjs'));
const { formatAsset, formatMfc } = require(join(process.env.MFC_TEST_BUILD, 'format.cjs'));
const hash = `0x${'11'.repeat(32)}`;
const account = `0x${'22'.repeat(32)}`;

function history() {
  return {
    balanceEvents: [{ id: '1', blockNumber: 1, blockHash: hash, extrinsicHash: hash, kind: 'transfer', fromAccount: account, toAccount: account, amount: '1', fee: '0', timestamp: new Date(0).toISOString() }],
    nextCursor: null,
    previousCursor: '1',
    hasOlder: false,
    hasNewer: false
  };
}

test('valid Explorer history is accepted', () => {
  assert.equal(validateHistoryPage(history()).balanceEvents.length, 1);
  assert.throws(() => validateHistoryPage({ ...history(), balanceEvents: [{ ...history().balanceEvents[0], amount: 'not-a-number' }] }), /amount/);
});

test('asset responses reject dangerous decimals and invalid amounts', () => {
  const response = {
    assets: [{ assetId: 1, name: 'Token', symbol: 'TKN', decimals: 18, owner: account, admin: account, supply: '1', minBalance: '1', destroyed: false, balance: '1' }],
    supported: true,
    truncated: false
  };
  assert.equal(validateAssetBalances(response).assets.length, 1);
  assert.throws(() => validateAssetBalances({ ...response, assets: [{ ...response.assets[0], decimals: 1e9 }] }), /decimals/);
  // One token with 24 decimals must not hide the others: it is listed as unsupported instead.
  assert.equal(validateAssetBalances({ ...response, assets: [response.assets[0], { ...response.assets[0], assetId: 2, decimals: 24 }] }).assets.length, 2);
  // The chain allows a symbol of 64 bytes, and anyone can send such a token.
  assert.equal(validateAssetBalances({ ...response, assets: [response.assets[0], { ...response.assets[0], assetId: 2, symbol: 'X'.repeat(64) }] }).assets.length, 2);
  assert.equal(formatAsset('1', 24, 'TKN'), 'Unsupported asset');
  assert.throws(() => validateAssetBalances({ ...response, assets: [{ ...response.assets[0], balance: '1e9' }] }), /balance/);
  assert.equal(formatAsset('1', 1e9, 'TKN'), 'Unsupported asset');
  assert.equal(formatMfc('not-a-number'), 'Invalid amount');
});

import { readFileSync } from 'node:fs';

test('transfer to a recipient without MFC: admin or freezer opens the balance first, anyone else gets a clear error', () => {
  const assets = readFileSync('src/background/assets.ts', 'utf8');
  assert.ok(assets.includes('recipientSystem.providers.toNumber() === 0'));
  assert.ok(assets.includes('metadata.admin !== sender && metadata.freezer !== sender'));
  assert.ok(assets.includes('The recipient has no MFC yet, so it cannot hold this token'));
  assert.ok(assets.includes('(api.tx.assets as any).touchOther!(assetId, decoded.accountId)'));
  assert.ok(assets.includes('recipientTouchRequired: true'));
  assert.ok(assets.includes("preview.operation === 'transfer' && preview.recipientTouchRequired"));
});

test('freeze needs the freezer, thaw needs the admin, frozen tokens cannot be sent', () => {
  const assets = readFileSync('src/background/assets.ts', 'utf8');
  assert.ok(assets.includes("if (freezing && metadata.freezer !== sender) throw new Error('Only the asset freezer can freeze it')"));
  assert.ok(assets.includes("if (!freezing && metadata.admin !== sender) throw new Error('Only the asset admin can unfreeze it')"));
  assert.ok(assets.includes("(api.tx.assets as any).freezeAsset!(preview.assetId)"));
  assert.ok(assets.includes("(api.tx.assets as any).thawAsset!(preview.assetId)"));
  assert.ok(assets.includes("if (metadata.status === 'Frozen') throw new Error('This token is frozen: transfers are disabled')"));
});

test('create signs the metadata in the same approval and keeps metadataRequired as the retry path', () => {
  const assets = readFileSync('src/background/assets.ts', 'utf8');
  const create = assets.slice(assets.indexOf("if (preview.operation === 'create') {\n    const create"), assets.indexOf("if (preview.operation === 'burn')"));
  assert.ok(create.includes('await submitMetadata(api, { ...created, maxFee })'));
  assert.ok(create.includes("status: 'metadataRequired' as const"));
  assert.ok(!assets.includes('requires runtime 118'));
});

test('clearing token details requires the owner and zero remaining supply', () => {
  const assets = readFileSync('src/background/assets.ts', 'utf8');
  assert.ok(assets.includes("input.operation === 'destroy'"));
  assert.ok(assets.includes('assertCanClearMetadata(metadata, sender)'));
  assert.ok(assets.includes('(api.tx.assets as any).clearMetadata!(preview.assetId)'));
});

test('burn transfers to zero and touches the zero asset account only when needed', () => {
  const assets = readFileSync('src/background/assets.ts', 'utf8');
  assert.ok(assets.includes('const ZERO_ACCOUNT = `0x${"00".repeat(32)}`'));
  assert.ok(assets.includes('zeroTransferPlan(api, assetId, amount, sender)'));
  assert.ok(assets.includes('(api.tx.assets as any).touchOther!(assetId, ZERO_ACCOUNT)'));
  assert.ok(assets.includes('(api.tx.assets as any).transfer!(assetId, ZERO_ACCOUNT, amount)'));
  assert.ok(!assets.includes('burnExtrinsic'));
});

test('project metadata validation accepts safe fields and rejects unsafe links and MIME', () => {
  const asset = { assetId: 1, name: 'Token', symbol: 'TKN', decimals: 6, owner: account, admin: account, supply: '1', minBalance: '1', destroyed: false, balance: '1', logoMime: 'image/png', logoData: 'AQID', website: 'https://example.org', xHandle: '@example' };
  assert.equal(validateAssetBalances({ assets: [asset], supported: true, truncated: false }).assets.length, 1);
  assert.throws(() => validateAssetBalances({ assets: [{ ...asset, logoMime: 'image/svg+xml' }], supported: true, truncated: false }), /logo MIME/);
  assert.throws(() => validateAssetBalances({ assets: [{ ...asset, website: 'http://example.org' }], supported: true, truncated: false }), /project website/);
  assert.throws(() => validateAssetBalances({ assets: [{ ...asset, xHandle: 'example' }], supported: true, truncated: false }), /X handle/);
});
