import test from 'node:test';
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
const { enableWebAuthn, getWebAuthnStatus, unlockWebAuthn, disableWebAuthn } = require(`${process.env.MFC_TEST_BUILD}/webauthn.cjs`);

const secret = crypto.getRandomValues(new Uint8Array(32)).buffer;
function credential() {
  return {
    rawId: new Uint8Array([1, 2, 3, 4]),
    getExtensionResults() { return { prf: { results: { first: secret } } }; }
  };
}
function platformAuthenticator() {
  globalThis.PublicKeyCredential = {
    async isUserVerifyingPlatformAuthenticatorAvailable() { return true; }
  };
}
function clearSession() {
  return new Promise(resolve => chrome.storage.session.remove('mfcoin.webauthn.session.v1', resolve));
}

test('WebAuthn PRF enables and unlocks without storing the password', async () => {
  platformAuthenticator();
  let creationOptions;
  globalThis.navigator = {
    credentials: {
      async create(options) { creationOptions = options; return credential(); },
      async get() { return credential(); }
    }
  };
  assert.equal((await getWebAuthnStatus()).enabled, false);
  await enableWebAuthn('correct horse battery staple');
  assert.equal(creationOptions.publicKey.rp.id, undefined);
  assert.equal(creationOptions.publicKey.rp.name, 'MFCoin Wallet');
  const status = await getWebAuthnStatus();
  assert.equal(status.enabled, true);
  assert.equal(status.mode, 'prf');
  assert.equal(status.sessionReady, true);
  const stored = JSON.parse(values.get('mfcoin.webauthn.credential.v1'));
  assert.ok(stored.credentialId);
  assert.equal(stored.mode, 'prf');
  assert.ok(!JSON.stringify(stored).includes('correct horse'));
  assert.equal(await unlockWebAuthn(), 'correct horse battery staple');
  await disableWebAuthn();
  assert.equal((await getWebAuthnStatus()).enabled, false);
});

test('WebAuthn rejects non-PRF authenticators without storing a session password', async () => {
  platformAuthenticator();
  globalThis.navigator = {
    credentials: {
      async create() { return { rawId: new Uint8Array([1]) }; },
      async get() { return { rawId: new Uint8Array([1]) }; }
    }
  };
  await assert.rejects(enableWebAuthn('correct horse battery staple'), /required WebAuthn PRF extension/);
  assert.equal((await getWebAuthnStatus()).enabled, false);
  assert.equal(values.has('mfcoin.webauthn.credential.v1'), false);
  await clearSession();
});

test('WebAuthn rejects empty PRF results without an assertion fallback', async () => {
  platformAuthenticator();
  globalThis.navigator = {
    credentials: {
      async create() {
        return { rawId: new Uint8Array([1]), getExtensionResults() { return {}; } };
      }
    }
  };
  await assert.rejects(enableWebAuthn('correct horse battery staple'), /required WebAuthn PRF extension/);
  assert.equal((await getWebAuthnStatus()).enabled, false);
});
