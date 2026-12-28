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

const values = new Map();
globalThis.chrome = { runtime: {}, storage: { local: {
  get: (key, done) => done({ [key]: structuredClone(values.get(key)) }),
  set: (entries, done) => { for (const [key, value] of Object.entries(entries)) values.set(key, structuredClone(value)); done(); }
} } };
const chain = require(join(process.env.MFC_TEST_BUILD, 'chain.cjs'));
const KEY = 'mfcoin.history.v1';

/** A node with the given finalized height and transactions by block number; it counts the blocks that were read. */
function fakeNode(finalized, included = {}) {
  const read = [];
  return { read, api: {
    rpc: { chain: {
      getFinalizedHead: async () => 'finalized',
      getHeader: async () => ({ number: { toNumber: () => finalized } }),
      getBlockHash: async (number) => ({ number, toHex: () => `0xblock${number}` }),
      getBlock: async ({ number }) => { read.push(number); return { block: { extrinsics: (included[number] || []).map((hash) => ({ hash: { toHex: () => hash } })) } }; }
    } },
    at: async () => ({ query: { system: { events: async () => [{ phase: { isApplyExtrinsic: true, asApplyExtrinsic: 0 }, event: { kind: 'fee', data: ['who', 77n] } }] } } }),
    events: { system: { ExtrinsicFailed: { is: () => false } }, transactionPayment: { TransactionFeePaid: { is: ({ kind }) => kind === 'fee' } } }
  } };
}
const refused = { sender: '0xaa', recipient: '0xbb', amount: '5', fee: '1', hash: '0xrefused', blockHash: null, status: 'dropped', error: 'refused', timestamp: 2, expiresAfter: 164, lastCheckedNumber: 99 };

test('a payment one node refused is still looked up, and recorded when it is in a block', async () => {
  values.set(KEY, [refused]);
  await chain.reconcilePending(async () => fakeNode(120).api);
  let [entry] = values.get(KEY);
  assert.deepEqual([entry.status, entry.error, entry.lastCheckedNumber], ['dropped', 'refused', 120], 'not found yet: shown as before');
  await chain.reconcilePending(async () => fakeNode(130, { 125: ['0xrefused'] }).api);
  [entry] = values.get(KEY);
  assert.deepEqual([entry.status, entry.error, entry.blockHash, entry.fee], ['finalized', undefined, '0xblock125', '77']);
});

test('the lookup of a refused payment ends with its lifetime, and pending payments come first', async () => {
  values.set(KEY, [refused, { ...refused, hash: '0xpending', status: 'pending', error: undefined, timestamp: 1 }]);
  const node = fakeNode(500, { 101: ['0xpending'] });
  await chain.reconcilePending(async () => node.api);
  assert.deepEqual(node.read.slice(0, 3), [100, 101, 100]);
  assert.equal(node.read.at(-1), 164);
  assert.deepEqual(values.get(KEY).map(({ status }) => status), ['dropped', 'finalized']);
  await chain.reconcilePending(async () => assert.fail('nothing is left to look up'));
});
