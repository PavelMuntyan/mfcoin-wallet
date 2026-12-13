import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { join } from 'node:path';

const require = createRequire(import.meta.url);
const { reconciliationExpired, reconciliationScanUntil } = require(join(process.env.MFC_TEST_BUILD, 'reconcile.cjs'));

test('reconcile is capped by mortal lifetime after a long service-worker pause', () => {
  const finalized = 100_064;
  const expiresAfter = 64;
  const lastChecked = 0;
  const scanUntil = reconciliationScanUntil(finalized, expiresAfter);
  assert.equal(scanUntil, 64);
  assert.equal(scanUntil - lastChecked, 64);
  assert.equal(reconciliationExpired(finalized, expiresAfter), true);
});

test('reconcile does not drop a live transaction and supports immortals', () => {
  assert.equal(reconciliationScanUntil(100, 64), 64);
  assert.equal(reconciliationExpired(64, 64), false);
  assert.equal(reconciliationScanUntil(100_000), 100_000);
  assert.equal(reconciliationExpired(100_000), false);
});

const { matchInBlock, expiredStatus, callHashOf } = require(join(process.env.MFC_TEST_BUILD, 'reconcile.cjs'));

const SENDER = '0x' + '11'.repeat(32);
const ext = (hash, signer, nonce, call) => ({
  hash: { toHex: () => hash },
  isSigned: signer !== null,
  signer: { isId: true, asId: { toHex: () => signer }, toHex: () => '0x00' + (signer || '').slice(2) },
  nonce: { toNumber: () => nonce },
  method: { toU8a: () => Uint8Array.from(call) }
});

test('reconcile matches by hash, then by sender and nonce (M06)', () => {
  const callHash = callHashOf({ toU8a: () => Uint8Array.from([5, 0, 1]) });
  const entry = { hash: '0xaa', sender: SENDER, nonce: 7, callHash };
  const block = [ext('0x01', null, 0, [0]), ext('0xbb', SENDER, 7, [5, 0, 1])];
  assert.deepEqual(matchInBlock([ext('0xaa', SENDER, 7, [5, 0, 1])], entry), { kind: 'hash', index: 0 });
  assert.deepEqual(matchInBlock(block, entry), { kind: 'resigned', index: 1, hash: '0xbb' }, 'same call, re-signed elsewhere');
  assert.deepEqual(matchInBlock([ext('0xcc', SENDER, 7, [5, 0, 2])], entry), { kind: 'replaced', index: 0, hash: '0xcc' });
  assert.equal(matchInBlock([ext('0xdd', SENDER, 8, [5, 0, 1])], entry), undefined, 'other nonce');
  assert.equal(matchInBlock([ext('0xee', '0x' + '22'.repeat(32), 7, [5, 0, 1])], entry), undefined, 'other sender');
  assert.equal(matchInBlock(block, { hash: '0xaa', sender: SENDER }), undefined, 'old entries without a nonce match by hash only');
});

test('an expired entry whose nonce was used is unknown, not dropped (M06)', () => {
  assert.equal(expiredStatus(7, 7), 'dropped');
  assert.equal(expiredStatus(7, 8), 'unknown');
  assert.equal(expiredStatus(undefined, 8), 'dropped', 'old entries keep the old behaviour');
  assert.equal(expiredStatus(7, undefined), 'dropped');
});
