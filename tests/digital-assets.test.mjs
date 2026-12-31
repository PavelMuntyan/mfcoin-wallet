import test, { after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { build } from 'esbuild';
import { base32nopad } from '@scure/base';
import { TypeRegistry, Metadata, expandMetadata } from '@polkadot/types';
import { u8aToString } from '@polkadot/util';
import { blake2AsHex } from '@polkadot/util-crypto';

// The real request path of a Main Net build (handleDappRequest → approval → signing), with only the connection to
// the node replaced: getApi and getBalance of chain.ts answer from `node` below. The keys are throwaway test keys.
const require = createRequire(import.meta.url);
const values = new Map();
globalThis.localStorage = {
  getItem: (key) => (values.has(key) ? values.get(key) : null),
  setItem: (key, value) => { values.set(key, String(value)); },
  removeItem: (key) => { values.delete(key); }
};
const { installWebChrome } = require(`${process.env.MFC_TEST_BUILD}/chrome-shim.cjs`);
installWebChrome();
const popups = [];
globalThis.chrome.runtime.getURL = (path) => `chrome-extension://mfc-test/${path}`;
globalThis.chrome.windows = { getCurrent: async () => ({ id: 42 }) };
globalThis.chrome.sidePanel = { async open(options) { popups.push(options); } };

const GENESIS = '0x1a468127d7396489006914e0b82cbf7638f0447b044b41e0b64a456e1be2be7e';
const outfile = join(process.env.MFC_TEST_BUILD, 'digital-assets-mainnet.cjs');
await build({
  entryPoints: ['tests/dapp-test-api.ts'], outfile, bundle: true, platform: 'node', format: 'cjs', target: ['node20'], logLevel: 'error',
  define: { 'process.env.MFCOIN_NETWORK': '"mainnet"', 'process.env.MFCOIN_GENESIS_HASH': JSON.stringify(GENESIS), 'process.env.MFCOIN_FINALITY_TIMEOUT_MS': '"150"', 'process.env.MFCOIN_LOCK_TIMEOUT_MS': '"600000"' },
  plugins: [{
    name: 'fake-node',
    setup(b) {
      b.onResolve({ filter: /^\.\/chain$/ }, () => ({ path: 'fake-node', namespace: 'fake-node' }));
      b.onLoad({ filter: /.*/, namespace: 'fake-node' }, () => ({
        resolveDir: resolve('src/background'), loader: 'ts',
        contents: `export * from ${JSON.stringify(resolve('src/background/chain.ts'))};
          export const getApi = async () => globalThis.__node.api;
          export const openFreshApi = getApi;
          export const openSecondApi = getApi;
          import { readFinalBlock } from ${JSON.stringify(resolve('src/background/settlement.ts'))};
          export const readSubmitted = (_api, _seen, blockHash, hash) => readFinalBlock(getApi, blockHash, hash).catch(() => undefined);
          export const getBalance = async () => ({ free: globalThis.__node.free, existentialDeposit: '1000000000' });`
      }));
    }
  }]
});
const api = require(outfile);
const testnet = require(`${process.env.MFC_TEST_BUILD}/dapp-test-api.cjs`);

const origin = 'https://mf.life';
const senderUrl = 'https://mf.life/tokens/';
const PASSWORD = 'correct horse battery staple';
const sha = (text) => createHash('sha256').update(text).digest();
const cid = (header, digest = sha('metadata')) => `b${base32nopad.encode(Uint8Array.from([...header, ...digest])).toLowerCase()}`;
const RAW = [0x01, 0x55, 0x12, 0x20];
const asset = (n) => ({ metadataCid: cid(RAW, sha(`metadata ${n}`)), contentSha256: sha(`content ${n}`).toString('hex'), name: `Asset ${n}` });
const many = (count) => Array.from({ length: count }, (_, index) => asset(index + 1));

const registry = new TypeRegistry();
const metadata = new Metadata(registry, `0x${gunzipSync(readFileSync(new URL('./fixtures/mainnet-125-metadata.scale.gz', import.meta.url))).toString('hex')}`);
registry.setMetadata(metadata);
const { tx } = expandMetadata(registry, metadata);

const TX = '0x280401';
const TX_HASH = blake2AsHex(TX);
let node;
/** A node whose transactions are real calls of the Main Net metadata, with the network parts scripted. */
function fakeNode() {
  const state = { fee: 2_200_000_000n, free: '5000000000000', signed: [], sent: 0, outcome: 'finalized', afterSign: undefined };
  const dress = (call) => ({
    call,
    paymentInfo: async () => ({ partialFee: state.fee }),
    signAsync: async (pair, options) => {
      state.signed.push({ call, signer: pair.publicKey, options });
      return {
        hash: { toHex: () => TX_HASH },
        send: async (listener) => {
          state.sent += 1;
          if (state.outcome === 'refused') throw new Error('1010: Invalid Transaction: Inability to pay some fees');
          const status = { type: 'Finalized', asFinalized: { toHex: () => `0x${'cd'.repeat(32)}` } };
          const events = [{ event: 'success' }];
          if (state.outcome === 'finalized') setImmediate(() => listener({ isFinalized: true, status, events }));
          if (state.outcome === 'failed') setImmediate(() => listener({ isFinalized: true, status, events, dispatchError: { isModule: false, toString: () => 'BadOrigin' } }));
          return () => {};
        }
      };
    }
  });
  state.api = {
    genesisHash: { toHex: () => GENESIS }, query: { system: { account: async () => ({ nonce: 0 }) } }, registry: { createType: (_type, value) => value }, disconnect: async () => {},
    // The final block as another connection reads it.
    at: async () => ({ events: state.api.events, query: { system: { events: async () => [{ phase: { isApplyExtrinsic: true, asApplyExtrinsic: 0 }, event: { data: [{ isModule: false, toString: () => 'BadOrigin' }] } }] } } }),
    tx: { system: { remarkWithEvent: (arg) => dress(tx.system.remarkWithEvent(arg)) }, utility: { batchAll: (calls) => dress(tx.utility.batchAll(calls.map(({ call }) => call))) } },
    events: { system: { ExtrinsicSuccess: { is: (event) => event === 'success' }, ExtrinsicFailed: { is: (event) => Boolean(event.data) } } },
    rpc: { chain: { getBlock: { raw: async () => ({ block: { header: { number: '0x64964' }, extrinsics: [TX] } }) }, getBlockHash: async () => ({ toHex: () => `0x${'22'.repeat(32)}` }), getFinalizedHead: async () => ({ toHex: () => `0x${'22'.repeat(32)}` }), getHeader: async () => ({ hash: { toHex: () => `0x${'22'.repeat(32)}` }, number: { toNumber: () => 412_003 } }) } }
  };
  return state;
}
const remarkOf = (call) => u8aToString(call.args[0].toU8a(true));

const call = (method, params) => api.handleDappRequest({ origin, method, params }, senderUrl);
async function opened(method, params) {
  const before = popups.length;
  const answer = call(method, params);
  answer.catch(() => {});
  while (popups.length === before) await Promise.race([new Promise((next) => setImmediate(next)), answer.then(() => {}, (error) => { throw error; })]);
  return { answer, path: popups.at(-1).path, id: popups.at(-1).path.split('/').pop() };
}

beforeEach(() => { node = globalThis.__node = fakeNode(); });
after(() => { api.lockVault(); testnet.lockVault(); });

let main;
let second;
let watched;
test('Digital Assets need a connected site', async () => {
  await api.createVault(PASSWORD);
  main = (await api.importPrivateKey('Main account', `0x${'11'.repeat(32)}`)).accounts.find(({ name }) => name === 'Main account');
  for (const method of ['mfc_previewDigitalAssets', 'mfc_submitDigitalAssets']) {
    await assert.rejects(call(method, { address: main.address, assets: many(1) }), /Connect this site in MFCoin Wallet first/);
  }
  const { answer, id } = await opened('mfc_requestAccounts');
  await api.resolveDappRequest(id, true, main.id);
  await answer;
  second = (await api.importPrivateKey('Second account', `0x${'22'.repeat(32)}`)).accounts.find(({ name }) => name === 'Second account');
  watched = api.encodeAddress('mfcx', `0x${'33'.repeat(32)}`);
  await api.addWatchOnly('Watched', watched, 'mainnet');
});

test('support is announced by the Main Net build only; a test build refuses the methods', async () => {
  const { methods } = await call('mfc_getNetwork');
  assert.ok(methods.includes('mfc_submitDigitalAssets') && methods.includes('mfc_previewDigitalAssets'));
  const other = await testnet.handleDappRequest({ origin, method: 'mfc_getNetwork' }, senderUrl);
  assert.ok(!other.methods.some((method) => /DigitalAssets/.test(method)));
  assert.ok(other.methods.includes('mfc_signDocument'));
  for (const method of ['mfc_previewDigitalAssets', 'mfc_submitDigitalAssets']) {
    await assert.rejects(testnet.handleDappRequest({ origin, method, params: { address: main.address, assets: many(1) } }, senderUrl), /Main Net only/);
  }
  await assert.rejects(call('mfc_somethingNewer'), /^Error: Unsupported provider method$/);
});

test('metadata CIDs: only the canonical text of a raw sha2-256 CIDv1', () => {
  const good = cid(RAW);
  assert.ok(good.startsWith('bafkrei') && good.length === 59);
  assert.equal(api.isMetadataCid(good), true);
  assert.equal(api.isMetadataCid(cid([0x01, 0x70, 0x12, 0x20])), false, 'dag-pb codec');
  assert.equal(api.isMetadataCid(cid([0x01, 0x55, 0x1b, 0x20])), false, 'another hash');
  assert.equal(api.isMetadataCid(cid([0x02, 0x55, 0x12, 0x20])), false, 'another version');
  // 58 characters carry 290 bits for 288: the last two must be zero, so three other texts decode to the same bytes.
  const alphabet = 'abcdefghijklmnopqrstuvwxyz234567';
  const last = alphabet.indexOf(good.at(-1));
  assert.equal(last % 4, 0);
  for (const extra of [1, 2, 3]) assert.equal(api.isMetadataCid(good.slice(0, -1) + alphabet[last + extra]), false, 'non-canonical');
  for (const bad of [good.toUpperCase(), `${good}a`, good.slice(0, -1), ` ${good}`, `${good}\n`, `ipfs://${good}`, 'QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWWNo2u', '', null, 7, [good]]) assert.equal(api.isMetadataCid(bad), false, String(bad));
});

test('both methods refuse the same bad input, and nothing is opened or signed', async () => {
  const one = asset(1);
  const address = main.address;
  const before = popups.length;
  const bad = [
    [{ address, assets: [{ ...one, metadataCid: cid([0x01, 0x70, 0x12, 0x20]) }] }, /Asset 1: Invalid metadata CID/],
    [{ address, assets: [one, { ...asset(2), contentSha256: 'AB'.repeat(32) }] }, /Asset 2: Invalid content hash/],
    [{ address, assets: [{ ...one, contentSha256: `${one.contentSha256}\n` }] }, /Invalid content hash/],
    [{ address, assets: [] }, /1 to 20 assets/],
    [{ address, assets: many(21) }, /1 to 20 assets/],
    [{ address, assets: { 0: one, length: 1 } }, /1 to 20 assets/],
    [{ address, assets: [one, asset(2), { ...one, name: 'Another name' }] }, /Asset 3: The same asset is listed twice/],
    [{ address, assets: [{ ...one, name: 'x'.repeat(201) }] }, /Invalid name/],
    [{ address, assets: [{ ...one, name: '\u200b\u202e' }] }, /Invalid name/],
    [{ address, assets: [{ metadataCid: one.metadataCid, contentSha256: one.contentSha256 }] }, /Invalid name/],
    [{ address, assets: [{ ...one, remark: 'MFSIG1:DOC:x' }] }, /Unknown field in asset 1/],
    [{ address, assets: [one], tip: '1' }, /Unknown field in Digital Assets request/],
    [{ address, assets: [null] }, /Invalid asset 1/],
    [{ assets: [one] }, /Invalid account address/],
    [undefined, /Invalid Digital Assets request/],
    // Another signing account of this wallet, a watch-only one and an unknown one: one message for all.
    [{ address: second.address, assets: [one] }, /cannot sign for that address/],
    [{ address: watched, assets: [one] }, /cannot sign for that address/],
    [{ address: api.encodeAddress('mfcx', `0x${'44'.repeat(32)}`), assets: [one] }, /cannot sign for that address/],
    [{ address: api.encodeAddress('tmfcx', main.accountId), assets: [one] }, /cannot sign for that address/]
  ];
  for (const method of ['mfc_previewDigitalAssets', 'mfc_submitDigitalAssets']) {
    for (const [params, message] of bad) await assert.rejects(call(method, params), message, `${method} ${message}`);
    await assert.rejects(api.handleDappRequest({ origin: 'https://example.com', method, params: { address, assets: [one] } }, 'https://example.com'), /not allowed/);
    node.free = String(node.fee + 999_999_999n);
    await assert.rejects(call(method, { address, assets: [one] }), /Insufficient MFC for the fee and the existential deposit/);
    node.free = '5000000000000';
  }
  assert.equal(popups.length, before);
  assert.equal(node.signed.length, 0);
});

test('names are cleaned for display and may use 200 characters of any script', () => {
  const [shown] = api.parseDigitalAssetsRequest({ address: 'x', assets: [{ ...asset(1), name: 'Sunset\u202egnp.\n in\u200b Paphos' }] }).assets;
  assert.equal(shown.name, 'Sunsetgnp. in Paphos');
  assert.equal([...api.parseDigitalAssetsRequest({ address: 'x', assets: [{ ...asset(1), name: '🌅'.repeat(200) }] }).assets[0].name].length, 200);
});

test('the preview returns the exact fee without a window', async () => {
  const before = popups.length;
  assert.deepEqual(await call('mfc_previewDigitalAssets', { address: main.address, assets: many(20) }), { fee: '2200000000', remaining: '4997800000000', count: 20 });
  assert.equal(popups.length, before);
  assert.equal(node.signed.length, 0);
});

test('one asset is one remark, several are one batch, in the order given', async () => {
  for (const count of [1, 2, 20]) {
    node = globalThis.__node = fakeNode();
    const assets = many(count);
    const { answer, id, path } = await opened('mfc_submitDigitalAssets', { address: main.address, assets });
    assert.ok(path.startsWith('sidepanel.html#/dapp/digital/'));
    const pending = await api.getPendingDappRequest(id);
    assert.equal(pending.kind, 'digital');
    assert.equal(pending.account.address, main.address);
    assert.deepEqual(pending.digitalAssets.assets, assets);
    assert.equal(pending.digitalAssetsPreview.fee, '2200000000');
    await assert.rejects(api.resolveDappRequest(id, true), /password/i);
    await assert.rejects(api.resolveDappRequest(id, true, undefined, undefined, 'wrong password'), /Incorrect password/);
    assert.equal(node.signed.length, 0);
    await api.resolveDappRequest(id, true, undefined, undefined, PASSWORD);
    assert.deepEqual(await answer, { status: 'finalized', extrinsicHash: TX_HASH, blockHash: `0x${'cd'.repeat(32)}`, blockNumber: 412_003, fee: '2200000000' });
    assert.equal(node.signed.length, 1);
    const [{ call: signed, signer, options }] = node.signed;
    assert.equal(`0x${Buffer.from(signer).toString('hex')}`, main.accountId);
    assert.equal(options.genesisHash, GENESIS);
    const decoded = registry.createType('Call', signed.toU8a());
    const calls = count === 1 ? [decoded] : [...decoded.args[0]];
    assert.equal(`${decoded.section}.${decoded.method}`, count === 1 ? 'system.remarkWithEvent' : 'utility.batchAll');
    assert.ok(calls.every(({ section, method }) => section === 'system' && method === 'remarkWithEvent'));
    assert.deepEqual(calls.map(remarkOf), assets.map(({ metadataCid, contentSha256 }) => `MFCONT1:REC:${metadataCid}:${contentSha256}`));
  }
});

test('a rejection, a higher fee and a lower balance after review sign nothing', async () => {
  const params = { address: main.address, assets: many(2) };
  let request = await opened('mfc_submitDigitalAssets', params);
  await assert.rejects(api.resolveDappRequest(request.id, false), /User rejected/);
  await assert.rejects(request.answer, /User rejected/);
  request = await opened('mfc_submitDigitalAssets', params);
  node.fee += 1n;
  await assert.rejects(api.resolveDappRequest(request.id, true, undefined, undefined, PASSWORD), /Fee increased after preview/);
  await assert.rejects(request.answer, /Fee increased after preview/);
  request = await opened('mfc_submitDigitalAssets', params);
  node.free = '1000000000';
  await assert.rejects(api.resolveDappRequest(request.id, true, undefined, undefined, PASSWORD), /Insufficient MFC/);
  assert.equal(node.signed.length, 0);
});

test('a request that expired or was rejected during the password check signs nothing', async () => {
  const params = { address: main.address, assets: many(1) };
  const realSetTimeout = globalThis.setTimeout;
  let expire;
  globalThis.setTimeout = (run, ms, ...rest) => {
    if (ms === api.approvalTimeoutMs('digital')) { expire = run; return realSetTimeout(() => {}, 0); }
    return realSetTimeout(run, ms, ...rest);
  };
  try {
    for (const [end, told] of [[() => expire(), /Confirmation request expired/], [(id) => assert.rejects(api.resolveDappRequest(id, false), /User rejected/), /User rejected/]]) {
      const { answer, id } = await opened('mfc_submitDigitalAssets', params);
      const site = assert.rejects(answer, told);
      const approval = assert.rejects(api.resolveDappRequest(id, true, undefined, undefined, PASSWORD), /expired or was already handled/);
      await end(id);
      await Promise.all([site, approval]);
      assert.equal(node.signed.length, 0);
    }
    // Two approvals of one request (two open views) sign once.
    const { answer, id } = await opened('mfc_submitDigitalAssets', params);
    const approvals = await Promise.allSettled([1, 2].map(() => api.resolveDappRequest(id, true, undefined, undefined, PASSWORD)));
    assert.deepEqual(approvals.map(({ status }) => status).sort(), ['fulfilled', 'rejected']);
    assert.equal((await answer).status, 'finalized');
    assert.equal(node.signed.length, 1);
  } finally {
    globalThis.setTimeout = realSetTimeout;
  }
});

test('a site that was disconnected gets nothing signed: open, during the password check, or while the request is prepared', async () => {
  const params = { address: main.address, assets: many(1) };
  const reconnect = async () => {
    const { id } = await opened('mfc_requestAccounts');
    await api.resolveDappRequest(id, true, main.id);
  };
  await api.selectAccount(main.id);
  let request = await opened('mfc_submitDigitalAssets', params);
  assert.equal(await api.disconnectSite(origin), true);
  await assert.rejects(request.answer, /disconnected in MFCoin Wallet/);
  await assert.rejects(api.resolveDappRequest(request.id, true, undefined, undefined, PASSWORD), /expired or was already handled/);
  await assert.rejects(call('mfc_submitDigitalAssets', params), /Connect this site in MFCoin Wallet first/);

  await reconnect();
  request = await opened('mfc_submitDigitalAssets', params);
  const approval = assert.rejects(api.resolveDappRequest(request.id, true, undefined, undefined, PASSWORD), /expired or was already handled/);
  await api.disconnectSite(origin);
  await approval;
  await assert.rejects(request.answer, /disconnected in MFCoin Wallet/);

  await reconnect();
  const before = popups.length;
  let go;
  let asked;
  const waiting = new Promise((next) => { asked = next; });
  const { remarkWithEvent } = node.api.tx.system;
  node.api.tx.system.remarkWithEvent = (arg) => {
    const dressed = remarkWithEvent(arg);
    return { ...dressed, paymentInfo: () => new Promise((next) => { go = () => next({ partialFee: node.fee }); asked(); }) };
  };
  const answer = call('mfc_submitDigitalAssets', params);
  answer.catch(() => {});
  await waiting;
  await api.disconnectSite(origin);
  go();
  await assert.rejects(answer, /disconnected in MFCoin Wallet/);
  assert.equal(popups.length, before, 'no window opens for it');
  assert.equal(node.signed.length, 0);
  node.api.tx.system.remarkWithEvent = remarkWithEvent;
  await reconnect();
});

test('a pending transaction of the account, and a network with two histories, stop the signature', async () => {
  const params = { address: main.address, assets: many(1) };
  const key = 'mfcoin.history.v1.mainnet';
  values.set(key, JSON.stringify([{ sender: main.accountId, status: 'pending' }]));
  const request = await opened('mfc_submitDigitalAssets', params);
  await assert.rejects(api.resolveDappRequest(request.id, true, undefined, undefined, PASSWORD), /already pending for this account/);
  values.delete(key);
  assert.equal(node.signed.length, 0);
  // The alarm check is the first thing in the shared signing step, before the key is read.
  const source = readFileSync('src/background/signature.ts', 'utf8');
  assert.match(source, /export async function signAndFinalize\([^\n]+\n  await assertNoAlarm\(\);\n  const secret = await readSecret/);
});

test('pending, failed and refused are reported as for document signatures', async () => {
  const expected = { silent: ['pending', undefined, null], failed: ['failed', /BadOrigin/, `0x${'cd'.repeat(32)}`], refused: ['pending', undefined, null] };
  for (const [outcome, [status, error, blockHash]] of Object.entries(expected)) {
    node.outcome = outcome;
    const { answer, id } = await opened('mfc_submitDigitalAssets', { address: main.address, assets: many(1) });
    await api.resolveDappRequest(id, true, undefined, undefined, PASSWORD);
    const result = await answer;
    assert.equal(result.status, status);
    assert.equal(result.blockHash, blockHash);
    assert.equal(result.extrinsicHash, TX_HASH);
    error ? assert.match(result.error, error) : assert.equal(result.error, undefined);
    // Pending and refused hold the account; every transaction of this test has the same hash.
    values.delete('mfcoin.history.v1.mainnet');
  }
});

test('a locked wallet neither previews nor signs', async () => {
  api.lockVault();
  for (const method of ['mfc_previewDigitalAssets', 'mfc_submitDigitalAssets']) await assert.rejects(call(method, { address: main.address, assets: many(1) }), /Unlock the wallet/);
});

test('the page bridge answers an unknown method instead of leaving the page waiting', () => {
  const bridge = readFileSync('src/content/bridge.ts', 'utf8');
  assert.match(bridge, /if \(!METHODS\.has\(message\.method\)\) \{\n\s+window\.postMessage\(\{[^\n]+error: 'Unsupported provider method' \}/);
});
