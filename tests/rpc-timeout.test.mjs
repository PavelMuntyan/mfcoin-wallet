import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { join } from 'node:path';

// Regression for 2026-12-10: an RPC that accepted the WebSocket but did not answer left
// ApiPromise.create pending forever, so every balance, history and transfer request hung.
test('getApi fails fast on an unresponsive RPC and reconnects on the next call', async () => {
  const require = createRequire(import.meta.url);
  const { WebSocketServer } = require('ws');
  const server = new WebSocketServer({ port: 0 });
  await new Promise((resolve) => server.once('listening', resolve));
  let connections = 0;
  server.on('connection', () => { connections += 1; });
  process.env.MFCOIN_RPC_URL = `ws://127.0.0.1:${server.address().port}`;
  globalThis.chrome = { storage: { local: { get: (_key, callback) => callback({}), set: (_values, callback) => callback() } }, runtime: {} };
  const unhandled = [];
  const onUnhandled = (error) => unhandled.push(error);
  process.on('unhandledRejection', onUnhandled);

  const { getApi } = require(join(process.env.MFC_TEST_BUILD, 'chain.cjs'));
  const started = Date.now();
  await assert.rejects(getApi(), /No response received from RPC endpoint|did not respond/);
  assert.ok(Date.now() - started < 40_000, 'getApi must not wait longer than the connect timeout');
  const before = connections;
  void getApi().catch(() => undefined);
  await new Promise((resolve) => setTimeout(resolve, 3_000));
  assert.ok(connections > before, 'The next call must open a new connection instead of reusing a stuck one');
  assert.deepEqual(unhandled, []);
  process.off('unhandledRejection', onUnhandled);
  server.close();
});

test('the wallet registers the AuthorizeCall signed extension', async () => {
  const { readFileSync } = await import('node:fs');
  assert.match(readFileSync('src/background/chain.ts', 'utf8'), /AuthorizeCall: \{ extrinsic: \{\}, payload: \{\} \}/);
});
