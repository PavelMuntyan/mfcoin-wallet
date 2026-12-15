// Behavioral tests of the PQC background logic with mocked chain and chrome APIs (findings H04, M04.2, M07.3, L01).
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';

const require = createRequire(import.meta.url);
const values = new Map();
globalThis.localStorage = {
  getItem(key) { return values.has(key) ? values.get(key) : null; },
  setItem(key, value) { values.set(key, String(value)); },
  removeItem(key) { values.delete(key); }
};
const { installWebChrome } = require(`${process.env.MFC_TEST_BUILD}/chrome-shim.cjs`);
installWebChrome();
const bg = require(`${process.env.MFC_TEST_BUILD}/pqc-background-entry.cjs`);
bg.setWasmLoader(async () => readFileSync(new URL('../public/pqc/mldsa65-wallet.wasm', import.meta.url)));
after(() => bg.lockVault());

const PASSWORD = 'correct horse battery staple';
const none = { isSome: false };
const some = (n) => ({ isSome: true, unwrap: () => ({ toNumber: () => n }) });

let chainCalls = 0;
bg.setPqcApiSource(async () => {
  chainCalls += 1;
  throw new Error('NO CHAIN IN TEST');
});

let accounts;
test('setup: vault and two accounts', async () => {
  await bg.createVault(PASSWORD);
  await bg.importPrivateKey('First', `0x${'11'.repeat(32)}`);
  await bg.importPrivateKey('Second', `0x${'22'.repeat(32)}`);
  accounts = (await bg.getState()).accounts;
  assert.equal(accounts.length, 2);
});

test('unbind, finish recovery, recovery switch and next-index rotation refuse a wrong password before any chain access (M07.3)', async () => {
  const id = accounts[0].id;
  chainCalls = 0;
  await assert.rejects(bg.unbindPqcKey(id, 'wrong password'), /Incorrect password/);
  await assert.rejects(bg.finishPqcUnbind(id, ''), /Incorrect password/);
  await assert.rejects(bg.setPqcRecoveryAllowed(id, false, 'wrong password'), /Incorrect password/);
  await assert.rejects(bg.rotatePqcKey(id, { kind: 'nextIndex' }), /Incorrect password/, 'no password at all');
  assert.equal(chainCalls, 0, 'nothing reached the chain');
  // The right password passes the check and the action goes on to the chain.
  await assert.rejects(bg.unbindPqcKey(id, PASSWORD), /NO CHAIN IN TEST/);
  await assert.rejects(bg.setPqcRecoveryAllowed(id, true, PASSWORD), /NO CHAIN IN TEST/);
  await assert.rejects(bg.finishPqcUnbind(id, PASSWORD), /NO CHAIN IN TEST/);
  await assert.rejects(bg.rotatePqcKey(id, { kind: 'nextIndex' }, PASSWORD), /NO CHAIN IN TEST/);
  assert.equal(chainCalls, 4);
  // The confirmation to sign without the post-quantum key asks for the password too (V11-04).
  await assert.rejects(bg.allowPqcLegacyDowngrade(id, 'wrong password'), /Incorrect password/);
  await assert.rejects(bg.allowPqcLegacyDowngrade(id), /Incorrect password/, 'no password at all');
  assert.equal(chainCalls, 4, 'nothing reached the chain');
  await assert.rejects(bg.allowPqcLegacyDowngrade(id, PASSWORD), /NO CHAIN IN TEST/);
  assert.equal(chainCalls, 5);
  // A rotation to a new phrase is confirmed by its backup words instead.
  await assert.rejects(bg.rotatePqcKey(id, { kind: 'newPhrase', creationId: 'x', words: [] }), /NO CHAIN IN TEST/);
});

test('the password check refuses while the wallet is locked', async () => {
  bg.lockVault();
  await assert.rejects(bg.unbindPqcKey(accounts[0].id, PASSWORD), /Wallet is locked/);
  await bg.unlockVault(PASSWORD);
});

function signingApi({ pallet, bound }) {
  return {
    query: pallet ? { pqcKeys: { pqcKeys: async () => bound ? { isSome: true } : none } } : {},
    tx: pallet ? { pqcKeys: {} } : {}
  };
}

function recordingCall() {
  const calls = [];
  return { calls, call: { signAsync: async (pair, options) => { calls.push(options); return 'signed'; } } };
}

test('signForAccount refuses an Sr25519-only signature when the wallet saw the key bound (M04.2)', async () => {
  const account = accounts[0];
  const pair = {};
  // No PQC phrase stored: a legacy account signs with Sr25519, mortal.
  let { calls, call } = recordingCall();
  assert.equal(await bg.signForAccount(signingApi({ pallet: true, bound: false }), account, pair, call, '0xbb'), 'signed');
  assert.deepEqual(calls, [{ blockHash: '0xbb', era: 64 }]);

  await bg.storeSecret(`pqc.${account.id}`, account.accountId, JSON.stringify({ v: 1, phrase: 'zoo '.repeat(23) + 'vote', index: 0, expectHybrid: true }));
  for (const api of [signingApi({ pallet: true, bound: false }), signingApi({ pallet: false })]) {
    ({ calls, call } = recordingCall());
    await assert.rejects(bg.signForAccount(api, account, pair, call, '0xbb'), /not active on chain/);
    assert.equal(calls.length, 0, 'nothing was signed');
  }

  // After the user's confirmation (expectHybrid cleared) the legacy signature is allowed again.
  await bg.storeSecret(`pqc.${account.id}`, account.accountId, JSON.stringify({ v: 1, phrase: 'zoo '.repeat(23) + 'vote', index: 0, expectHybrid: false }));
  ({ calls, call } = recordingCall());
  assert.equal(await bg.signForAccount(signingApi({ pallet: true, bound: false }), account, pair, call, '0xbb'), 'signed');
});

test('eraAt starts the era at the finalized head unless a block is given (L01)', async () => {
  const asked = [];
  const api = {
    rpc: { chain: {
      getFinalizedHead: async () => ({ toHex: () => '0xfinal' }),
      getHeader: async (hash) => { asked.push(hash); return { number: { toNumber: () => (hash === '0xfinal' ? 100 : 105) }, hash: `${hash}-header` }; }
    } },
    createType: (type, value) => ({ type, value })
  };
  const era = await bg.eraAt(api);
  assert.deepEqual(asked, ['0xfinal'], 'never the best head');
  assert.equal(era.number, 100);
  assert.equal(era.eraHash, '0xfinal-header');
  assert.deepEqual(era.era, { type: 'ExtrinsicEra', value: { current: 100, period: 64 } });
  assert.equal((await bg.eraAt(api, '0xgiven')).number, 105);
});

test('transfers start their era at the finalized head while finality keeps up, else at the best block (V11-01)', async () => {
  const api = (best, finalized) => ({ rpc: { chain: {
    getFinalizedHead: async () => ({ toHex: () => '0xfinal' }),
    getHeader: async (hash) => ((hash?.toHex ? hash.toHex() : hash) === '0xfinal'
      ? { number: { toNumber: () => finalized }, hash: { toHex: () => '0xfinal' } }
      : { number: { toNumber: () => best }, hash: { toHex: () => '0xbest' } })
  } } });
  assert.equal(await bg.signingBlockHash(api(100, 100)), '0xfinal');
  assert.equal(await bg.signingBlockHash(api(131, 100)), '0xfinal', 'lag 31 < 32');
  assert.equal(await bg.signingBlockHash(api(132, 100)), '0xbest', 'lag 32: half the 64-block window');
  assert.equal(await bg.signingBlockHash(api(400, 100)), '0xbest', 'finality stalled');
});

test('wallet source: transfers and asset stages take the era block from signingBlockHash (V11-01)', () => {
  for (const file of ['chain.ts', 'assets.ts']) {
    const source = readFileSync(new URL(`../src/background/${file}`, import.meta.url), 'utf8');
    assert.match(source, /const signingHash = await signingBlockHash\(api\);/, file);
    assert.doesNotMatch(source, /getBlockHash\(\)/, file);
  }
});

function alertsApi(state) {
  return {
    query: { pqcKeys: { pendingUnbind: Object.assign(async () => none, {
      multi: async (ids) => { state.queries += 1; return ids.map((id) => (state.pending[id] === undefined ? none : some(state.pending[id]))); }
    }) } },
    rpc: { chain: { getHeader: async () => ({ number: { toNumber: () => 400 } }) } }
  };
}

test('the background watch sets the badge and notifies once per (account, request block) without an unlocked vault (H04a)', async () => {
  const alarms = [];
  const alarmListeners = [];
  const badge = [];
  const notified = [];
  globalThis.chrome.alarms = {
    get: async (name) => alarms.find((alarm) => alarm.name === name),
    create: async (name, info) => { alarms.push({ name, ...info }); },
    onAlarm: { addListener: (listener) => alarmListeners.push(listener) }
  };
  globalThis.chrome.action = {
    setBadgeText: async ({ text }) => badge.push(text),
    setBadgeBackgroundColor: async () => undefined,
    setTitle: async () => undefined
  };
  globalThis.chrome.notifications = {
    create: async (id, options) => notified.push({ id, options }),
    clear: async () => undefined,
    onClicked: { addListener() {} }
  };

  bg.installPqcWatch();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(alarms.length, 1);
  assert.equal(alarms[0].name, bg.PQC_WATCH_ALARM);
  assert.equal(alarms[0].periodInMinutes, bg.PQC_WATCH_PERIOD_MINUTES);
  bg.installPqcWatch();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(alarms.length, 1, 'a service-worker restart does not reset the running alarm');

  const state = { pending: {}, queries: 0 };
  bg.setPqcApiSource(async () => alertsApi(state));
  bg.lockVault();
  const [first, second] = accounts;

  state.pending[second.accountId] = 500;
  for (const listener of alarmListeners) listener({ name: 'something.else' });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(state.queries, 0, 'other alarms are ignored');
  alarmListeners[0]({ name: bg.PQC_WATCH_ALARM });
  while (notified.length === 0) await new Promise((resolve) => setImmediate(resolve));
  assert.equal(badge.at(-1), '!');
  assert.equal(notified.length, 1);
  assert.match(notified[0].options.message, /Second: the post-quantum key will be removed from block 500/);

  await bg.runPqcWatch();
  await bg.runPqcWatch();
  assert.equal(state.queries, 3, 'the watch never uses the dashboard cache');
  assert.equal(notified.length, 1, 'same request: no second notification');

  state.pending[first.accountId] = 700;
  await bg.runPqcWatch();
  assert.equal(notified.length, 2, 'a request on another account notifies');

  delete state.pending[second.accountId];
  await bg.runPqcWatch();
  assert.equal(badge.at(-1), '!', 'one request still pending');
  state.pending[second.accountId] = 900;
  await bg.runPqcWatch();
  assert.equal(notified.length, 3, 'a new request (other block) notifies again');

  state.pending = {};
  const result = await bg.runPqcWatch();
  assert.deepEqual(result.alerts, []);
  assert.equal(badge.at(-1), '', 'badge cleared');

  // A chain without the pallet clears the badge and notifies nothing.
  bg.setPqcApiSource(async () => ({ query: {}, rpc: { chain: {} } }));
  assert.equal((await bg.runPqcWatch()).supported, false);
  assert.equal(badge.at(-1), '');
  assert.equal(notified.length, 3);
  await bg.unlockVault(PASSWORD);
});

test('a failed background check shows a grey "?", a click opens the popup, and the browser start runs a check (H04a)', async () => {
  const badge = [];
  let current = '';
  let popups = 0;
  const clickListeners = [];
  const startupListeners = [];
  globalThis.chrome.alarms = { get: async () => ({ name: bg.PQC_WATCH_ALARM }), create: async () => undefined, onAlarm: { addListener() {} } };
  globalThis.chrome.action = {
    setBadgeText: async ({ text }) => { current = text; badge.push(text); },
    getBadgeText: async () => current,
    setBadgeBackgroundColor: async () => undefined,
    setTitle: async () => undefined,
    openPopup: async () => { popups += 1; }
  };
  globalThis.chrome.notifications = { create: async () => undefined, clear: async () => undefined, onClicked: { addListener: (l) => clickListeners.push(l) } };
  const runtime = globalThis.chrome.runtime;
  const hadStartup = 'onStartup' in runtime;
  runtime.onStartup = { addListener: (l) => startupListeners.push(l) };
  globalThis.chrome.tabs = { create: async () => { throw new Error('the wallet UI must not open in a tab'); } };

  bg.installPqcWatch();
  let queries = 0;
  bg.setPqcApiSource(async () => { queries += 1; throw new Error('RPC down'); });
  await assert.rejects(bg.runPqcWatch(), /RPC down/);
  assert.equal(badge.at(-1), '?', 'a failed check is visible, not an empty badge');
  // A red alert already shown is not replaced by the grey "?".
  current = '!';
  await assert.rejects(bg.runPqcWatch());
  assert.equal(current, '!');

  assert.equal(startupListeners.length, 1);
  const before = queries;
  startupListeners[0]();
  while (queries === before) await new Promise((resolve) => setImmediate(resolve));

  clickListeners.at(-1)('mfcoin.pqc.recovery:0xabc:5');
  clickListeners.at(-1)('some.other.notification');
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(popups, 1, 'our notification opens the popup; others are ignored');
  delete globalThis.chrome.tabs;
  if (!hadStartup) delete runtime.onStartup;
});

test('without chrome.alarms, action and notifications (web and Android build) the watch is skipped', async () => {
  delete globalThis.chrome.alarms;
  delete globalThis.chrome.action;
  delete globalThis.chrome.notifications;
  assert.doesNotThrow(() => bg.installPqcWatch());
  await bg.reportPqcAlerts({ supported: true, bestNumber: 1, alerts: [{ id: 'a', accountId: '0x00', name: 'A', pendingUnbind: 5 }] });
});

// A storage map with paged reads, like api.query.x.y.entriesPaged / keysPaged.
function pagedMap(entries, pageCalls = []) {
  const keyHex = (i) => `0x${i.toString(16).padStart(8, '0')}`;
  const withKeys = entries.map(([key, value], i) => [{ ...key, toHex: () => keyHex(i) }, value]);
  const page = ({ pageSize, startKey }) => {
    pageCalls.push(pageSize);
    const from = startKey === undefined ? 0 : withKeys.findIndex(([key]) => key.toHex() === startKey) + 1;
    return withKeys.slice(from, from + pageSize);
  };
  return {
    entriesPaged: async (options) => page(options),
    keysPaged: async (options) => page(options).map(([key]) => key)
  };
}

test('pre-bind rights: proxies, asset roles, approvals and multisig approvals are found, by bytes and in pages (H05, N6)', async () => {
  const who = accounts[0].accountId;
  const other = `0x${'33'.repeat(32)}`;
  // Chain values as bytes; the hex form is upper case so a string comparison with the stored id would miss them.
  const account = (hex) => ({ toU8a: () => Uint8Array.from(Buffer.from(hex.slice(2), 'hex')), toHex: () => `0x${hex.slice(2).toUpperCase()}` });
  const key = (...args) => ({ args: args.map((arg) => (typeof arg === 'number' ? { toString: () => String(arg) } : arg)) });
  const details = (owner, admin, issuer, freezer) => ({ isSome: true, unwrap: () => ({ owner: account(owner), admin: account(admin), issuer: account(issuer), freezer: account(freezer) }) });
  // 1203 assets: more than the old limit of 100 and more than two pages; the roles sit on the last page.
  const assets = Array.from({ length: 1200 }, (_, i) => [key(1000 + i), details(other, other, other, other)]);
  assets.push([key(7), details(who, other, who, other)], [key(8), details(other, other, other, other)], [key(9), details(other, who, other, who)]);
  const approvals = [[key(8, account(who), account(other)), {}], [key(8, account(other), account(who)), {}]];
  const hash = (n) => ({ toHex: () => `0x${String(n).repeat(64)}` });
  const multisigs = [
    [key(account(other), hash(1)), { isSome: true, unwrap: () => ({ approvals: [account(other), account(who)] }) }],
    [key(account(other), hash(2)), { isSome: true, unwrap: () => ({ approvals: [account(other)] }) }]
  ];
  const assetPages = [];
  const api = { query: {
    proxy: { proxies: async (id) => (id === who ? [[{}, {}], 0] : [[], 0]) },
    assets: { asset: pagedMap(assets, assetPages), approvals: pagedMap(approvals) },
    multisig: { multisigs: pagedMap(multisigs) }
  } };
  bg.setPqcApiSource(async () => api);
  assert.deepEqual(await bg.pqcPreBindRights(accounts[0].id), {
    proxies: 2,
    assetRoles: [{ assetId: 7, roles: ['owner', 'issuer'] }, { assetId: 9, roles: ['admin', 'freezer'] }],
    approvals: [{ assetId: 8, delegate: other }],
    multisigApprovals: [{ multisig: other, callHash: `0x${'1'.repeat(64)}`, approvals: 2 }],
    assetScan: { checked: 1203, complete: true },
    approvalScan: { checked: 2, complete: true },
    multisigScan: { checked: 2, complete: true }
  });
  assert.deepEqual(assetPages, [500, 500, 500], 'assets are read in pages of 500');

  // The hard bound: the scan stops, keeps what it found and says how many entries it checked.
  const many = Array.from({ length: bg.PRE_BIND_SCAN_LIMIT + 5 }, (_, i) => [key(i), i === 3 ? details(who, other, other, other) : details(other, other, other, other)]);
  bg.setPqcApiSource(async () => ({ query: { assets: { asset: pagedMap(many) } } }));
  const bounded = await bg.pqcPreBindRights(accounts[0].id);
  assert.deepEqual(bounded.assetRoles, [{ assetId: 3, roles: ['owner'] }]);
  assert.deepEqual(bounded.assetScan, { checked: bg.PRE_BIND_SCAN_LIMIT, complete: false });
  // Exactly at the bound with nothing after it is complete.
  bg.setPqcApiSource(async () => ({ query: { assets: { asset: pagedMap(many.slice(0, bg.PRE_BIND_SCAN_LIMIT)) } } }));
  assert.deepEqual((await bg.pqcPreBindRights(accounts[0].id)).assetScan, { checked: bg.PRE_BIND_SCAN_LIMIT, complete: true });

  bg.setPqcApiSource(async () => ({ query: {} }));
  assert.deepEqual(await bg.pqcPreBindRights(accounts[0].id), { proxies: null, assetRoles: null, approvals: null, multisigApprovals: null, assetScan: null, approvalScan: null, multisigScan: null }, 'not checked without the pallets');
});

test('pre-bind rights compare account ids as bytes whatever form the wallet stored (N6)', async () => {
  const hex = accounts[0].accountId;
  const bytes = Buffer.from(hex.slice(2), 'hex');
  const same = (value) => assert.ok(Buffer.from(bg.accountIdBytes(value)).equals(bytes), value);
  same(hex);
  same(hex.toUpperCase().replace('0X', '0x'));
  same(accounts[0].address);
  same(bg.encodeSs58(hex, 42));
  assert.throws(() => bg.accountIdBytes('0x1234'));
});

test('a stored PQC phrase cannot be imported as an account phrase or private key (M07.2)', async () => {
  const phrase = 'abandon amount liar amount expire adjust cage candy arch gather drum bullet absurd math era live bid rhythm alien crouch range attend journey unaware';
  const account = accounts[1];
  await bg.storeSecret(`pqc.${account.id}`, account.accountId, JSON.stringify({ v: 1, phrase, index: 0 }));
  await assert.rejects(bg.assertNotPqcPrivateKey(`0x${'000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f'}`), /entropy of a post-quantum phrase/);
  await assert.rejects(bg.assertNotPqcPhrase(phrase.toUpperCase()), /post-quantum phrase/);
  await bg.assertNotPqcPrivateKey(`0x${'44'.repeat(32)}`);
});

test('the extension manifest grants alarms and notifications for the background watch', () => {
  const manifest = JSON.parse(readFileSync(new URL('../public/manifest.json', import.meta.url), 'utf8'));
  assert.ok(manifest.permissions.includes('alarms'));
  assert.ok(manifest.permissions.includes('notifications'));
});
