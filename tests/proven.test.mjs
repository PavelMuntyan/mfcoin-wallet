import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const require = createRequire(import.meta.url);
const file = join(process.env.MFC_TEST_BUILD, 'proven.cjs');
// Since 0.7.30 a test build without MFCOIN_GENESIS_HASH is Testnet 2, which mfc-light pins.
// The unpinned case is a network mfc-light does not know, e.g. the stopped Testnet 115.
process.env.MFCOIN_GENESIS_HASH = '0xdb6842ad250eddde81a55be24cd1ef203bce74515ecca97eaac70fed44039092';
const { getProvenAssets, getProvenBalance, assertNoAlarm } = require(file);

test('a network without a pinned checkpoint is not called proven, and signing is not held up', async () => {
  assert.deepEqual(await getProvenBalance(`0x${'00'.repeat(32)}`), { status: 'unavailable' });
  assert.deepEqual(await getProvenAssets(`0x${'00'.repeat(32)}`, [1, 2]), [{ status: 'unavailable' }, { status: 'unavailable' }]);
  await assertNoAlarm();
});

test('a kept alarm stops signing and balances', async () => {
  delete require.cache[require.resolve(file)];
  // Capital letters are the same hash.
  process.env.MFCOIN_GENESIS_HASH = '0xFB9EB1E056D815DF2090D33F049D1E823430EB7D700CC12EB6949ACAC470382A';
  let kept = {};
  globalThis.chrome = { runtime: {}, storage: { local: { get: (key, reply) => reply({ [key]: kept[key] }) } } };
  const pinned = require(file);
  await pinned.assertNoAlarm();
  kept = new Proxy({}, { get: (_, key) => (String(key).endsWith('.alarm') ? 'two histories' : undefined) });
  await assert.rejects(pinned.assertNoAlarm(), /Two histories/);
  assert.deepEqual(await pinned.getProvenBalance(`0x${'00'.repeat(32)}`), { status: 'alarm' });
  assert.deepEqual(await pinned.getProvenAssets(`0x${'00'.repeat(32)}`, [1, 2]), [{ status: 'alarm' }, { status: 'alarm' }]);
});

test('all assets are one question, to the nodes of this build in turn', async () => {
  delete require.cache[require.resolve(file)];
  process.env.MFCOIN_GENESIS_HASH = '0xfb9eb1e056d815df2090d33f049d1e823430eb7d700cc12eb6949acac470382a';
  process.env.MFCOIN_RPC_URL = 'wss://node.example/ws, wss://second.example/ws';
  globalThis.chrome = { runtime: {}, storage: { local: { get: (key, reply) => reply({}) } } };
  const opened = [];
  const real = globalThis.WebSocket;
  globalThis.WebSocket = class { constructor(url) { opened.push(url); setTimeout(() => this.onclose()); } close() {} };
  // The bundle of this test does not know where the module is.
  globalThis.document = { baseURI: 'http://localhost/' };
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(readFileSync('public/mfc_light_web.wasm'));
  try {
    const answers = await require(file).getProvenAssets(`0x${'00'.repeat(32)}`, [1, 2, 3]);
    assert.deepEqual(answers.map((answer) => answer.status), ['unproven', 'unproven', 'unproven']);
    assert.match(answers[0].reason, /^wss:\/\/second\.example\/ws: /);
    assert.deepEqual(opened, ['wss://node.example/ws', 'wss://second.example/ws']);
  } finally {
    globalThis.WebSocket = real;
    globalThis.fetch = realFetch;
    delete globalThis.document;
    delete process.env.MFCOIN_RPC_URL;
  }
});

test('no transaction is signed while two histories of the network are known', () => {
  // Every file that signs a transaction, so that a new one cannot be forgotten.
  const signing = readdirSync('src/background').filter((file) => file.endsWith('.ts'))
    .map((file) => [file, readFileSync(`src/background/${file}`, 'utf8')])
    .filter(([, source]) => source.includes('.signAsync('));
  assert.ok(signing.length >= 4);
  for (const [file, source] of signing) {
    const guarded = source.split('  await assertNoAlarm();\n  const secret = await readSecret(').length - 1;
    assert.equal(guarded, 1, file);
    assert.equal(source.split('readSecret(').length - 1, guarded, file);
    assert.equal(source.split('.signAsync(').length - 1, guarded, file);
  }
});

test('a token amount that the Explorer made up is shown beside the proven one', () => {
  const { assetProofText } = require(join(process.env.MFC_TEST_BUILD, 'format.cjs'));
  const proof = { status: 'proven', balance: '9300', decimals: 2, symbol: 'TST', block: 5 };
  assert.equal(assetProofText(proof, '93 TST'), 'Proven by the validators at block 5');
  for (const shown of ['9,300 TST', '93 USDT', '94 TST']) assert.equal(assetProofText(proof, shown), 'Proven by the validators at block 5: 93 TST');
  assert.match(assetProofText({ status: 'unproven', reason: 'x' }, '93 TST'), /^Not proven/);
  assert.match(assetProofText({ status: 'alarm' }, '93 TST'), /^Not proven/);
  assert.equal(assetProofText({ status: 'unavailable' }, '93 TST'), '');
  assert.match(assetProofText(undefined, '93 TST'), /^Checking/);
});

test('one payment may be allowed despite the alarm: exactly one, and the alarm stays', async () => {
  delete require.cache[require.resolve(file)];
  process.env.MFCOIN_GENESIS_HASH = '0xfb9eb1e056d815df2090d33f049d1e823430eb7d700cc12eb6949acac470382a';
  let kept = {};
  globalThis.chrome = { runtime: {}, storage: { local: { get: (key, reply) => reply({ [key]: kept[key] }) } } };
  const pinned = require(file);
  await assert.rejects(pinned.allowOnePayment(), /no alarm/);
  kept = new Proxy({}, { get: (_, key) => (String(key).endsWith('.alarm') ? 'two histories' : undefined) });
  await assert.rejects(pinned.assertNoAlarm(), /Two histories/);
  await pinned.allowOnePayment();
  await pinned.assertNoAlarm();
  await assert.rejects(pinned.assertNoAlarm(), /Two histories/);
  assert.deepEqual(await pinned.getProvenBalance(`0x${'00'.repeat(32)}`), { status: 'alarm' });
});

test('a validator change the release cannot follow asks for an update; only a slow node is tried again', () => {
  delete require.cache[require.resolve(file)];
  const { failureOf } = require(file);
  const forced = failureOf({ kind: 'finality', message: 'wss://x: finality not proven: forced validator change: a new trusted checkpoint is needed' });
  assert.deepEqual(forced, { failure: { status: 'unproven', reason: 'wss://x: finality not proven: forced validator change: a new trusted checkpoint is needed', update: true }, retry: false });
  assert.equal(failureOf({ kind: 'finality', message: 'signed by an unknown validator set: no change was announced, or it was forced and needs a new checkpoint' }).failure.update, true);
  assert.equal(failureOf({ kind: 'finality', message: 'the block is not final yet' }).failure.update, undefined);
  assert.equal(failureOf({ kind: 'rpc', message: 'wss://x: time limit reached' }).retry, true);
  assert.equal(failureOf({ kind: 'rpc', message: 'wss://x: Connection refused' }).retry, false);
  assert.deepEqual(failureOf({ kind: 'fork', message: 'two' }), { failure: { status: 'alarm' }, retry: false });
});
