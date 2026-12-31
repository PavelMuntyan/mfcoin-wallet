import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { build } from 'esbuild';

// One review, one signature: the messages of the wallet page go to the real background, which signs for a
// small node that counts what it is given.
const require = createRequire(import.meta.url);
const { WebSocketServer } = require('ws');
const { blake2AsHex, xxhashAsHex } = require('@polkadot/util-crypto');
const { u8aConcat, compactToU8a, hexToU8a, u8aToHex, bnToU8a } = require('@polkadot/util');

const GENESIS = '0xdb6842ad250eddde81a55be24cd1ef203bce74515ecca97eaac70fed44039092';
const METADATA = `0x${gunzipSync(readFileSync(new URL('./fixtures/mainnet-125-metadata.scale.gz', import.meta.url))).toString('hex')}`;
const ACCOUNT_KEY = '0x26aa394eea5630e07c48ae0c9558cef7b99d880ec681799c0cf30e8886371da9';
const NEXT_ASSET = `${xxhashAsHex('Assets', 128)}${xxhashAsHex('NextAssetId', 128).slice(2)}`;
const ZERO = `0x${'00'.repeat(32)}`;
/** Token #5 with 100 TST on every account; the zero account has a balance of it already. */
const TOKEN = 5;
const tokenKey = (item) => `${xxhashAsHex('Assets', 128)}${xxhashAsHex(item, 128).slice(2)}`;
const FEE = 2_000_000_000n;
const PASSWORD = 'correct horse battery';
const u128 = (value) => bnToU8a(value, { bitLength: 128, isLe: true });
const account = u8aToHex(u8aConcat(new Uint8Array([0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0]), u128(1000n * 10n ** 12n), u128(0n), u128(0n), u128(1n << 127n)));
const text = (value) => u8aConcat(compactToU8a(value.length), new TextEncoder().encode(value));
const owner = hexToU8a(`0x${'44'.repeat(32)}`);
const token = {
  [tokenKey('Asset')]: u8aToHex(u8aConcat(owner, owner, owner, owner, u128(10n ** 12n), u128(0n), u128(1n), new Uint8Array([0]), new Uint8Array(12), new Uint8Array([0]))),
  [tokenKey('Metadata')]: u8aToHex(u8aConcat(u128(0n), text('Test token'), text('TST'), new Uint8Array([6, 0]))),
  [tokenKey('Account')]: u8aToHex(u8aConcat(u128(100_000_000n), new Uint8Array([0, 0])))
};
const HEADER = { parentHash: `0x${'22'.repeat(32)}`, number: '0x64', stateRoot: ZERO, extrinsicsRoot: ZERO, digest: { logs: [] } };
const HEAD = blake2AsHex(u8aConcat(hexToU8a(HEADER.parentHash), compactToU8a(100), hexToU8a(ZERO), hexToU8a(ZERO), compactToU8a(0)), 256);

let server;
let submitted = [];
/** A question the node does not answer: (method, params) => true. */
let broken;
let ask;
let encodeAddress;
let main;
let second;
const store = new Map();

function answer(socket, { id, method, params }) {
  const send = (value) => socket.send(JSON.stringify({ jsonrpc: '2.0', ...value }));
  const reply = (result) => send({ id, result });
  if (broken?.(method, params)) return send({ id, error: { code: -32000, message: 'the node is out of order' } });
  const stored = (key) => key.startsWith(ACCOUNT_KEY) ? account : key === NEXT_ASSET ? '0x0b000000' : Object.entries(token).find(([prefix]) => key.startsWith(prefix))?.[1] ?? null;
  switch (method) {
    case 'rpc_methods': return reply({ version: 1, methods: ['author_submitAndWatchExtrinsic', 'chain_getBlockHash', 'chain_getFinalizedHead', 'chain_getHeader', 'state_call', 'state_getMetadata', 'state_getRuntimeVersion', 'state_getStorage', 'state_queryStorageAt', 'state_subscribeRuntimeVersion', 'state_subscribeStorage', 'system_accountNextIndex', 'system_chain', 'system_properties'] });
    case 'chain_getBlockHash': return reply(params?.[0] === 0 ? GENESIS : HEAD);
    case 'chain_getFinalizedHead': return reply(HEAD);
    case 'chain_getHeader': return reply(HEADER);
    case 'state_getRuntimeVersion': return reply({ specName: 'mfcoin', implName: 'mfcoin', authoringVersion: 1, specVersion: 125, implVersion: 1, apis: [['0x37c8bb1350a9a2a8', 4]], transactionVersion: 1, stateVersion: 1 });
    case 'system_chain': return reply('MFCoin fake');
    case 'system_properties': return reply({ ss58Format: 42, tokenDecimals: 12, tokenSymbol: 'MFC' });
    case 'system_accountNextIndex': return reply(0);
    case 'state_getMetadata': return reply(METADATA);
    case 'state_getStorage': return reply(stored(params[0]));
    case 'state_queryStorageAt': return reply([{ block: HEAD, changes: params[0].map((key) => [key, stored(key)]) }]);
    case 'state_call': return reply(u8aToHex(u8aConcat(compactToU8a(1000), compactToU8a(1000), new Uint8Array([0]), u128(FEE))));
    case 'state_subscribeRuntimeVersion': return reply('runtime');
    case 'state_subscribeStorage':
      reply('storage');
      return send({ method: 'state_storage', params: { subscription: 'storage', result: { block: HEAD, changes: params[0].map((key) => [key, stored(key)]) } } });
    case 'author_submitAndWatchExtrinsic': {
      submitted.push(params[0]);
      const subscription = `tx${submitted.length}`;
      reply(subscription);
      return send({ method: 'author_extrinsicUpdate', params: { subscription, result: 'invalid' } });
    }
    default: return method.includes('unsubscribe') || method.includes('unwatch') ? reply(true) : send({ id, error: { code: -32601, message: `Method not found: ${method}` } });
  }
}

/** A new copy of the background: what a restarted service worker is. */
function start(path) {
  let listener;
  const event = { addListener() {} };
  globalThis.chrome = {
    runtime: { id: 'wallet', getURL: (file) => `chrome-extension://wallet/${file}`, onMessage: { addListener: (value) => { listener = value; } }, onInstalled: event, onStartup: event, onSuspend: event },
    storage: { local: {
      get: (keys, done) => done(Object.fromEntries((keys == null ? [...store.keys()] : [].concat(keys)).filter((key) => store.has(key)).map((key) => [key, structuredClone(store.get(key))]))),
      set: (values, done) => { for (const [key, value] of Object.entries(values)) store.set(key, structuredClone(value)); done?.(); },
      remove: (keys, done) => { for (const key of [].concat(keys)) store.delete(key); done?.(); }
    } }
  };
  delete require.cache[require.resolve(path)];
  require(path);
  return (type, request, sender = { id: 'wallet', url: 'chrome-extension://wallet/sidepanel.html' }) => new Promise((done) => listener({ type, request: structuredClone(request) }, sender, done));
}

const path = join(process.env.MFC_TEST_BUILD, 'background-live.cjs');
before(async () => {
  server = new WebSocketServer({ port: 0 });
  await new Promise((done) => server.once('listening', done));
  server.on('connection', (socket) => socket.on('message', (data) => answer(socket, JSON.parse(String(data)))));
  await build({
    entryPoints: [resolve('src/background.ts')], outfile: path, bundle: true, platform: 'node', format: 'cjs', target: ['node20'], logLevel: 'error',
    define: { 'process.env.MFCOIN_RPC_URL': JSON.stringify(`ws://127.0.0.1:${server.address().port}`), 'process.env.MFCOIN_GENESIS_HASH': JSON.stringify(GENESIS), 'process.env.MFCOIN_NETWORK': '"testnet"' }
  });
  ({ encodeAddress } = require(join(process.env.MFC_TEST_BUILD, 'dapp-test-api.cjs')));
  ask = start(path);
  await ask('wallet.createPassword', { password: PASSWORD });
  for (const [name, byte] of [['Main', '11'], ['Second', '12']]) {
    const answered = await ask('accounts.importPrivateKey', { name, privateKey: `0x${byte.repeat(32)}` });
    assert.equal(answered.ok, true, answered.error);
    const added = answered.state.accounts.find((item) => item.name === name);
    if (name === 'Main') main = added; else second = added;
  }
});
after(() => { for (const client of server.clients) client.terminate(); server.close(); });

const recipient = () => encodeAddress('tmfcx', `0x${'33'.repeat(32)}`);
const zero = () => encodeAddress('tmfcx', ZERO);
const ok = (answered) => { assert.equal(answered.ok, true, answered.error); return answered.data; };
const refused = (answered, error) => { assert.equal(answered.ok, false, 'must be refused'); assert.match(answered.error, error); };
async function review(to, amount = '1') {
  const preview = ok(await ask('chain.preview', { sender: main.accountId, recipient: to, amount }));
  const burn = preview.burn ? { burn: { word: 'BURN', amount: preview.amount, reviewId: preview.reviewId } } : {};
  return { accountId: main.id, recipient: to, amount, maxFee: preview.fee, confirmedPreview: preview, ...burn, password: PASSWORD };
}
/** The transaction is final: the account is free again, as after a normal payment. */
const settle = () => { for (const key of ['mfcoin.history.v1', 'mfcoin.assets.history.v1']) store.set(key, (store.get(key) || []).map((entry) => ({ ...entry, status: 'finalized', refused: undefined }))); };
const OVER = /already used or has expired\. Check History first, then review the payment again/;

for (const [what, to] of [['payment', recipient], ['burn', zero]]) {
  test(`the same ${what} review signs once, one after the other or at the same time`, async () => {
    submitted = [];
    const request = await review(to());
    ok(await ask('chain.transfer', request));
    settle();
    refused(await ask('chain.transfer', request), OVER);
    assert.equal(submitted.length, 1);
    const again = await review(to());
    const both = await Promise.all([ask('chain.transfer', again), ask('chain.transfer', again)]);
    assert.equal(both.filter((item) => item.ok).length, 1);
    settle();
    refused(await ask('chain.transfer', again), OVER);
    assert.equal(submitted.length, 2, 'two reviews, two transactions');
  });
}

test('a wrong password or a wrong word leaves the review open; the next right one signs', async () => {
  submitted = [];
  const request = await review(zero());
  refused(await ask('chain.transfer', { ...request, password: 'wrong password!' }), /Incorrect password/);
  refused(await ask('chain.transfer', { ...request, burn: { ...request.burn, word: 'burn' } }), /Type BURN to confirm/);
  assert.equal(submitted.length, 0);
  ok(await ask('chain.transfer', request));
  settle();
  assert.equal(submitted.length, 1);
});

test('a review belongs to its account; the confirmation of a burn belongs to its review', async () => {
  submitted = [];
  const request = await review(recipient());
  refused(await ask('chain.transfer', { ...request, accountId: second.id }), /made for another account/);
  const burn = await review(zero());
  const other = await review(zero());
  refused(await ask('chain.transfer', { ...burn, accountId: second.id }), /made for another account/);
  refused(await ask('chain.transfer', { ...burn, burn: other.burn }), /belongs to another review/);
  assert.equal(submitted.length, 0);
});

test('what the message says about the review is not used: amount, fee limit, mark of a burn', async () => {
  submitted = [];
  const request = await review(recipient());
  refused(await ask('chain.transfer', { ...request, amount: '5', confirmedPreview: { ...request.confirmedPreview, amount: '5000000000000' } }), /changed after review/);
  refused(await ask('chain.transfer', { ...request, maxFee: String(FEE * 1000n) }), /fee limit/i);
  refused(await ask('chain.transfer', { ...request, confirmedPreview: undefined }), OVER);
  refused(await ask('chain.transfer', { ...request, confirmedPreview: { ...request.confirmedPreview, reviewId: 'made-up' } }), OVER);
  refused(await ask('chain.transfer', { ...request, recipient: zero(), confirmedPreview: { ...request.confirmedPreview, recipient: ZERO, burn: true }, burn: { word: 'BURN', amount: request.confirmedPreview.amount, reviewId: request.confirmedPreview.reviewId } }), /changed after review/);
  assert.equal(submitted.length, 0);
});

test('Send to many signs one review once, for its account', async () => {
  submitted = [];
  const input = { assetId: null, rows: [{ address: recipient(), amount: '1' }, { address: encodeAddress('tmfcx', `0x${'34'.repeat(32)}`), amount: '2' }] };
  const preview = ok(await ask('chain.multisendPreview', { sender: main.accountId, input }));
  const request = { accountId: main.id, input, maxFee: preview.fee, confirmedPreview: preview, password: PASSWORD };
  refused(await ask('chain.multisendSubmit', { ...request, accountId: second.id }), /made for another account/);
  ok(await ask('chain.multisendSubmit', request));
  settle();
  refused(await ask('chain.multisendSubmit', request), OVER);
  assert.equal(submitted.length, 1);
});

// The last questions before a signature: the start block, then the nonce.
const startBlock = (method) => method === 'chain_getFinalizedHead';
const nonce = () => {
  let started = false;
  return (method, params) => {
    started ||= method === 'chain_getFinalizedHead';
    return started && /^state_(getStorage|queryStorageAt|subscribeStorage)$/.test(method) && [params[0]].flat().some((key) => key.startsWith(ACCOUNT_KEY));
  };
};
const ways = {
  payment: async () => ['chain.transfer', await review(recipient())],
  burn: async () => ['chain.transfer', await review(zero())],
  batch: async () => {
    const input = { assetId: null, rows: [{ address: recipient(), amount: '1' }] };
    const preview = ok(await ask('chain.multisendPreview', { sender: main.accountId, input }));
    return ['chain.multisendSubmit', { accountId: main.id, input, maxFee: preview.fee, confirmedPreview: preview, password: PASSWORD }];
  },
  'token operation': async () => {
    const input = { operation: 'create', name: 'Test token', symbol: 'TST', decimals: 6 };
    const preview = ok(await ask('chain.assetPreview', { sender: main.accountId, input }));
    return ['chain.assetSubmit', { accountId: main.id, input, maxFee: preview.fee, confirmedPreview: preview, password: PASSWORD }];
  }
};
for (const [what, make] of Object.entries(ways)) {
  test(`${what}: when the node fails before the signature, the same review still signs, and only once`, async () => {
    submitted = [];
    const [type, request] = await make();
    for (const failure of [startBlock, nonce()]) {
      let failed = 0;
      broken = (method, params) => failure(method, params) && Boolean(failed += 1);
      try {
        const both = await Promise.all([ask(type, request), ask(type, request)]);
        assert.ok(both.every((item) => !item.ok && !OVER.test(item.error)), JSON.stringify(both.map((item) => item.error)));
        assert.ok(failed > 0, 'the node failed at this point');
      } finally {
        broken = undefined;
      }
      assert.equal(submitted.length, 0);
    }
    const both = await Promise.all([ask(type, request), ask(type, request), ask(type, request)]);
    assert.equal(both.filter((item) => item.ok).length, 1);
    settle();
    refused(await ask(type, request), OVER);
    assert.equal(submitted.length, 1, 'one review, one transaction');
  });
}

test('tokens are burned only with the word typed on that review, by Burn and by Send to the zero address', async () => {
  for (const input of [{ operation: 'burn', assetId: String(TOKEN), amount: '5' }, { operation: 'transfer', assetId: String(TOKEN), amount: '5', recipient: zero() }]) {
    submitted = [];
    const make = async () => {
      const preview = ok(await ask('chain.assetPreview', { sender: main.accountId, input }));
      assert.equal(preview.recipient, ZERO);
      return { accountId: main.id, input, maxFee: preview.fee, confirmedPreview: preview, burn: { word: 'BURN', amount: preview.amount, reviewId: preview.reviewId }, password: PASSWORD };
    };
    const request = await make();
    const other = await make();
    refused(await ask('chain.assetSubmit', { ...request, burn: undefined }), /zero \(burn\) address/);
    // What the message says about the recipient does not help.
    refused(await ask('chain.assetSubmit', { ...request, burn: undefined, confirmedPreview: { ...request.confirmedPreview, recipient: undefined } }), /zero \(burn\) address/);
    for (const word of ['', 'burn', 'BURN ']) refused(await ask('chain.assetSubmit', { ...request, burn: { ...request.burn, word } }), /Type BURN to confirm/);
    refused(await ask('chain.assetSubmit', { ...request, burn: other.burn }), /belongs to another review/);
    refused(await ask('chain.assetSubmit', { ...request, password: 'wrong password!' }), /Incorrect password/);
    assert.equal(submitted.length, 0);
    ok(await ask('chain.assetSubmit', request));
    settle();
    refused(await ask('chain.assetSubmit', request), OVER);
    assert.equal(submitted.length, 1);
  }
  const input = { operation: 'transfer', assetId: String(TOKEN), amount: '5', recipient: recipient() };
  const preview = ok(await ask('chain.assetPreview', { sender: main.accountId, input }));
  refused(await ask('chain.assetSubmit', { accountId: main.id, input, maxFee: preview.fee, confirmedPreview: preview, burn: { word: 'BURN', amount: preview.amount, reviewId: preview.reviewId }, password: PASSWORD }), /not a burn/);
});

test('a backup that was left creates no account any more; only a page of the wallet can say so', async () => {
  const create = async () => {
    const { backup } = await ask('accounts.create', { name: 'New' });
    return { creationId: backup.creationId, words: backup.wordIndexes.map((index) => backup.mnemonic.split(' ')[index]) };
  };
  const left = await create();
  refused(await ask('accounts.discardBackup', left, { id: 'wallet', url: 'https://mf.life/tokens/', tab: { id: 1 } }), /Privileged wallet UI required/);
  assert.equal((await ask('accounts.discardBackup', { creationId: left.creationId })).ok, true);
  refused(await ask('accounts.confirmBackup', left), /Backup confirmation expired/);
  // Leaving an old one does not end a newer one.
  const next = await create();
  assert.equal((await ask('accounts.discardBackup', { creationId: left.creationId })).ok, true);
  const { ok: created, state } = await ask('accounts.confirmBackup', next);
  assert.equal(created, true);
  assert.equal(state.accounts.filter((item) => item.name === 'New').length, 1);
});

test('only a page of the wallet can read or disconnect the connected site', async () => {
  const origin = 'https://mf.life';
  const permissions = [{ origin, accountId: main.id, network: 'testnet', createdAt: 1 }];
  store.set('mfcoin.dapp.permissions.v1', permissions);
  const page = { id: 'wallet', url: `${origin}/tokens/`, tab: { id: 1 } };
  const senders = [page, { ...page, tab: undefined }, { id: 'other', url: 'chrome-extension://other/x.html' }, { id: 'wallet', url: 'chrome-extension://wallet/sidepanel.html', tab: { id: 1 } }];
  for (const sender of senders) {
    for (const type of ['dapp.disconnect', 'dapp.getSite']) refused(await ask(type, { origin }, sender), /Privileged wallet UI required/);
  }
  assert.deepEqual(store.get('mfcoin.dapp.permissions.v1'), permissions);
  assert.deepEqual(ok(await ask('dapp.getSite', {})), { origin, accountName: 'Main' });
  assert.equal(ok(await ask('dapp.disconnect', { origin })), true);
  assert.deepEqual(store.get('mfcoin.dapp.permissions.v1'), []);
  assert.equal(ok(await ask('dapp.getSite', {})), null);
});

test('after a restart of the background an old review is unknown and nothing is signed', async () => {
  submitted = [];
  const request = await review(recipient());
  const restarted = start(path);
  refused(await restarted('chain.transfer', request), /locked/i);
  assert.equal((await restarted('wallet.unlock', { password: PASSWORD })).ok, true);
  refused(await restarted('chain.transfer', request), OVER);
  assert.equal(submitted.length, 0);
});

test('token operations of the wallet page go through the same reviews', () => {
  const background = readFileSync('src/background.ts', 'utf8');
  const assets = readFileSync('src/background/assets.ts', 'utf8');
  for (const kind of ['asset', 'metadata']) {
    assert.ok(background.includes(`issueReview('${kind}'`) && background.includes(`openReview<AssetPreview>('${kind}'`));
  }
  const unlocked = assets.slice(assets.indexOf('async function submitAssetOperationUnlocked'), assets.indexOf('export async function submitAssetOperation('));
  assert.ok(!unlocked.includes('.take('), 'not before the last question to the node');
  // The first transaction of every branch carries the review, a second one does not.
  const stages = [...unlocked.matchAll(/signStage\(api, pair, .*?\);/g)].map(([call]) => call);
  assert.equal(stages.length, 7);
  assert.deepEqual(stages.filter((call) => !call.endsWith(', review);')).map((call) => call.includes('BigInt(touchOutcome.fee)')), [true, true]);
  const stage = assets.slice(assets.indexOf('async function signStage('), assets.indexOf('async function submitMetadata('));
  assert.match(stage, /await signingStart\(api, signer\);\n[^\n]*\n  review\?\.take\(signer, [^\n]+\n  const signed = await extrinsic\.signAsync\(/);
  const metadata = assets.slice(assets.indexOf('export async function submitPendingMetadata'));
  assert.ok(metadata.includes('await submitMetadata(api, { ...entry, maxFee }, review)'));
});
