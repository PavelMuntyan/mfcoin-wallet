import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { build } from 'esbuild';
import { blake2AsHex } from '@polkadot/util-crypto';
import { TypeRegistry, Metadata, expandMetadata } from '@polkadot/types';

// Preview and signing of a token operation with real calls of the Main Net metadata; only the node is replaced.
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
const outfile = join(process.env.MFC_TEST_BUILD, 'asset-team-mainnet.cjs');
await build({
  stdin: {
    resolveDir: resolve('.'), loader: 'ts',
    contents: `export { getAssetHistory, previewAssetOperation, submitAssetOperation } from './src/background/assets';
      export { createVault, lockVault } from './src/background/vault';
      export { importPrivateKey } from './src/background/accounts';`
  },
  outfile, bundle: true, platform: 'node', format: 'cjs', target: ['node20'], logLevel: 'error',
  define: { 'process.env.MFCOIN_NETWORK': '"mainnet"', 'process.env.MFCOIN_GENESIS_HASH': JSON.stringify(GENESIS), 'process.env.MFCOIN_FINALITY_TIMEOUT_MS': '"150"', 'process.env.MFCOIN_LOCK_TIMEOUT_MS': '"600000"' },
  plugins: [{
    name: 'fake-node',
    setup(b) {
      b.onResolve({ filter: /^\.\/chain$/ }, () => ({ path: 'fake-node', namespace: 'fake-node' }));
      b.onLoad({ filter: /.*/, namespace: 'fake-node' }, () => ({
        resolveDir: resolve('src/background'), loader: 'ts',
        contents: `export * from ${JSON.stringify(resolve('src/background/chain.ts'))};
          export const getApi = async () => globalThis.__teamNode;
          export const openFreshApi = getApi;
          export const openSecondApi = getApi;
          export const getBalance = async () => ({ free: '5000000000000', existentialDeposit: '1000000000' });`
      }));
    }
  }]
});
const api = require(outfile);
const registry = new TypeRegistry();
const metadata = new Metadata(registry, `0x${gunzipSync(readFileSync(new URL('./fixtures/mainnet-125-metadata.scale.gz', import.meta.url))).toString('hex')}`);
registry.setMetadata(metadata);
const { tx } = expandMetadata(registry, metadata);

const hex = (value) => ({ toHex: () => value });
const BYTES = '0x280401';
const HASH = blake2AsHex(BYTES);
const ADMIN = `0x${'44'.repeat(32)}`;
const ZERO = `0x${'00'.repeat(32)}`;
let team;
let signed = [];
let refuse = false;
let blocks = {};
const dress = (call) => ({
  paymentInfo: async () => ({ partialFee: 1_000n }),
  signAsync: async () => {
    signed.push(call);
    return { hash: hex(HASH), send: async (listener) => {
      if (refuse) throw new Error('1010: Invalid Transaction');
      setImmediate(() => listener({ isFinalized: true, status: { asFinalized: hex(`0x${'cd'.repeat(32)}`) }, events: [{ event: 'success' }] }));
      return () => {};
    } };
  }
});
globalThis.__teamNode = {
  genesisHash: hex(GENESIS),
  tx: { assets: { create: () => assert.fail('not used'), setTeam: (...args) => dress(tx.assets.setTeam(...args)) } },
  query: { system: { account: async () => ({ nonce: 0 }) }, assets: {
    nextAssetId: () => assert.fail('not used'),
    asset: async () => ({ isNone: false, unwrap: () => ({ ...Object.fromEntries(Object.entries(team).map(([role, id]) => [role, hex(id)])), status: 'Live', supply: 5n, isSufficient: { isTrue: false } }) }),
    metadata: async () => ({ name: { toUtf8: () => 'Token' }, symbol: { toUtf8: () => 'TKN' }, decimals: { toNumber: () => 6 } })
  } },
  registry: { createType: (_type, value) => value }, 
  events: { system: { ExtrinsicSuccess: { is: (event) => event === 'success' }, ExtrinsicFailed: { is: () => false } }, transactionPayment: { TransactionFeePaid: { is: () => false } } },
  at: async () => ({ events: globalThis.__teamNode.events, query: { system: { events: async () => [{ phase: { isApplyExtrinsic: true, asApplyExtrinsic: 0 }, event: 'success' }] } } }),
  disconnect: async () => {},
  rpc: { chain: {
    getFinalizedHead: async () => hex(HASH),
    getHeader: async () => ({ hash: hex(HASH), number: { toNumber: () => 100 } }),
    getBlockHash: async (number) => hex(`0xblock${number}`),
    getBlock: { raw: async (hash) => ({ block: { header: { number: hash.slice('0xblock'.length) }, extrinsics: blocks[hash.slice('0xblock'.length)] || [] } }) }
  } }
};
after(() => api.lockVault());

let account;
const input = { operation: 'lockMint', assetId: '7' };
test('turning mint off clears only the issuer and keeps the admin and freezer', async () => {
  await api.createVault('correct horse battery staple');
  account = (await api.importPrivateKey('Test', `0x${'11'.repeat(32)}`)).accounts.find(({ name }) => name === 'Test');
  for (const [admin, freezer] of [[ADMIN, ZERO], [account.accountId, account.accountId]]) {
    team = { owner: account.accountId, issuer: account.accountId, admin, freezer };
    signed = [];
    const preview = await api.previewAssetOperation(account.accountId, input);
    assert.deepEqual([preview.admin, preview.freezer], [admin, freezer]);
    assert.equal((await api.submitAssetOperation(account.id, input, preview.fee, preview)).status, 'finalized');
    assert.equal(signed.length, 1);
    assert.deepEqual(signed[0].args.slice(1).map((role) => role.value.toHex()), [ZERO, admin, freezer]);
  }
});

test('a role that changed after review stops the signature', async () => {
  team = { owner: account.accountId, issuer: account.accountId, admin: ADMIN, freezer: ZERO };
  const preview = await api.previewAssetOperation(account.accountId, input);
  team = { ...team, freezer: ADMIN };
  signed = [];
  await assert.rejects(api.submitAssetOperation(account.id, input, preview.fee, preview), /changed after review/);
  assert.equal(signed.length, 0);
});

test('a token operation one node refused is recorded when it is in a block after all', async () => {
  const preview = await api.previewAssetOperation(account.accountId, input);
  refuse = true;
  const { status } = await api.submitAssetOperation(account.id, input, preview.fee, preview);
  assert.equal(status, 'pending', 'the word of one node does not settle it');
  const latest = async () => (await api.getAssetHistory(account.accountId)).assetEvents[0];
  blocks = { 100: [BYTES] };
  for (let i = 0; i < 50 && (await latest()).status !== 'finalized'; i += 1) await new Promise((next) => setTimeout(next, 10));
  const entry = await latest();
  assert.deepEqual([entry.status, entry.blockNumber, entry.error], ['finalized', 100, undefined]);
});
