import test, { after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { build } from 'esbuild';
import { TypeRegistry, Metadata, expandMetadata } from '@polkadot/types';
import { bnToU8a, compactToU8a, u8aConcat, u8aToHex } from '@polkadot/util';
import { blake2AsHex } from '@polkadot/util-crypto';

// A payment in the same block as a runtime upgrade: polkadot.js may be unable to read the events of that block over the
// open connection. Everything of the wallet runs as it is, with real calls and events of the Main Net metadata; only
// @polkadot/api is replaced, so every connection the wallet opens is one of the scripted ones below.
const require = createRequire(import.meta.url);
const values = new Map();
globalThis.localStorage = {
  getItem: (key) => (values.has(key) ? values.get(key) : null),
  setItem: (key, value) => { values.set(key, String(value)); },
  removeItem: (key) => { values.delete(key); }
};
require(`${process.env.MFC_TEST_BUILD}/chrome-shim.cjs`).installWebChrome();
globalThis.fetch = async () => { throw new Error('No network in tests'); };

const GENESIS = '0x1a468127d7396489006914e0b82cbf7638f0447b044b41e0b64a456e1be2be7e';
const outfile = join(process.env.MFC_TEST_BUILD, 'upgrade-block-mainnet.cjs');
await build({
  stdin: {
    resolveDir: resolve('.'), loader: 'ts',
    contents: `export { getHistory, previewTransfer, reconcilePending, transfer } from './src/background/chain';
      export { getAssetHistory, previewAssetOperation, submitAssetOperation } from './src/background/assets';
      export { multisend, previewMultisend } from './src/background/multisend';
      export { previewSignature, submitSignature } from './src/background/signature';
      export { hasPendingTransaction } from './src/background/transaction-lock';
      export { createVault, lockVault, unlockVault } from './src/background/vault';
      export { importPrivateKey } from './src/background/accounts';
      export { encodeAddress } from './src/lib/mfc-address.js';
      export { TREASURY_ACCOUNT } from './src/shared/network';`
  },
  outfile, bundle: true, platform: 'node', format: 'cjs', target: ['node20'], logLevel: 'error',
  define: { 'process.env.MFCOIN_NETWORK': '"mainnet"', 'process.env.MFCOIN_GENESIS_HASH': JSON.stringify(GENESIS), 'process.env.MFCOIN_RPC_URL': '"ws://127.0.0.1:1"', 'process.env.MFCOIN_FINALITY_TIMEOUT_MS': '"2000"', 'process.env.MFCOIN_LOCK_TIMEOUT_MS': '"600000"' },
  plugins: [{
    name: 'scripted-connections',
    setup(b) {
      b.onResolve({ filter: /^@polkadot\/api$/ }, () => ({ path: 'api', namespace: 'scripted' }));
      b.onLoad({ filter: /.*/, namespace: 'scripted' }, () => ({ loader: 'js', contents: `
        export class WsProvider { async disconnect() {} }
        export const ApiPromise = { create: async () => globalThis.__connect() };` }));
    }
  }]
});
const wallet = require(outfile);

const registry = new TypeRegistry();
const metadata = new Metadata(registry, `0x${gunzipSync(readFileSync(new URL('./fixtures/mainnet-125-metadata.scale.gz', import.meta.url))).toString('hex')}`);
registry.setMetadata(metadata);
const chain = expandMetadata(registry, metadata);

const hex = (value) => ({ toHex: () => value });
const number = (value) => ({ toNumber: () => value, toString: () => String(value) });
const RECIPIENT = `0x${'33'.repeat(32)}`;
const BLOCK = `0x${'cd'.repeat(32)}`;
const HEIGHT = 105;
const FEE = 1_234_567n;
const AMOUNT = 1_000_000_000_000n;

/** A real event of the metadata: pallet and variant index, then the encoded fields. */
function event(section, method, ...fields) {
  const pallet = metadata.asLatest.pallets.find(({ name }) => name.toString().toLowerCase() === section.toLowerCase());
  const variant = metadata.registry.lookup.getSiType(pallet.events.unwrap().type).def.asVariant.variants.find(({ name }) => name.toString() === method);
  return { event: registry.createType('Event', u8aConcat(new Uint8Array([pallet.index.toNumber(), variant.index.toNumber()]), ...fields)) };
}
const u128 = (value) => bnToU8a(value, { bitLength: 128, isLe: true });
const u32 = (value) => bnToU8a(value, { bitLength: 32, isLe: true });
const info = u8aConcat(compactToU8a(1), compactToU8a(1), [0, 0]);
let account;
const feePaid = () => event('TransactionPayment', 'TransactionFeePaid', account.accountId, u128(FEE), u128(0n));
const success = () => [feePaid(), event('System', 'ExtrinsicSuccess', info)];
const BAD_ORIGIN = 2;
const failure = () => [feePaid(), event('System', 'ExtrinsicFailed', new Uint8Array([BAD_ORIGIN]), info)];

/** What the scripted node does; `listen`: events of the finalized block as the open connection sees them, `block`: as a new one does. */
let node;
let signatures = 0;
beforeEach(() => {
  node = { sent: [], opened: 0, closed: 0, listen: undefined, block: undefined, newHolder: false };
  if (account) return wallet.unlockVault(PASSWORD);
});

const dress = (call) => ({
  encodedLength: call.encodedLength,
  paymentInfo: async () => ({ partialFee: 2_000_000n, weight: { refTime: 1n } }),
  signAsync: async () => {
    const bytes = u8aToHex(u8aConcat(call.toU8a(), u32(signatures += 1)));
    return { hash: hex(blake2AsHex(bytes)), send: async (listener) => {
      node.sent.push(bytes);
      const seen = node.listen(call);
      const status = { asFinalized: hex(BLOCK) };
      const failed = seen.events?.find(({ event: { method } }) => method === 'ExtrinsicFailed');
      setImmediate(() => listener({ isFinalized: true, status, events: [], dispatchError: failed?.event.data[0], ...seen }));
      return () => {};
    } };
  }
});
const some = (value) => ({ isSome: true, isNone: false, unwrap: () => value });
const none = { isSome: false, isNone: true };
const accountInfo = () => ({ data: { free: 90n * AMOUNT, frozen: number(0), reserved: 0n }, providers: number(node.newHolder ? 0 : 1) });
const holding = (who) => (who === account.accountId ? some({ balance: 90n * AMOUNT, status: 'Liquid' }) : none);

/** One connection. The first is the wallet's shared one; every later one is opened to read a block. */
globalThis.__connect = async () => {
  node.opened += 1;
  if (node.opened > 1 && node.refuse) throw new Error('refused');
  const fresh = node.opened > 1;
  return {
    genesisHash: hex(GENESIS), registry, events: chain.events, isConnected: true, on() {},
    disconnect: async () => { if (fresh) node.closed += 1; },
    consts: { balances: { existentialDeposit: 1_000_000_000n }, assets: { assetAccountDeposit: 1_000n } },
    tx: new Proxy({}, { get: (_, section) => new Proxy({}, { get: (__, method) => (section === 'utility'
      ? (calls) => dress(chain.tx.utility[method](calls.map((item) => item.call ?? item)))
      : (...args) => { const call = chain.tx[section][method](...args); return Object.assign(dress(call), { call }); }) }) }),
    query: {
      system: { account: Object.assign(async () => accountInfo(), { multi: async (ids) => ids.map(accountInfo) }) },
      mfcRewards: { treasuryAccount: async () => hex(wallet.TREASURY_ACCOUNT) },
      assets: {
        nextAssetId: async () => none,
        asset: async () => some({ owner: hex(account.accountId), issuer: hex(account.accountId), admin: hex(account.accountId), freezer: hex(account.accountId), status: 'Live', supply: AMOUNT, isSufficient: { isTrue: false }, minBalance: 1n }),
        metadata: async () => ({ name: { toUtf8: () => 'Token' }, symbol: { toUtf8: () => 'TKN' }, decimals: number(6) }),
        account: async (_id, who) => holding(who)
      }
    },
    at: async () => {
      assert.ok(fresh, 'the result is not read again over the connection that could not read it');
      return { registry, events: chain.events, query: { system: { events: async () => {
        const own = node.block();
        return own.map((record) => ({ ...record, phase: { isApplyExtrinsic: true, asApplyExtrinsic: 1 } }));
      } } } };
    },
    rpc: { chain: {
      getBlockHash: async (at) => hex(at === 0 ? GENESIS : BLOCK),
      getFinalizedHead: async () => hex(BLOCK),
      getHeader: async () => ({ hash: hex(BLOCK), number: number(HEIGHT) }),
      getBlock: { raw: async () => ({ block: { header: { number: `0x${HEIGHT.toString(16)}` }, extrinsics: ['0x280400', node.sent.at(-1)] } }) }
    } }
  };
};
after(() => wallet.lockVault());
const PASSWORD = 'correct horse battery staple';

const history = async () => (await wallet.getHistory(account.accountId)).balanceEvents;
const assetHistory = async () => (await wallet.getAssetHistory(account.accountId)).assetEvents;
const document = () => ({ kind: 'document', address: account.address, certificate: crypto.randomUUID(), sha256: 'ab'.repeat(32) });
const signature = (make) => async () => {
  const request = make();
  return wallet.submitSignature(request, (await wallet.previewSignature(request)).fee);
};
const transferred = () => event('Assets', 'Transferred', u32(7), account.accountId, RECIPIENT, u128(1_000_000n));
const paths = {
  'native transfer': { entries: history, send: async () => {
    const to = wallet.encodeAddress('mfcx', RECIPIENT);
    const preview = await wallet.previewTransfer(account.accountId, to, '1');
    return wallet.transfer(account.id, to, '1', preview.fee, preview);
  } },
  'token transfer': { entries: assetHistory, send: async () => {
    const input = { operation: 'transfer', assetId: '7', amount: '1', recipient: wallet.encodeAddress('mfcx', RECIPIENT) };
    const preview = await wallet.previewAssetOperation(account.accountId, input);
    return wallet.submitAssetOperation(account.id, input, preview.fee, preview);
  } },
  'batch': { entries: history, own: () => [event('Balances', 'Transfer', account.accountId, RECIPIENT, u128(AMOUNT)), event('Utility', 'ItemCompleted')], send: async () => {
    const input = { assetId: null, rows: [{ address: wallet.encodeAddress('mfcx', RECIPIENT), amount: '1' }] };
    const preview = await wallet.previewMultisend(account.accountId, input);
    return wallet.multisend(account.id, input, preview.fee, preview);
  } },
  'document signature': { entries: history, noRow: true, send: signature(document) },
  'certificate request': { entries: history, noRow: true, send: signature(() => ({ kind: 'certificate', address: account.address, certificate: crypto.randomUUID() })) }
};
const MISSING = {
  'internalError': () => ({ internalError: new Error('Unable to decode') }),
  'no result event': () => ({ events: [feePaid()] })
};
/** Reads the history (which starts a reconciliation) until the newest entry has the status, or for a while. */
async function settles(entries, status) {
  for (let i = 0; i < 100; i += 1) {
    const [entry] = await entries();
    if (entry.status === status) return entry;
    await new Promise((next) => setTimeout(next, 10));
  }
  return (await entries())[0];
}
/** One more complete try over a new connection. */
async function rereads(entries) {
  const before = node.closed;
  for (let i = 0; i < 100 && node.closed === before; i += 1) { await entries(); await new Promise((next) => setTimeout(next, 10)); }
  assert.ok(node.closed > before, 'the block was read again');
}

test('setup', async () => {
  await wallet.createVault(PASSWORD);
  account = (await wallet.importPrivateKey('Test', `0x${'11'.repeat(32)}`)).accounts.find(({ name }) => name === 'Test');
  node.listen = () => ({ events: success() });
  await paths['native transfer'].send(); // opens the shared connection
});
beforeEach(() => { if (account) node.opened = 1; });

for (const [name, { send, entries, own = () => [], noRow }] of Object.entries(paths)) {
  test(`${name}: a real success is final without another connection`, async () => {
    node.listen = () => ({ events: [...own(), ...success()] });
    const result = await send();
    assert.deepEqual([result.status, result.blockHash, result.error, node.opened], ['finalized', BLOCK, undefined, 1]);
    if (!noRow) assert.equal((await entries())[0].status, 'finalized');
    if (name === 'batch') assert.deepEqual(result.rowStatus, ['paid']);
  });

  test(`${name}: a real dispatch error is failed once another connection reads it too`, async () => {
    node.listen = () => ({ events: failure() });
    node.block = failure;
    const result = await send();
    assert.deepEqual([result.status, result.blockHash, result.error, node.opened], ['failed', BLOCK, 'BadOrigin', 2]);
    if (!noRow) assert.equal((await entries())[0].status, 'failed');
    if (name === 'batch') assert.deepEqual(result.rowStatus, ['notPaid']);
  });

  for (const [what, seen] of Object.entries(MISSING)) {
    test(`${name}: ${what}, the block read over a new connection decides`, async () => {
      node.listen = seen;
      node.block = () => [...own(), ...success()];
      const paid = await send();
      assert.deepEqual([paid.status, paid.blockHash, paid.error, node.opened, node.closed], ['finalized', BLOCK, undefined, 2, 1]);
      if (!noRow) assert.deepEqual([(await entries())[0].status, (await entries())[0].fee], ['finalized', String(FEE)]);
      if (name === 'batch') assert.deepEqual([paid.rowStatus, paid.itemsCompleted], [['paid'], 1]);
      node.block = failure;
      const failed = await send();
      assert.deepEqual([failed.status, failed.error], ['failed', 'BadOrigin']);
    });

    test(`${name}: ${what} and nothing readable stays pending, holds the account and is settled later`, async () => {
      node.listen = seen;
      node.block = () => { throw new Error('Unable to decode'); };
      const result = await send();
      assert.deepEqual([result.status, result.blockHash, result.error], ['pending', null, undefined]);
      const sent = node.sent.length;
      const held = async () => {
        assert.equal((await entries())[0].status, 'pending');
        assert.equal(await wallet.hasPendingTransaction(account.id, account.accountId), true);
        for (const other of Object.values(paths)) await assert.rejects(other.send(), /already pending/);
        assert.equal(node.sent.length, sent, 'nothing else was signed or sent');
      };
      await held();
      node.block = () => []; // decoded, but still without a result
      await rereads(entries);
      await held();
      node.refuse = true;
      await entries();
      await held();
      node.refuse = false;
      node.block = () => [...own(), ...success()];
      const entry = await settles(entries, 'finalized');
      assert.deepEqual([entry.status, entry.blockHash, entry.fee], ['finalized', BLOCK, String(FEE)]);
      assert.equal(await wallet.hasPendingTransaction(account.id, account.accountId), false);
      assert.equal(node.opened > node.closed + 1, true, 'the refused connection never opened');
    });
  }

  test(`${name}: a failure found later is shown as failed`, async () => {
    node.listen = MISSING.internalError;
    node.block = () => [];
    assert.equal((await send()).status, 'pending');
    node.block = failure;
    assert.equal((await settles(entries, 'failed')).error, 'BadOrigin');
    assert.equal(await wallet.hasPendingTransaction(account.id, account.accountId), false);
  });
}

test('token transfer to a new holder: an unread first step is not taken for the transfer', async () => {
  node.newHolder = true;
  node.listen = MISSING.internalError;
  node.block = () => [];
  const { send, entries } = paths['token transfer'];
  assert.equal((await send()).status, 'pending');
  assert.equal(node.sent.length, 1, 'the transfer waits for the first step');
  node.block = success;
  assert.equal((await settles(entries, 'dropped')).status, 'dropped');
  // Read at once, the first step lets the transfer follow in the same approval.
  node.sent = [];
  const again = await send();
  assert.deepEqual([again.status, node.sent.length], ['finalized', 2]);
});

// The Explorer as it answers: the newest row first. A failed transaction has only the row of its fee there.
const rowsOf = (hash, { paid = false, id = 900, blockHash = BLOCK, amount = AMOUNT, at = Date.now() } = {}) => {
  const row = (number, kind, toAccount, value) => ({ id: String(number), blockNumber: HEIGHT, blockHash, extrinsicHash: hash, kind, fromAccount: account.accountId, toAccount, amount: String(value), fee: String(FEE), timestamp: new Date(at).toISOString() });
  return [...(paid ? [row(id + 1, 'transfer', RECIPIENT, amount)] : []), row(id, 'withdraw', null, FEE)];
};
const OTHER_ROW = () => ({ ...rowsOf(`0x${'ee'.repeat(32)}`, { id: 10, at: 1_700_000_000_000 })[0] });
/** One page of the Explorer; without `direction` the first one. */
async function explorerPage(rows, direction, { hasOlder = false, assets = false } = {}) {
  const offline = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: true, json: async () => ({ [assets ? 'assetEvents' : 'balanceEvents']: rows, nextCursor: '1', previousCursor: '9', hasOlder, hasNewer: false }) });
  try {
    return assets ? (await wallet.getAssetHistory(account.accountId)).assetEvents : (await wallet.getHistory(account.accountId, direction, direction && '1')).balanceEvents;
  } finally {
    globalThis.fetch = offline;
  }
}
const withHash = (entries, hash) => entries.filter((entry) => entry.hash === hash).map(({ status, kind, fee, error }) => [status, kind, fee, error]);

for (const name of ['native transfer', 'batch', 'document signature']) {
  test(`${name}: a failure stays in the history when the Explorer has the row of its fee, and the fee is there once`, async () => {
    node.listen = () => ({ events: failure() });
    node.block = failure;
    const sent = await paths[name].send();
    const hash = sent.hash ?? sent.extrinsicHash;
    const kind = { 'native transfer': undefined, batch: 'multisend', 'document signature': 'withdraw' }[name];
    const own = ['failed', kind, String(FEE), 'BadOrigin'];
    for (const direction of [undefined, 'before', 'after']) {
      const shown = withHash(await explorerPage([...rowsOf(hash), OTHER_ROW()], direction), hash);
      assert.deepEqual(shown, [own], String(direction));
    }
    // The fee is on an older page: the failure is there, not on this one as well.
    const old = { ...OTHER_ROW(), timestamp: new Date(Date.now() + 1000).toISOString() };
    assert.deepEqual(withHash(await explorerPage([old], undefined, { hasOlder: true }), hash), []);
    assert.deepEqual(withHash(await explorerPage([old]), hash).map(([status, , , error]) => [status, error]), [['failed', 'BadOrigin']], 'the last page: nothing else shows it');
  });
}

test('native transfer: a pending payment is settled by its own movement, not by the row of a fee', async () => {
  node.listen = MISSING.internalError;
  node.block = () => [];
  const { hash } = await paths['native transfer'].send();
  const statuses = async (rows) => withHash(await explorerPage(rows), hash).map(([status, kind]) => `${status} ${kind ?? 'transfer'}`).sort();
  assert.deepEqual(await statuses(rowsOf(hash)), ['finalized withdraw', 'pending transfer']);
  const [transfer, fee] = rowsOf(hash, { paid: true });
  assert.deepEqual(await statuses([{ ...transfer, toAccount: `0x${'44'.repeat(32)}` }, fee]), ['finalized transfer', 'finalized withdraw', 'pending transfer'], 'to somebody else');
  assert.deepEqual(await statuses([transfer, fee]), ['finalized transfer', 'finalized withdraw']);
  node.block = failure;
  await settles(history, 'failed');
  // The movement cannot turn a final failure around either.
  assert.deepEqual(await statuses(rowsOf(hash)), ['failed transfer']);
});

test('the same signed transaction in two blocks: the failure and the payment are both there, each with its own fee', async () => {
  node.listen = () => ({ events: failure() });
  node.block = failure;
  const { hash } = await paths['native transfer'].send();
  const later = rowsOf(hash, { paid: true, id: 950, blockHash: `0x${'ce'.repeat(32)}` });
  assert.deepEqual(withHash(await explorerPage([...later, ...rowsOf(hash)]), hash).map(([status, kind]) => [status, kind]), [['finalized', 'transfer'], ['finalized', 'withdraw'], ['failed', undefined]]);
});

/** What the history shows for one stored entry of this device: [kind, status, fee] of the rows with its hash. */
async function shownFor(entry, rows, direction, options) {
  const key = [...values.keys()].find((name) => /^(?!.*asset).*history/i.test(name));
  values.set(key, JSON.stringify([entry]));
  return withHash(await explorerPage(rows, direction, options), entry.hash).map(([status, kind, fee]) => [kind, status, fee]);
}
const stored = (change) => ({ sender: account.accountId, recipient: RECIPIENT, amount: '5', fee: '1', hash: `0x${'e2'.repeat(32)}`, blockHash: BLOCK, status: 'finalized', timestamp: Date.now(), ...change });

test('a payment to the own address and a token batch have no movement of MFC: their entry takes the place of the fee', async () => {
  const batch = { kind: 'multisend', recipient: null, recipients: 2, assetId: 7, assetAmount: '9', amount: '0' };
  for (const change of [{ recipient: account.accountId }, batch]) {
    const entry = stored(change);
    const own = [entry.kind, 'finalized', String(FEE)];
    for (const direction of [undefined, 'before']) assert.deepEqual(await shownFor(entry, [...rowsOf(entry.hash), OTHER_ROW()], direction), [own]);
    const old = { ...OTHER_ROW(), timestamp: new Date(Date.now() + 1000).toISOString() };
    assert.deepEqual(await shownFor(entry, [old], undefined, { hasOlder: true }), [], 'it is on the older page');
    assert.equal((await shownFor({ ...entry, status: 'pending', blockHash: null, firstBlock: HEIGHT, expiresAfter: HEIGHT + 63, lastCheckedNumber: HEIGHT + 63 }, rowsOf(entry.hash))).length, 2, 'an open one waits for the block');
  }
  // Any other payment keeps the rows of the Explorer: its movement may be on the next page.
  for (const change of [{}, { kind: 'multisend', recipient: null }]) {
    assert.deepEqual(await shownFor(stored(change), rowsOf(stored().hash)), [['withdraw', 'finalized', String(FEE)]]);
    assert.deepEqual(await shownFor(stored(change), rowsOf(stored().hash, { paid: true })), [['transfer', 'finalized', String(FEE)], ['withdraw', 'finalized', String(FEE)]]);
  }
});

test('an entry an old version wrongly called failed: the payment in the same block is shown alone', async () => {
  const paid = [['transfer', 'finalized', String(FEE)], ['withdraw', 'finalized', String(FEE)]];
  for (const change of [{}, { kind: 'multisend', recipient: null }]) {
    const entry = stored({ status: 'failed', error: 'x', ...change });
    assert.deepEqual(await shownFor(entry, rowsOf(entry.hash, { paid: true })), paid);
    // In another block it is another run of the same transaction.
    assert.equal((await shownFor(entry, rowsOf(entry.hash, { paid: true, blockHash: `0x${'ce'.repeat(32)}` }))).filter(([, status]) => status === 'failed').length, 1);
  }
});

test('a token whose details failed in the second transaction: the history keeps the failure beside the created token', async () => {
  const entry = { id: 'x1', walletId: account.id, accountId: account.accountId, operation: 'create', stage: 'metadata', assetId: 12, amount: '0', name: 'T', symbol: 'T', decimals: 6, fee: '1', maxFee: '1', hash: `0x${'a2'.repeat(32)}`, createHash: `0x${'a1'.repeat(32)}`, blockHash: BLOCK, status: 'failed', error: 'BadOrigin', timestamp: 1 };
  const key = [...values.keys()].find((name) => /asset.*history/i.test(name));
  values.set(key, JSON.stringify([entry]));
  const created = { id: '5', assetId: 12, blockNumber: HEIGHT, blockHash: BLOCK, extrinsicHash: entry.createHash, kind: 'created', fromAccount: account.accountId, toAccount: account.accountId, amount: null, fee: '1', assetName: 'T', assetSymbol: 'T', assetDecimals: 6, timestamp: new Date().toISOString() };
  const shown = await explorerPage([created], undefined, { assets: true });
  assert.deepEqual(shown.map(({ kind, status }) => [kind, status]), [['created', 'finalized'], [undefined, 'failed']]);
  // Called failed by an old version, but the Explorer has the event of this very transaction.
  values.set(key, JSON.stringify([{ ...entry, operation: 'transfer', stage: 'operation', createHash: undefined }]));
  const moved = { ...created, extrinsicHash: entry.hash, kind: 'transfer', amount: '5' };
  assert.deepEqual((await explorerPage([moved], undefined, { assets: true })).map(({ kind, status }) => [kind, status]), [['transfer', 'finalized']]);
});
