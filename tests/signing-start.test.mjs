import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { join, resolve } from 'node:path';
import { build } from 'esbuild';

// The real polkadot.js against one scripted node: the signature and the stored lifetime come from the same checked header.
const require = createRequire(import.meta.url);
const GENESIS = '0x1a468127d7396489006914e0b82cbf7638f0447b044b41e0b64a456e1be2be7e';
const outfile = join(process.env.MFC_TEST_BUILD, 'signing-start.cjs');
await build({
  stdin: { resolveDir: resolve('.'), loader: 'ts', contents: `
    export { ApiPromise } from '@polkadot/api';
    export { default as Keyring } from '@polkadot/keyring';
    export { waitReady } from '@polkadot/wasm-crypto';
    export { u8aToHex } from '@polkadot/util';
    export { signatureVerify } from '@polkadot/util-crypto';
    export { TypeRegistry } from '@polkadot/types';
    export { signingStart, SIGNED_EXTENSIONS, CHAIN_TYPES } from './src/background/chain';
    export { assertStartBlock, highestBlock } from './src/background/start-block';
    export { lifetime } from './src/background/lookup';` },
  outfile, bundle: true, platform: 'node', format: 'cjs', target: ['node20'], logLevel: 'error',
  define: { 'process.env.MFCOIN_NETWORK': '"mainnet"', 'process.env.MFCOIN_GENESIS_HASH': JSON.stringify(GENESIS), 'process.env.MFCOIN_RPC_URL': '"wss://example.invalid"' }
});
const w = require(outfile);
const metadata = `0x${gunzipSync(readFileSync(new URL('./fixtures/mainnet-125-metadata.scale.gz', import.meta.url))).toString('hex')}`;
const zero = `0x${'00'.repeat(32)}`;
const registry = new w.TypeRegistry();
const BEST = 480_000;
const headers = new Map();
const hashes = {};
for (let number = BEST - 20, parentHash = `0x${'aa'.repeat(32)}`; number <= BEST; number += 1) {
  const header = { parentHash, number: `0x${number.toString(16)}`, stateRoot: zero, extrinsicsRoot: zero, digest: { logs: [] } };
  parentHash = hashes[number] = registry.createType('Header', header).hash.toHex();
  headers.set(parentHash, header);
}
const claim = (number, parent = BEST - 1) => {
  const header = { ...headers.get(hashes[BEST]), parentHash: hashes[parent], number: `0x${number.toString(16)}` };
  hashes[number] = registry.createType('Header', header).hash.toHex();
  headers.set(hashes[number], header);
  return number;
};
/** The best block the node names. */
let head = BEST;
let final, lie, asked;
const runtime = { specName: 'mfcoin', implName: 'mfcoin', authoringVersion: 1, specVersion: 125, implVersion: 1, apis: [['0xdf6acb689907609b', 5], ['0x37e397fc7c91f5e4', 2]], transactionVersion: 1, stateVersion: 1 };
class Node extends EventEmitter {
  hasSubscriptions = true; isClonable = false; isConnected = true; stats = undefined;
  clone() { return this; } async connect() {} async disconnect() {}
  on(type, listener) { super.on(type, listener); if (type === 'connected') setImmediate(listener); return () => this.off(type, listener); }
  async subscribe(_type, method, params, listener) {
    asked?.push(method);
    if (method === 'state_subscribeStorage') setImmediate(() => listener(null, { block: hashes[BEST], changes: params[0].map((key) => [key, null]) }));
    return 1;
  }
  async unsubscribe() { return true; }
  async send(method, params) {
    asked?.push(method);
    switch (method) {
      case 'chain_getBlockHash': return params[0] === 0 ? GENESIS : hashes[BEST];
      case 'chain_getFinalizedHead': return hashes[final];
      case 'chain_getHeader': {
        const header = headers.get(params[0] ?? hashes[head]);
        return lie && params[0] ? { ...header, number: `0x${(Number(header.number) - 64).toString(16)}` } : header;
      }
      case 'state_getRuntimeVersion': return runtime;
      case 'state_getMetadata': return metadata;
      case 'system_chain': return 'MFCoin';
      case 'system_properties': return {};
      case 'rpc_methods': return { methods: ['chain_getBlock', 'chain_getHeader', 'chain_getBlockHash', 'chain_getFinalizedHead', 'state_getStorage', 'state_queryStorageAt', 'state_subscribeStorage', 'state_call', 'state_getMetadata', 'state_getRuntimeVersion', 'author_submitExtrinsic'] };
      case 'state_getStorage': return null;
      case 'state_queryStorageAt': return [{ block: hashes[BEST], changes: params[0].map((key) => [key, null]) }];
      default: throw new Error(`no ${method}`);
    }
  }
}
await w.waitReady();
const api = await w.ApiPromise.create({ provider: new Node(), types: w.CHAIN_TYPES, signedExtensions: w.SIGNED_EXTENSIONS, throwOnConnect: true, noInitWarn: true });
const pair = new w.Keyring({ type: 'sr25519' }).addFromUri('//Alice');
async function sign() {
  const { signingNumber, options } = await w.signingStart(api, w.u8aToHex(pair.publicKey));
  asked = [];
  const signed = await api.tx.balances.transferKeepAlive(`0x${'33'.repeat(32)}`, 1n).signAsync(pair, options);
  return { signed, signingNumber, ...w.lifetime(signed, signingNumber) };
}
/** The signature is valid only for the block the lifetime starts at: its hash is part of what was signed. */
function signedFrom(signed, blockHash) {
  const payload = api.registry.createType('ExtrinsicPayload', { method: signed.method.toHex(), era: signed.era, nonce: signed.nonce, tip: signed.tip, blockHash, genesisHash: GENESIS, specVersion: runtime.specVersion, transactionVersion: runtime.transactionVersion }, { version: 4 });
  return w.signatureVerify(payload.toU8a({ method: true }), signed.signature.toU8a(), pair.publicKey).isValid;
}

test('the lifetime starts at the last final block, whose hash is signed', async () => {
  final = BEST - 2; lie = false;
  const { signed, signingNumber, firstBlock, expiresAfter } = await sign();
  assert.deepEqual([signingNumber, firstBlock, expiresAfter], [final, final, final + 63]);
  assert.equal(signed.era.asMortalEra.birth(BEST), final);
  assert.equal(signedFrom(signed, hashes[final]), true);
  assert.equal(signedFrom(signed, hashes[final - 1]), false);
});

test('with finality far behind it starts at the parent of the best block', async () => {
  final = BEST - 6; lie = false;
  const { signed, firstBlock } = await sign();
  assert.equal(firstBlock, BEST - 1);
  assert.equal(signedFrom(signed, hashes[BEST - 1]), true);
});

test('a header with another number does not have the hash that was asked for: nothing is signed', async () => {
  final = BEST - 2; lie = true;
  await assert.rejects(sign(), /another block header/);
});

test('after the start block and the nonce are read, signing asks the node nothing', async () => {
  final = BEST - 2; lie = false;
  const { signed } = await sign();
  assert.equal(signed.nonce.toNumber(), 0);
  assert.deepEqual(asked, []);
});

test('a start block the network should not have yet is refused before anything is signed', async () => {
  lie = false; final = claim(4_000_000_000);
  await assert.rejects(sign(), /^Error: Nothing was signed: .* should not have yet\. Check the date of this device, then try again\./, 'above its own best block');
  head = claim(4_000_000_001, final);
  await assert.rejects(sign(), /should not have yet/, 'with a best block to match');
  final = BEST - 2;
  await assert.rejects(sign(), /should not have yet/, 'as the parent of such a best block');
  head = BEST;
  assert.equal((await sign()).signingNumber, final);
});

test('the limit follows the time, without a memory of its own', () => {
  const day = 86_400_000; const now = Date.UTC(2026, 11, 31, 1, 53);
  const real = (days) => 470_469 + days * 14_400; // a block every 6 s
  // A new wallet, one that was not used for months, and one release that is a year old: the real chain always fits,
  // also when blocks came 10 % faster all the time.
  for (const days of [0, 1, 30, 120, 365]) {
    const at = now + days * day;
    w.assertStartBlock(real(days), real(days) + 1, at);
    w.assertStartBlock(Math.floor(470_469 + days * 14_400 * 1.1), Infinity, at);
    assert.ok(w.highestBlock(at) - real(days) <= 43_200 + days * 2_880, 'days, not years, above it');
    assert.throws(() => w.assertStartBlock(w.highestBlock(at) + 1, Infinity, at), /should not have yet/);
  }
  // Finality stands still for weeks: the start is then a block near the best one, and the same limit holds.
  w.assertStartBlock(real(21) - 1, real(21), now + 21 * day);
  // A clock that is two days behind changes nothing yet.
  w.assertStartBlock(real(0), real(0), now - 2 * day);
  assert.throws(() => w.assertStartBlock(101, 100, now), /should not have yet/, 'above the best block');
  // A private network: only the best block counts.
  w.assertStartBlock(9_000_000, 9_000_000, now, `0x${'ee'.repeat(32)}`);
});
