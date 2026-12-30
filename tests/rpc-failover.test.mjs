import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { join } from 'node:path';

// Roadmap 27, step 1: several RPC endpoints with automatic fallback, all pinned to the genesis.
const require = createRequire(import.meta.url);
const { WebSocketServer } = require('ws');
const PINNED = '0xdb6842ad250eddde81a55be24cd1ef203bce74515ecca97eaac70fed44039092';
const OTHER = `0x${'11'.repeat(32)}`;
const METADATA = `0x${gunzipSync(readFileSync(new URL('./fixtures/mainnet-125-metadata.scale.gz', import.meta.url))).toString('hex')}`;

/** A minimal Substrate JSON-RPC node: enough for ApiPromise.create and the genesis check. */
async function fakeNode(genesis) {
  const server = new WebSocketServer({ port: 0 });
  await new Promise((resolve) => server.once('listening', resolve));
  server.connections = 0;
  server.on('connection', (socket) => {
    server.connections += 1;
    socket.on('message', (data) => {
      const { id, method, params } = JSON.parse(String(data));
      const reply = (result) => socket.send(JSON.stringify({ jsonrpc: '2.0', id, result }));
      switch (method) {
        case 'rpc_methods': return reply({ version: 1, methods: ['chain_getBlockHash', 'chain_getHeader', 'state_getMetadata', 'state_getRuntimeVersion', 'system_chain', 'system_properties', 'state_subscribeRuntimeVersion'] });
        case 'chain_getBlockHash': return reply(params?.[0] === 0 ? genesis : `0x${'22'.repeat(32)}`);
        case 'state_getRuntimeVersion': return reply({ specName: 'mfcoin', implName: 'mfcoin', authoringVersion: 1, specVersion: 125, implVersion: 1, apis: [], transactionVersion: 1, stateVersion: 1 });
        case 'system_chain': return reply('MFCoin fake');
        case 'system_properties': return reply({ ss58Format: 42, tokenDecimals: 12, tokenSymbol: 'MFC' });
        case 'state_getMetadata': return reply(METADATA);
        case 'state_subscribeRuntimeVersion': return reply('sub-1');
        default: return socket.send(JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found' } }));
      }
    });
  });
  return server;
}

test('parseRpcEndpoints accepts a comma-separated list and refuses anything but WebSocket URLs', () => {
  process.env.MFCOIN_RPC_URL = 'ws://127.0.0.1:1';
  globalThis.chrome = { storage: { local: { get: (_key, callback) => callback({}), set: (_values, callback) => callback() } }, runtime: {} };
  const { parseRpcEndpoints } = require(join(process.env.MFC_TEST_BUILD, 'chain.cjs'));
  assert.deepEqual(parseRpcEndpoints('wss://a.example/ws, wss://b.example/ws,wss://a.example/ws'), ['wss://a.example/ws', 'wss://b.example/ws']);
  assert.throws(() => parseRpcEndpoints('https://a.example'), /Invalid RPC endpoint/);
  assert.throws(() => parseRpcEndpoints(' , '), /No RPC endpoint/);
});

test('getApi skips a dead endpoint and an endpoint of another chain, and uses the next good one', { timeout: 90_000 }, async () => {
  const dead = new WebSocketServer({ port: 0 }); // accepts the socket, never answers
  await new Promise((resolve) => dead.once('listening', resolve));
  let deadConnections = 0;
  dead.on('connection', () => { deadConnections += 1; });
  const foreign = await fakeNode(OTHER);
  const good = await fakeNode(PINNED);
  process.env.MFCOIN_RPC_URL = [dead, foreign, good].map((server) => `ws://127.0.0.1:${server.address().port}`).join(',');
  process.env.MFCOIN_GENESIS_HASH = PINNED;
  globalThis.chrome = { storage: { local: { get: (_key, callback) => callback({}), set: (_values, callback) => callback() } }, runtime: {} };
  // A fresh module instance reads the endpoint list of this test.
  const modulePath = join(process.env.MFC_TEST_BUILD, 'chain.cjs');
  delete require.cache[require.resolve(modulePath)];
  const { getApi, currentRpcEndpoint } = require(modulePath);

  const api = await getApi();
  assert.equal(api.genesisHash.toHex(), PINNED);
  assert.equal(currentRpcEndpoint(), `ws://127.0.0.1:${good.address().port}`);
  assert.ok(deadConnections > 0, 'the first endpoint was tried');
  assert.ok(foreign.connections > 0, 'the second endpoint was tried and refused for its genesis');

  // The next call reuses the good endpoint without going back to the dead one.
  const before = deadConnections;
  assert.equal(await getApi(), api);
  assert.equal(deadConnections, before);

  // The good endpoint stops: the wallet reconnects; with no other good endpoint it fails clearly.
  await api.disconnect();
  for (const client of good.clients) client.terminate();
  good.close();
  await assert.rejects(getApi(), /did not respond|genesis mismatch|No response|disconnected|Unable to connect/i);
  assert.equal(currentRpcEndpoint(), undefined);
  dead.close();
  foreign.close();
});

test('a balance read whose connection breaks half-way is asked once more; an error of the node itself is not', { timeout: 60_000 }, async () => {
  const node = await fakeNode(PINNED);
  let mode = 'break';
  let asked = 0;
  // The balance question: the first time the socket is cut before the answer.
  node.on('connection', (socket) => {
    const [answer] = socket.listeners('message');
    socket.removeAllListeners('message');
    socket.on('message', (data) => {
      const { id, method } = JSON.parse(String(data));
      if (!/^state_(getStorage|queryStorageAt|subscribeStorage)/.test(method)) return answer.call(socket, data);
      asked += 1;
      if (mode === 'break') { mode = 'answer'; return socket.terminate(); }
      if (mode === 'always') return socket.terminate();
      if (mode === 'refuse') return socket.send(JSON.stringify({ jsonrpc: '2.0', id, error: { code: 4003, message: 'State already discarded' } }));
      const free = `0x${'00'.repeat(16)}${'0050d6dc010000000000000000000000'}${'00'.repeat(48)}`;
      return method === 'state_subscribeStorage'
        ? socket.send(JSON.stringify({ jsonrpc: '2.0', id, result: 's1' })) || socket.send(JSON.stringify({ jsonrpc: '2.0', method: 'state_storage', params: { subscription: 's1', result: { block: PINNED, changes: [[JSON.parse(String(data)).params[0][0], free]] } } }))
        : socket.send(JSON.stringify({ jsonrpc: '2.0', id, result: method === 'state_getStorage' ? free : [{ block: PINNED, changes: [[JSON.parse(String(data)).params[0][0], free]] }] }));
    });
  });
  process.env.MFCOIN_RPC_URL = `ws://127.0.0.1:${node.address().port}`;
  process.env.MFCOIN_GENESIS_HASH = PINNED;
  const modulePath = join(process.env.MFC_TEST_BUILD, 'chain.cjs');
  delete require.cache[require.resolve(modulePath)];
  const { getApi, getBalance } = require(modulePath);
  const account = `0x${'42'.repeat(32)}`;

  assert.equal((await getBalance(account)).free, '8000000000');
  assert.equal(asked, 2, 'one question again after the break');

  mode = 'always'; asked = 0;
  await assert.rejects(getBalance(account), /disconnected from|WebSocket is not connected/);
  assert.equal(asked, 2, 'never more than one repeat');

  mode = 'refuse'; asked = 0;
  await assert.rejects(getBalance(account), /State already discarded/);
  assert.equal(asked, 1, 'a refusal of the node is shown at once');

  await (await getApi()).disconnect();
  for (const client of node.clients) client.terminate();
  node.close();
});
