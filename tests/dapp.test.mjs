import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const values = new Map();
globalThis.localStorage = {
  getItem(key) { return values.has(key) ? values.get(key) : null; },
  setItem(key, value) { values.set(key, String(value)); },
  removeItem(key) { values.delete(key); }
};
const { installWebChrome } = require(`${process.env.MFC_TEST_BUILD}/chrome-shim.cjs`);
installWebChrome();
const popups = [];
globalThis.chrome.runtime.getURL = path => `chrome-extension://mfc-test/${path}`;
globalThis.chrome.windows = {
  getCurrent: async () => ({ id: 42 }),
  onRemoved: { addListener() {} }
};
globalThis.chrome.sidePanel = {
  async open(options) {
    popups.push(options);
  }
};
globalThis.chrome.tabs = {
  create: async options => {
    popups.push(options);
    return { windowId: 42 };
  },
  onRemoved: { addListener() {} }
};
const api = require(`${process.env.MFC_TEST_BUILD}/dapp-test-api.cjs`);
const origin = 'https://mf.life';
const senderUrl = 'https://mf.life/tokens/';
after(() => api.lockVault());

test('dApp exposes only the network before account approval', async () => {
  const network = await api.handleDappRequest({ origin, method: 'mfc_getNetwork' }, senderUrl);
  assert.equal(network.network, 'testnet');
  assert.ok(network.methods.includes('mfc_submitTokenMetadata'));
  await api.createVault('correct horse battery staple');
  await api.importPrivateKey('Main account', `0x${'11'.repeat(32)}`);
  assert.deepEqual(await api.handleDappRequest({ origin, method: 'mfc_getAccounts' }, senderUrl), []);
});

test('account sharing requires explicit approval and can be revoked', async () => {
  const pending = api.handleDappRequest({ origin, method: 'mfc_requestAccounts' }, senderUrl);
  while (popups.length === 0) await new Promise(resolve => setImmediate(resolve));
  assert.equal(popups.length, 1);
  const id = popups[0].path.split('/').pop();
  assert.ok(popups[0].path.startsWith('sidepanel.html#/dapp/'));
  const confirmation = await api.getPendingDappRequest(id);
  assert.equal(confirmation.kind, 'connect');
  assert.equal(confirmation.origin, origin);
  const accounts = await api.resolveDappRequest(id, true, confirmation.account.id);
  assert.equal(accounts.length, 1);
  assert.equal(accounts[0].address.startsWith('tmfcx1'), true);
  assert.equal(accounts[0].secretPhrase, undefined);
  assert.equal(accounts[0].privateKey, undefined);
  assert.equal((await api.handleDappRequest({ origin, method: 'mfc_getAccounts' }, senderUrl)).length, 1);
  assert.equal(await pending, accounts);
  assert.equal(await api.handleDappRequest({ origin, method: 'mfc_disconnect' }, senderUrl), true);
  assert.deepEqual(await api.handleDappRequest({ origin, method: 'mfc_getAccounts' }, senderUrl), []);
  api.lockVault();
});

test('Settings: the connected site, and a disconnection with a request open', async () => {
  await api.unlockVault('correct horse battery staple');
  const open = async (method, params) => {
    const before = popups.length;
    const answer = api.handleDappRequest({ origin, method, params }, senderUrl);
    answer.catch(() => {});
    while (popups.length === before) await new Promise(resolve => setImmediate(resolve));
    return { answer, id: popups.at(-1).path.split('/').pop() };
  };
  const connect = async () => {
    const { id } = await open('mfc_requestAccounts');
    await api.resolveDappRequest(id, true, (await api.getPendingDappRequest(id)).account.id);
  };
  assert.equal(await api.getConnectedSite(), null);
  await connect();
  assert.deepEqual(await api.getConnectedSite(), { origin, accountName: 'Main account' });
  // By the wallet and by the site itself: the same end for what is still open.
  for (const disconnect of [() => api.disconnectSite(origin), () => api.handleDappRequest({ origin, method: 'mfc_disconnect' }, senderUrl)]) {
    if (!await api.getConnectedSite()) await connect();
    const { answer, id } = await open('mfc_proveAccounts', { profile: 'user-1', challenge: 'c'.repeat(32) });
    assert.equal(await disconnect(), true);
    await assert.rejects(answer, /disconnected in MFCoin Wallet/);
    await assert.rejects(api.getPendingDappRequest(id), /expired or was already handled/);
    await assert.rejects(api.resolveDappRequest(id, true), /expired or was already handled/);
    assert.equal(await api.getConnectedSite(), null);
    assert.deepEqual(await api.handleDappRequest({ origin, method: 'mfc_getAccounts' }, senderUrl), []);
  }
  await assert.rejects(api.disconnectSite('https://example.com'), /not allowed/);
  api.lockVault();
});

test('provider rejects origin spoofing and unapproved sites', async () => {
  await assert.rejects(api.handleDappRequest({ origin, method: 'mfc_getNetwork' }, 'https://example.com'), /origin mismatch/);
  // D-13: other sections of mf.life get no provider, even with the right origin.
  for (const url of ['https://mf.life/', 'https://mf.life/mainnet-explorer/', 'https://mf.life/passport/x', 'https://mf.life/accounts/', 'https://mf.life/account']) {
    await assert.rejects(api.handleDappRequest({ origin, method: 'mfc_getNetwork' }, url), /page is not allowed/);
  }
  await api.handleDappRequest({ origin, method: 'mfc_getNetwork' }, 'https://mf.life/account/?tab=wallets');
  await assert.rejects(api.handleDappRequest({ origin: 'https://example.com', method: 'mfc_getNetwork' }, 'https://example.com'), /not allowed/);
});


test('a second confirmation cannot replace the active request', async () => {
  const before = popups.length;
  const first = api.handleDappRequest({ origin, method: 'mfc_requestAccounts' }, senderUrl);
  while (popups.length === before) await new Promise(resolve => setImmediate(resolve));
  const id = popups.at(-1).path.split('/').pop();
  await assert.rejects(
    api.handleDappRequest({ origin, method: 'mfc_requestAccounts' }, senderUrl),
    /Another wallet confirmation is already pending/
  );
  await assert.rejects(api.resolveDappRequest(id, false), /User rejected/);
  await assert.rejects(first, /User rejected/);
});

test('the worker is kept active while a confirmation is open, and only then', async (t) => {
  let calls = 0;
  const { getPlatformInfo } = chrome.runtime;
  chrome.runtime.getPlatformInfo = () => { calls += 1; return Promise.resolve({}); };
  t.after(() => { chrome.runtime.getPlatformInfo = getPlatformInfo; });
  t.mock.timers.enable({ apis: ['setInterval'] });
  const before = popups.length;
  const answer = api.handleDappRequest({ origin, method: 'mfc_requestAccounts' }, senderUrl);
  while (popups.length === before) await new Promise(resolve => setImmediate(resolve));
  const id = popups.at(-1).path.split('/').pop();
  t.mock.timers.tick(60_000);
  assert.equal(calls, 3);
  await assert.rejects(api.resolveDappRequest(id, false), /rejected/);
  await assert.rejects(answer, /rejected/);
  t.mock.timers.tick(60_000);
  assert.equal(calls, 3);
});

test('account proof: one approval signs the fixed proof text with every signing account, never watch-only ones', async () => {
  const { signatureVerify, cryptoWaitReady } = await import('@polkadot/util-crypto');
  await cryptoWaitReady();
  await api.unlockVault('correct horse battery staple');
  await api.importPrivateKey('Second account', `0x${'22'.repeat(32)}`);
  const watched = api.encodeAddress('tmfcx', `0x${'33'.repeat(32)}`);
  const walletState = await api.addWatchOnly('Watched', watched, 'testnet');
  assert.ok(walletState.accounts.some(account => account.kind === 'watchOnly' && account.address === watched));
  await assert.rejects(api.handleDappRequest({ origin, method: 'mfc_proveAccounts', params: { profile: 'x', challenge: 'short' } }, senderUrl), /Invalid challenge/);
  await assert.rejects(api.handleDappRequest({ origin, method: 'mfc_proveAccounts', params: { profile: 'a b', challenge: 'c'.repeat(32) } }, senderUrl), /Invalid profile/);

  const before = popups.length;
  const request = { profile: 'user-123', challenge: 'abcDEF_123.xyz-0123456789' };
  const pending = api.handleDappRequest({ origin, method: 'mfc_proveAccounts', params: request }, senderUrl);
  while (popups.length === before) await new Promise(resolve => setImmediate(resolve));
  assert.ok(popups.at(-1).path.startsWith('sidepanel.html#/dapp/prove/'));
  const id = popups.at(-1).path.split('/').pop();
  const confirmation = await api.getPendingDappRequest(id);
  assert.equal(confirmation.kind, 'prove');
  assert.deepEqual(confirmation.proof, request);
  assert.ok(confirmation.accounts.length >= 2);
  assert.ok(confirmation.accounts.every(account => account.kind !== 'watchOnly'));
  assert.ok(!confirmation.accounts.some(account => account.address === watched));
  const proofs = await api.resolveDappRequest(id, true);
  assert.equal(await pending, proofs);
  assert.equal(proofs.length, confirmation.accounts.length);
  for (const proof of proofs) {
    assert.ok(proof.address.startsWith('tmfcx1'));
    const message = api.accountProofMessage(origin, 'testnet', request, proof.address);
    assert.equal(message, `MFCoin account proof\nSite: https://mf.life\nNetwork: testnet\nProfile: user-123\nAddress: ${proof.address}\nChallenge: ${request.challenge}`);
    assert.equal(signatureVerify(`<Bytes>${message}</Bytes>`, proof.signature, proof.accountId).isValid, true);
    assert.equal(signatureVerify(`<Bytes>${message.replace('user-123', 'user-124')}</Bytes>`, proof.signature, proof.accountId).isValid, false);
    assert.equal(proof.secretPhrase, undefined);
  }
  // D-07: the user picks which accounts to link; ids that were not offered are ignored.
  const second = api.handleDappRequest({ origin, method: 'mfc_proveAccounts', params: request }, senderUrl);
  const beforeSecond = popups.length;
  while (popups.length === beforeSecond) await new Promise(resolve => setImmediate(resolve));
  const secondId = popups.at(-1).path.split('/').pop();
  const offered = (await api.getPendingDappRequest(secondId)).accounts;
  const picked = await api.resolveDappRequest(secondId, true, undefined, [offered[1].id, 'not-offered']);
  assert.equal(await second, picked);
  assert.deepEqual(picked.map(proof => proof.address), [offered[1].address]);
  const third = api.handleDappRequest({ origin, method: 'mfc_proveAccounts', params: request }, senderUrl);
  const beforeThird = popups.length;
  while (popups.length === beforeThird) await new Promise(resolve => setImmediate(resolve));
  third.catch(() => {});
  await assert.rejects(api.resolveDappRequest(popups.at(-1).path.split('/').pop(), true, undefined, []), /at least one account/);
  await assert.rejects(third, /at least one account/);
  api.lockVault();
});

test('MFSIG-1: the wallet writes only the fixed remark from validated identifiers', async () => {
  const uuid = '3f2b8c1e-9a4d-4e6f-8b2a-1c3d5e7f9a0b';
  const hash = 'ab'.repeat(32);
  assert.equal(api.signatureRemark({ kind: 'certificate', certificate: uuid }), `MFSIG1:CERT:${uuid}`);
  assert.equal(api.signatureRemark({ kind: 'document', certificate: uuid, sha256: hash }), `MFSIG1:DOC:${uuid}:${hash}`);
  assert.equal(api.SIGNATURE_CERTIFICATE_FEE, 10_000_000_000n);
  assert.throws(() => api.signatureRemark({ kind: 'document', certificate: uuid, sha256: 'AB'.repeat(32) }), /Invalid document hash/);
  assert.throws(() => api.parseSignatureRequest('certificate', { address: 'x', certificate: uuid.toUpperCase() }), /Invalid certificate/);
  assert.throws(() => api.parseSignatureRequest('certificate', { address: 'x', certificate: '3f2b8c1e-9a4d-1e6f-8b2a-1c3d5e7f9a0b' }), /Invalid certificate/);
  assert.throws(() => api.parseSignatureRequest('document', { address: 'x', certificate: uuid, sha256: 'zz' }), /Invalid document hash/);
  const parsed = api.parseSignatureRequest('document', { address: 'x', certificate: uuid, sha256: hash, fileName: 'contract‮.pdf\n' + 'a'.repeat(300), extra: 'ignored' });
  assert.equal(parsed.fileName.includes('‮'), false);
  assert.equal(parsed.fileName.includes('\n'), false);
  assert.equal(parsed.fileName.length, 160);
  assert.equal(parsed.extra, undefined);
  assert.equal(api.parseSignatureRequest('document', { address: 'x', certificate: uuid, sha256: hash }).fileName, 'Unnamed file');

  const network = await api.handleDappRequest({ origin, method: 'mfc_getNetwork' }, senderUrl);
  assert.ok(network.methods.includes('mfc_requestSignatureCertificate'));
  assert.ok(network.methods.includes('mfc_signDocument'));
  await assert.rejects(api.handleDappRequest({ origin, method: 'mfc_signDocument', params: { address: 'x', certificate: uuid, sha256: hash } }, senderUrl), /Unlock the wallet/);
  await assert.rejects(api.handleDappRequest({ origin: 'https://example.com', method: 'mfc_signDocument', params: { address: 'x', certificate: uuid, sha256: hash } }, 'https://example.com'), /not allowed/);
  await api.unlockVault('correct horse battery staple');
  await assert.rejects(api.handleDappRequest({ origin, method: 'mfc_requestSignatureCertificate', params: { address: api.encodeAddress('tmfcx', `0x${'44'.repeat(32)}`), certificate: uuid } }, senderUrl), /cannot sign for that address/);
  await assert.rejects(api.handleDappRequest({ origin, method: 'mfc_requestSignatureCertificate', params: { address: api.encodeAddress('tmfcx', `0x${'33'.repeat(32)}`), certificate: uuid } }, senderUrl), /cannot sign for that address/);
  api.lockVault();
});

test('MFSIG-1: the remark reaches the chain as its exact text (real polkadot.js Bytes type)', async () => {
  const { TypeRegistry } = await import('@polkadot/types');
  const { u8aToString } = await import('@polkadot/util');
  const registry = new TypeRegistry();
  const uuid = '3f2b8c1e-9a4d-4e6f-8b2a-1c3d5e7f9a0b';
  for (const remark of [api.signatureRemark({ kind: 'certificate', certificate: uuid }), api.signatureRemark({ kind: 'document', certificate: uuid, sha256: 'ab'.repeat(32) })]) {
    const bytes = registry.createType('Bytes', api.signatureRemarkArg(remark));
    assert.equal(u8aToString(bytes.toU8a(true)), remark);
    // the 0.7.22 bug: a bare Uint8Array is read as SCALE-encoded Bytes with a length prefix
    assert.throws(() => registry.createType('Bytes', new TextEncoder().encode(remark)));
  }
});

test('D-09: dApp requests that sign a transaction need the password; connect and account proof do not', async () => {
  assert.equal(api.needsSigningConfirmation('sign'), true);
  assert.equal(api.needsSigningConfirmation('signature'), true);
  assert.equal(api.needsSigningConfirmation('connect'), false);
  assert.equal(api.needsSigningConfirmation('prove'), false);
});

test('a confirmation waits two minutes, a Digital Assets batch five', () => {
  assert.deepEqual(['connect', 'prove', 'sign', 'signature', 'digital'].map(api.approvalTimeoutMs), [120_000, 120_000, 120_000, 120_000, 300_000]);
});
