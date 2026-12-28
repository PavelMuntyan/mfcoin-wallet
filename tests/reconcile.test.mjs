import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { blake2AsHex } from '@polkadot/util-crypto';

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

const PAID = [{ kind: 'success' }, { kind: 'fee', data: ['who', 77n] }];
const is = (wanted) => ({ is: ({ kind }) => kind === wanted });
const events = { system: { ExtrinsicSuccess: is('success'), ExtrinsicFailed: is('failed') }, transactionPayment: { TransactionFeePaid: is('fee') } };

/**
 * A node with the given finalized height and transactions (their bytes) by block number; it counts the blocks that were read.
 * The shared connection only finds the transaction; `own` are the events a new connection reads for it.
 */
function fakeNode(finalized, included = {}, own = PAID) {
  const read = [];
  const node = { read, opened: 0, closed: 0, own, fresh: async () => { node.opened += 1; return { ...node.api, at, disconnect: async () => { node.closed += 1; } }; } };
  const at = async () => ({ events, query: { system: { events: async () => {
    if (node.own instanceof Error) throw node.own;
    return node.own.map((event) => ({ phase: { isApplyExtrinsic: true, asApplyExtrinsic: 0 }, event }));
  } } } });
  return Object.assign(node, { api: {
    rpc: { chain: {
      getFinalizedHead: async () => 'finalized',
      getHeader: async () => ({ number: { toNumber: () => finalized } }),
      getBlockHash: async (number) => ({ number, toHex: () => `0xblock${number}` }),
      getBlock: { raw: async (hash) => { const number = Number(hash.slice('0xblock'.length)); read.push(number); return { block: { header: { number: `0x${number.toString(16)}` }, extrinsics: included[number] || [] } }; } }
    } },
    at: async () => assert.fail('the result is not read over the shared connection')
  } });
}
const REFUSED = '0x280401';
const PENDING = '0x280402';
const refused = { sender: '0xaa', recipient: '0xbb', amount: '5', fee: '1', hash: blake2AsHex(REFUSED), blockHash: null, status: 'dropped', error: 'refused', timestamp: 2, expiresAfter: 164, lastCheckedNumber: 99 };

test('a payment one node refused is still looked up, and recorded when it is in a block', async () => {
  values.set(KEY, [refused]);
  const early = fakeNode(120);
  await chain.reconcilePending(async () => early.api, early.fresh);
  let [entry] = values.get(KEY);
  assert.deepEqual([entry.status, entry.error, entry.lastCheckedNumber], ['dropped', 'refused', 120], 'not found yet: shown as before');
  const later = fakeNode(130, { 125: [REFUSED] });
  await chain.reconcilePending(async () => later.api, later.fresh);
  [entry] = values.get(KEY);
  assert.deepEqual([entry.status, entry.error, entry.blockHash, entry.fee], ['finalized', undefined, '0xblock125', '77']);
});

test('the lookup of a refused payment ends with its lifetime, and pending payments come first', async () => {
  values.set(KEY, [refused, { ...refused, hash: blake2AsHex(PENDING), status: 'pending', error: undefined, timestamp: 1 }]);
  const node = fakeNode(500, { 101: [PENDING] });
  await chain.reconcilePending(async () => node.api, node.fresh);
  // 101 is read again over the new connection.
  assert.deepEqual(node.read.slice(0, 4), [100, 101, 101, 100]);
  assert.equal(node.read.at(-1), 164);
  assert.deepEqual(values.get(KEY).map(({ status }) => status), ['dropped', 'finalized']);
  await chain.reconcilePending(async () => assert.fail('nothing is left to look up'));
});

const waiting = { ...refused, hash: blake2AsHex(PENDING), status: 'pending', error: undefined };
const UNREAD = [['no events', []], ['only a fee event', [{ kind: 'fee', data: ['who', 77n] }]], ['a decoding error', new Error('Unable to decode')]];

for (const [name, own] of UNREAD) test(`a transaction found in a final block with ${name} stays pending until its result can be read`, async () => {
  values.set(KEY, [waiting]);
  // Long after its lifetime: it is in a block, so it is not dropped either.
  const node = fakeNode(500, { 125: [PENDING] }, own);
  for (let i = 1; i <= 2; i += 1) {
    await chain.reconcilePending(async () => node.api, node.fresh);
    assert.deepEqual([values.get(KEY)[0].status, values.get(KEY)[0].error, node.opened, node.closed], ['pending', undefined, i, i]);
  }
  node.own = PAID;
  await chain.reconcilePending(async () => node.api, node.fresh);
  assert.deepEqual([values.get(KEY)[0].status, values.get(KEY)[0].fee, node.opened, node.closed], ['finalized', '77', 3, 3]);
});

test('a failure in the block is recorded as failed', async () => {
  values.set(KEY, [waiting]);
  const node = fakeNode(130, { 125: [PENDING] }, [{ kind: 'failed', data: [{ isModule: false, toString: () => 'BadOrigin' }] }]);
  await chain.reconcilePending(async () => node.api, node.fresh, node.fresh);
  assert.deepEqual([values.get(KEY)[0].status, values.get(KEY)[0].error], ['failed', 'BadOrigin']);
});

test('one transaction that cannot be read does not hold up the others', async () => {
  values.set(KEY, [{ ...waiting, hash: `0x${'99'.repeat(32)}`, blockHash: '0xblock110' }, waiting]);
  const node = fakeNode(130, { 125: [PENDING] });
  await chain.reconcilePending(async () => node.api, node.fresh);
  assert.deepEqual(values.get(KEY).map(({ status }) => status), ['pending', 'finalized']);
});
