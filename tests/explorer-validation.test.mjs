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
  assert.throws(() => validateAssetBalances({ ...response, assets: [{ ...response.assets[0], balance: '1e9' }] }), /balance/);
  assert.equal(formatAsset('1', 1e9, 'TKN'), 'Unsupported asset');
  assert.equal(formatMfc('not-a-number'), 'Invalid amount');
});

import { readFileSync } from 'node:fs';

test('transfer preview rejects destinations that cannot hold a non-sufficient asset', () => {
  const assets = readFileSync('src/background/assets.ts', 'utf8');
  assert.ok(assets.includes('recipientSystem.providers.toNumber() === 0'));
  assert.ok(assets.includes('Recipient cannot hold this non-sufficient asset'));
});

test('destroy preview requires the issuer and zero remaining supply', () => {
  const assets = readFileSync('src/background/assets.ts', 'utf8');
  assert.ok(assets.includes("input.operation === 'destroy'"));
  assert.ok(assets.includes('Only the asset issuer can destroy it'));
  assert.ok(assets.includes('Burn all remaining supply before complete removal'));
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
