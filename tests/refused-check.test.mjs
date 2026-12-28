import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { build } from 'esbuild';
import { TypeRegistry, Metadata, expandMetadata } from '@polkadot/types';
import { bnToU8a, compactToU8a, u8aConcat, u8aToHex } from '@polkadot/util';
import { blake2AsHex } from '@polkadot/util-crypto';

// A transaction that a node refused, through the real wallet code: held while the blocks are checked, "not included" only
// after a second node was read too. Only @polkadot/api is replaced: every connection goes to one of the scripted nodes.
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
const ONE = 'ws://127.0.0.1:1';
const TWO = 'ws://127.0.0.1:2';
const THREE = 'ws://127.0.0.1:3';
async function load(name, endpoints) {
  const outfile = join(process.env.MFC_TEST_BUILD, `refused-${name}.cjs`);
  await build({
    stdin: { resolveDir: resolve('.'), loader: 'ts', contents: `
      export { deleteHistoryForAccount, getHistory, previewTransfer, reconcilePending, transfer } from './src/background/chain';
      export { previewAssetOperation, reconcilePendingAssets, submitAssetOperation } from './src/background/assets';
      export { multisend, previewMultisend } from './src/background/multisend';
      export { previewSignature, submitSignature } from './src/background/signature';
      export { previewDigitalAssets, submitDigitalAssets } from './src/background/digital-assets';
      export { closeCheck, getChecks } from './src/background/checks';
      export { hasPendingTransaction } from './src/background/transaction-lock';
      export { createVault, lockVault, unlockVault } from './src/background/vault';
      export { addWatchOnly, importPrivateKey, removeAccount } from './src/background/accounts';
      export { encodeAddress } from './src/lib/mfc-address.js';
      export { TREASURY_ACCOUNT } from './src/shared/network';` },
    outfile, bundle: true, platform: 'node', format: 'cjs', target: ['node20'], logLevel: 'error',
    define: { 'process.env.MFCOIN_NETWORK': '"mainnet"', 'process.env.MFCOIN_GENESIS_HASH': JSON.stringify(GENESIS), 'process.env.MFCOIN_RPC_URL': JSON.stringify(endpoints), 'process.env.MFCOIN_FINALITY_TIMEOUT_MS': '"100"', 'process.env.MFCOIN_LOCK_TIMEOUT_MS': '"600000"' },
    plugins: [{ name: 'scripted-nodes', setup(b) {
      b.onResolve({ filter: /^@polkadot\/api$/ }, () => ({ path: 'api', namespace: 'scripted' }));
      b.onLoad({ filter: /.*/, namespace: 'scripted' }, () => ({ loader: 'js', contents: `
        export class WsProvider { constructor(endpoint) { this.endpoint = endpoint; } async disconnect() {} }
        export const ApiPromise = { create: async ({ provider }) => globalThis.__connect(provider.endpoint) };` }));
    } }]
  });
  return require(outfile);
}

const registry = new TypeRegistry();
const metadata = new Metadata(registry, `0x${gunzipSync(readFileSync(new URL('./fixtures/mainnet-125-metadata.scale.gz', import.meta.url))).toString('hex')}`);
registry.setMetadata(metadata);
const decorated = expandMetadata(registry, metadata);
const hex = (value) => ({ toHex: () => value });
const number = (value) => ({ toNumber: () => value, toString: () => String(value) });
const u128 = (value) => bnToU8a(value, { bitLength: 128, isLe: true });
const u32 = (value) => bnToU8a(value, { bitLength: 32, isLe: true });
const RECIPIENT = `0x${'33'.repeat(32)}`;
const UNIT = 1_000_000_000_000n;
const REFUSAL = '1010: Invalid Transaction: Transaction is outdated';
const START = 100; // the last final block when the wallet signs: the era starts there
const LAST = START + 63;

let wallet, account, nodes, sent, submit, newHolder, signOnce, signatures = 0;
const info = u8aConcat(compactToU8a(1), compactToU8a(1), [0, 0]);
function event(section, method, ...fields) {
  const pallet = metadata.asLatest.pallets.find(({ name }) => name.toString().toLowerCase() === section.toLowerCase());
  const variant = metadata.registry.lookup.getSiType(pallet.events.unwrap().type).def.asVariant.variants.find(({ name }) => name.toString() === method);
  return registry.createType('Event', u8aConcat(new Uint8Array([pallet.index.toNumber(), variant.index.toNumber()]), ...fields));
}
const success = () => event('System', 'ExtrinsicSuccess', info);
const failure = () => event('System', 'ExtrinsicFailed', new Uint8Array([2]), info);
const paidRow = () => event('Balances', 'Transfer', account.accountId, RECIPIENT, u128(UNIT));

const freshNode = () => ({ up: true, final: START, included: {}, events: [], read: [], opened: 0 });
function height(final) { for (const node of Object.values(nodes)) node.final = final; }
/** Puts the last sent transaction into a block of a node. */
function include(endpoint, block, events, bytes = sent.at(-1)) { Object.assign(nodes[endpoint], { included: { [block]: [bytes] }, events }); }

const dress = (call) => ({
  encodedLength: call.encodedLength,
  paymentInfo: async () => ({ partialFee: 2_000_000n, weight: { refTime: 1n } }),
  signAsync: async () => {
    if (signOnce && sent.length) throw new Error('No key');
    const bytes = u8aToHex(u8aConcat(call.toU8a(), u32(signatures += 1)));
    return { hash: hex(blake2AsHex(bytes)), era: registry.createType('ExtrinsicEra', { current: START, period: 64 }), send: async (listener) => { sent.push(bytes); return submit(listener, call) ?? (() => {}); } };
  }
});
const some = (value) => ({ isSome: true, isNone: false, unwrap: () => value });
const none = { isSome: false, isNone: true };
const accountInfo = () => ({ data: { free: 90n * UNIT, frozen: number(0), reserved: 0n }, providers: number(newHolder ? 0 : 1) });

globalThis.__connect = async (endpoint) => {
  const node = nodes[endpoint];
  if (!node.up) throw new Error('refused');
  node.opened += 1;
  const own = hex(account?.accountId);
  const online = () => { if (!node.up) throw new Error('disconnected'); };
  return {
    genesisHash: hex(GENESIS), registry, events: decorated.events, get isConnected() { return node.up; }, on() {}, disconnect: async () => {},
    consts: { balances: { existentialDeposit: 1_000_000_000n }, assets: { assetAccountDeposit: 1_000n } },
    tx: new Proxy({}, { get: (_, section) => new Proxy({}, { get: (__, method) => (section === 'utility'
      ? (calls) => dress(decorated.tx.utility[method](calls.map((item) => item.call ?? item)))
      : (...args) => { const call = decorated.tx[section][method](...args); return Object.assign(dress(call), { call }); }) }) }),
    query: {
      system: { account: Object.assign(async () => accountInfo(), { multi: async (ids) => ids.map(accountInfo) }) },
      mfcRewards: { treasuryAccount: async () => hex(wallet.TREASURY_ACCOUNT) },
      assets: {
        nextAssetId: async () => none,
        asset: async () => some({ owner: own, issuer: own, admin: own, freezer: own, status: 'Live', supply: UNIT, isSufficient: { isTrue: false }, minBalance: 1n }),
        metadata: async () => ({ name: { toUtf8: () => 'Token' }, symbol: { toUtf8: () => 'TKN' }, decimals: number(6) }),
        account: async (_id, who) => (who === account.accountId ? some({ balance: 90n * UNIT, status: 'Liquid' }) : none)
      }
    },
    at: async () => ({ registry, events: decorated.events, query: { system: { events: async () => node.events.map((value) => ({ event: value, phase: { isApplyExtrinsic: true, asApplyExtrinsic: 0 } })) } } }),
    rpc: { chain: {
      getBlockHash: async (at) => { online(); return hex(at === 0 ? GENESIS : `0xblock${at ?? node.final}`); },
      getFinalizedHead: async () => { online(); return hex(`0xblock${node.final}`); },
      // As polkadot.js: the hash is computed from the header that came, so a header with another number has another hash.
      getHeader: async (hash = `0xblock${node.final}`) => {
        const at = Number(String(hash?.toHex?.() ?? hash).slice(7)) - (node.shift || 0);
        return { hash: hex(`0xblock${at}`), number: number(at) };
      },
      getBlock: { raw: async (hash) => {
        online();
        const at = Number(hash.slice(7));
        node.read.push(at);
        return { block: { header: { number: `0x${at.toString(16)}` }, extrinsics: node.included[at] || [] } };
      } }
    } }
  };
};

const PASSWORD = 'correct horse battery staple';
const KEYS = ['mfcoin.history.v1.mainnet', 'mfcoin.assets.history.v1.mainnet'];
const to = () => wallet.encodeAddress('mfcx', RECIPIENT);
const refuse = (message = REFUSAL) => () => { throw new Error(message); };
const checks = () => wallet.getChecks(account.accountId);
const held = () => wallet.hasPendingTransaction(account.id, account.accountId);
/** Both histories are looked through; the calls that find another one running wait for it. */
async function look() {
  for (let i = 0; i < 6; i += 1) {
    await Promise.all([wallet.reconcilePending(), wallet.reconcilePendingAssets()]);
    await new Promise((next) => setTimeout(next, 3));
  }
}
async function one() { await look(); const all = await checks(); assert.equal(all.length, 1); await look(); return all[0]; }

const signing = (make) => async () => { const request = make(); return wallet.submitSignature(request, (await wallet.previewSignature(request)).fee); };
const token = async () => {
  const input = { operation: 'transfer', assetId: '7', amount: '1', recipient: to() };
  const preview = await wallet.previewAssetOperation(account.accountId, input);
  return wallet.submitAssetOperation(account.id, input, preview.fee, preview);
};
const paths = {
  transfer: async () => { const preview = await wallet.previewTransfer(account.accountId, to(), '1'); return wallet.transfer(account.id, to(), '1', preview.fee, preview); },
  multisend: async () => {
    const input = { assetId: null, rows: [{ address: to(), amount: '1' }] };
    const preview = await wallet.previewMultisend(account.accountId, input);
    return wallet.multisend(account.id, input, preview.fee, preview);
  },
  asset: token,
  document: signing(() => ({ kind: 'document', address: account.address, certificate: crypto.randomUUID(), sha256: 'ab'.repeat(32) })),
  certificate: signing(() => ({ kind: 'certificate', address: account.address, certificate: crypto.randomUUID() })),
  digital: async () => {
    const request = { address: account.address, assets: [{ metadataCid: `bafkrei${'a'.repeat(52)}`, contentSha256: 'ab'.repeat(32), name: 'Asset' }] };
    return wallet.submitDigitalAssets(request, (await wallet.previewDigitalAssets(request)).fee);
  }
};

async function start(name, endpoints) {
  nodes = { [ONE]: freshNode(), [TWO]: freshNode(), [THREE]: freshNode() };
  account = undefined;
  values.clear();
  wallet = await load(name, endpoints);
  await wallet.createVault(PASSWORD);
  account = (await wallet.importPrivateKey('Test', `0x${'11'.repeat(32)}`)).accounts.find((candidate) => candidate.name === 'Test');
}
before(() => start('two', `${ONE},${TWO}`));
beforeEach(() => {
  if (nodes) for (const [endpoint, node] of Object.entries(nodes)) { const { opened } = node; nodes[endpoint] = Object.assign(node, freshNode(), { opened }); }
  for (const key of KEYS) values.delete(key);
  sent = []; submit = refuse(); for (const node of Object.values(nodes || {})) node.shift = 0; newHolder = signOnce = false;
});
after(() => wallet.lockVault());

for (const [kind, send] of Object.entries(paths)) {
  test(`${kind}: refused is checking, holds every path, and ends as not included only through the second node`, async () => {
    const result = await send();
    assert.deepEqual([result.status, result.blockHash, result.error, result.refused], ['pending', null, undefined, undefined]);
    let check = await one();
    assert.deepEqual([check.kind, check.state, check.answer, check.checked, check.total, check.offline, check.endpoint], [kind, 'checking', 'Transaction is outdated (1010)', 1, 64, false, undefined]);
    for (const other of Object.values(paths)) await assert.rejects(other(), /already pending/);
    assert.equal(sent.length, 1, 'nothing else was signed or sent');

    height(LAST); // the last block that can include it is final, but nothing after it yet
    assert.deepEqual([(check = await one()).state, check.checked], ['checking', 64]);
    assert.equal(nodes[TWO].read.length, 0);
    nodes[TWO].up = false;
    height(LAST + 500);
    await one();
    check = await one();
    assert.deepEqual([check.state, check.offline, await held()], ['checking', true, true], 'time alone never frees the account');
    Object.assign(nodes[TWO], { up: true, final: LAST });
    await one();
    assert.deepEqual([(await one()).state, await held()], ['checking', true], 'a second node that is behind proves nothing');
    nodes[TWO].final = LAST + 1;
    check = await one();
    assert.deepEqual([check.state, await held()], ['notIncluded', false]);
    assert.deepEqual([...new Set(nodes[TWO].read)], Array.from({ length: 64 }, (_, index) => START + index), 'every block that could have it');
    submit = (listener) => { setImmediate(() => listener({ isFinalized: true, status: { asFinalized: hex(`0xblock${LAST}`) }, events: [{ event: success() }] })); };
    assert.equal((await send()).status, 'finalized');
  });

  test(`${kind}: found by the second node only`, async () => {
    await send();
    include(TWO, 120, [paidRow(), success()]);
    height(LAST + 1);
    const check = await one();
    assert.deepEqual([check.state, check.blockNumber, check.error, await held()], ['included', 120, undefined, false]);
    if (kind === 'multisend') assert.deepEqual(check.rowStatus, ['paid']);
  });

  test(`${kind}: found but failed inside the block`, async () => {
    await send();
    include(ONE, 110, [failure()]);
    height(115);
    assert.deepEqual([(await one()).state, await held()], ['checking', true], 'one node is not enough for a failure');
    include(TWO, 110, [failure()]);
    const check = await one();
    assert.deepEqual([check.state, check.blockNumber, check.error, await held()], ['failed', 110, 'BadOrigin', false]);
    if (kind === 'multisend') assert.deepEqual(check.rowStatus, ['notPaid']);
  });

  test(`${kind}: without an answer in time (no refusal) the account is held and there is no card`, async () => {
    submit = () => {};
    assert.equal((await send()).status, 'pending');
    assert.deepEqual([await held(), await checks()], [true, []]);
    await look();
    height(LAST + 1);
    nodes[TWO].up = false;
    await look();
    assert.equal(await held(), true);
    nodes[TWO].up = true;
    await look();
    assert.deepEqual([await held(), await checks()], [false, []]);
  });
}

test('the block of the last chance is still read, and the check goes on after a break without a connection', async () => {
  await paths.transfer();
  nodes[ONE].up = nodes[TWO].up = false;
  await one();
  assert.equal((await one()).offline, true);
  nodes[ONE].up = nodes[TWO].up = true;
  height(130);
  await one();
  let check = await one();
  assert.deepEqual([check.offline, check.checked, check.state], [false, 31, 'checking']);
  for (const endpoint of [ONE, TWO]) include(endpoint, LAST, [success()]); // the wallet may have moved to the other one
  height(LAST);
  check = await one();
  assert.deepEqual([check.state, check.blockNumber], ['included', LAST]);
});

test('a final card stays until it is closed; one that is still checking cannot be closed', async () => {
  const { hash } = await paths.transfer();
  await wallet.closeCheck(account.accountId, hash);
  assert.equal((await one()).state, 'checking');
  height(LAST + 1);
  assert.equal((await one()).state, 'notIncluded');
  wallet.lockVault();
  await wallet.unlockVault(PASSWORD);
  assert.deepEqual([(await one()).state, (await one()).superseded], ['notIncluded', false]);
  await new Promise((next) => setTimeout(next, 5));
  await paths.asset();
  assert.deepEqual((await checks()).map(({ kind, superseded }) => [kind, superseded]), [['asset', false], ['transfer', true]], 'after a later signature the old payment is not offered again');
  await wallet.closeCheck(account.accountId, hash);
  assert.deepEqual((await checks()).map(({ kind }) => kind), ['asset']);
});

test('a transaction the node gave up is checked too; a finality timeout is not a refusal', async () => {
  submit = (listener) => { setImmediate(() => listener({ isError: true, status: { type: 'Dropped' } })); };
  await paths.transfer();
  assert.deepEqual([(await one()).answer, await held()], ['Dropped', true]);
  values.delete(KEYS[0]);
  submit = (listener) => { setImmediate(() => listener({ isError: true, status: { type: 'FinalityTimeout' } })); };
  await paths.transfer();
  assert.deepEqual([await checks(), await held()], [[], true]);
});

test('the answers of the node are short plain text', async () => {
  const trap = '1002: Verification Error: Runtime error: Execution failed: Execution aborted due to trap: wasm trap: wasm `unreachable` instruction executed\nWASM backtrace:\nerror while executing at wasm backtrace:\n 0: 0x1';
  for (const [message, answer, hint] of [
    [trap, 'The node could not verify the transaction (1002)'],
    ['1010: Invalid Transaction: Transaction has a bad signature', 'Transaction has a bad signature (1010)', /post-quantum key/],
    ['1014: Priority is too low: (1 vs 1)', 'Priority is too low: (1 vs 1) (1014)']
  ]) {
    for (const key of KEYS) values.delete(key);
    submit = refuse(message);
    await paths.transfer();
    const check = await one();
    assert.equal(check.answer, answer);
    assert.doesNotMatch(JSON.stringify(check), /update/i);
    hint ? assert.match(check.hint, hint) : assert.equal(check.hint, undefined);
  }
});

test('token transfer to a new holder: a second step that cannot be signed is not a finalized transfer', async () => {
  newHolder = signOnce = true;
  submit = (listener) => { setImmediate(() => listener({ isFinalized: true, status: { asFinalized: hex('0xblock101') }, events: [{ event: success() }] })); };
  await assert.rejects(token(), /No key/);
  assert.equal(sent.length, 1);
  const [entry] = JSON.parse(values.get(KEYS[1]));
  assert.deepEqual([entry.status, entry.blockNumber, await held()], ['dropped', 101, false]);
});

test('token transfer to a new holder: a refused first step that is found means the tokens were not sent', async () => {
  newHolder = true;
  await token();
  assert.equal(sent.length, 1);
  for (const endpoint of [ONE, TWO]) include(endpoint, 110, [success()]);
  height(115);
  const check = await one();
  assert.deepEqual([check.state, check.blockNumber, await held()], ['notSent', 110, false]);
});

const finalizeWith = (block, value) => (listener) => { setImmediate(() => listener({ isFinalized: true, status: { asFinalized: hex(`0xblock${block}`) }, events: [{ event: value() }] })); };

for (const [kind, send] of Object.entries(paths)) {
  test(`${kind}: a failure one node reports holds the account until another node has it too`, async () => {
    submit = finalizeWith(105, failure);
    assert.equal((await send()).status, 'pending');
    await look();
    assert.equal(await held(), true);
    await assert.rejects(paths.transfer(), /already pending/);
    for (const endpoint of [ONE, TWO]) include(endpoint, 105, [failure()]);
    await look();
    assert.equal(await held(), false);
  });
}

test('a failure only one node claims: the other node, where the payment succeeded, decides', async () => {
  submit = (listener) => { include(TWO, 105, [success()]); include(ONE, 105, [success()]); return finalizeWith(105, failure)(listener); };
  assert.equal((await paths.transfer()).status, 'finalized');
});

test('a node that answers with another header gets no signature', async () => {
  nodes[ONE].shift = nodes[TWO].shift = 64;
  for (const send of Object.values(paths)) await assert.rejects(send(), /another block header/);
  assert.deepEqual([sent.length, await held()], [0, false]);
});

test('removing an account keeps what another account of the wallet sent to it', async () => {
  submit = () => {};
  const other = (await wallet.addWatchOnly('Other', to(), 'mainnet')).accounts.find(({ name }) => name === 'Other');
  await paths.transfer();
  await wallet.removeAccount(other.id, PASSWORD);
  await wallet.deleteHistoryForAccount(other.accountId);
  assert.equal(await held(), true);
  await wallet.deleteHistoryForAccount(account.accountId);
  assert.equal(await held(), false);
});

test('with three endpoints the second read goes to the third node, or to another than the refusing one when that is down', async () => {
  for (const third of [true, false]) {
    await start(`three-${third}`, `${ONE},${TWO},${THREE}`);
    sent = [];
    await paths.transfer(); // refused by ONE
    include(THREE, 120, [success()]);
    nodes[ONE].up = false; // the wallet moves to TWO, which does not show the block
    nodes[THREE].up = third;
    height(LAST + 1);
    await one();
    assert.deepEqual([(await one()).state, await held()], third ? ['included', false] : ['notIncluded', false]);
  }
});

test('a build with one endpoint reads the blocks twice over separate connections, and ends', async () => {
  await start('one', ONE);
  await paths.transfer();
  height(LAST);
  assert.equal((await one()).state, 'checking');
  const { opened } = nodes[ONE];
  nodes[ONE].read = [];
  height(LAST + 1);
  const check = await one();
  assert.deepEqual([check.state, await held()], ['notIncluded', false]);
  assert.ok(nodes[ONE].opened > opened, 'a new connection');
  assert.equal(nodes[ONE].read.length, 64);
  assert.equal(nodes[TWO].opened, 0);
});
