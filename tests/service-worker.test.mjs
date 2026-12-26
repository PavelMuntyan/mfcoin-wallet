import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';

const require = createRequire(import.meta.url);
const { manageServiceWorker, isAndroidWallet } = require(join(process.env.MFC_TEST_BUILD, 'service-worker.cjs'));

const fakeContainer = (registrations = []) => {
  const calls = { registered: [], unregistered: 0 };
  return {
    calls,
    async register(url) { calls.registered.push(url); },
    async getRegistrations() { return registrations.map(() => ({ async unregister() { calls.unregistered += 1; return true; } })); }
  };
};

test('web build registers the shell service worker', async () => {
  const container = fakeContainer();
  assert.equal(await manageServiceWorker({ protocol: 'https:', hostname: 'mf.life' }, container), 'registered');
  assert.deepEqual(container.calls.registered, ['./service-worker.js']);
});

test('Android WebView registers no service worker and removes old ones and their caches', async () => {
  const container = fakeContainer([1, 2]);
  const deleted = [];
  const caches = { async keys() { return ['mfcoin-wallet-0.6.7', 'mfcoin-wallet-0.7.29', 'other']; }, async delete(name) { deleted.push(name); return true; } };
  const location = { protocol: 'https:', hostname: 'appassets.androidplatform.net' };
  assert.ok(isAndroidWallet(location));
  assert.equal(await manageServiceWorker(location, container, caches), 'removed');
  assert.deepEqual(container.calls.registered, []);
  assert.equal(container.calls.unregistered, 2);
  assert.deepEqual(deleted, ['mfcoin-wallet-0.6.7', 'mfcoin-wallet-0.7.29']);
});

test('extension pages and browsers without service workers are left alone', async () => {
  const container = fakeContainer();
  assert.equal(await manageServiceWorker({ protocol: 'chrome-extension:', hostname: 'abc' }, container), 'skipped');
  assert.equal(await manageServiceWorker({ protocol: 'https:', hostname: 'mf.life' }, undefined), 'skipped');
  assert.deepEqual(container.calls.registered, []);
});

test('service worker cache is named after the package version by the build', () => {
  const worker = readFileSync('public/service-worker.js', 'utf8');
  const build = readFileSync('scripts/build.mjs', 'utf8');
  assert.ok(worker.includes("const CACHE = 'mfcoin-wallet-__MFCOIN_WALLET_VERSION__';"));
  assert.doesNotMatch(worker, /mfcoin-wallet-\d/);
  assert.ok(build.includes("worker.replaceAll('__MFCOIN_WALLET_VERSION__', packageVersion)"));
});
