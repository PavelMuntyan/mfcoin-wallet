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

test('WebAuthn assertion fallback unlocks without PRF and renews an expired session without a new passkey', async () => {
  platformAuthenticator();
  let createCalls = 0;
  let assertionOptions;
  globalThis.navigator = {
    credentials: {
      async create() { createCalls += 1; return { rawId: new Uint8Array([1]) }; },
      async get(options) { assertionOptions = options; return { rawId: new Uint8Array([1]) }; }
    }
  };
  await enableWebAuthn('correct horse battery staple');
  assert.equal(createCalls, 1);
  const enabled = await getWebAuthnStatus();
  assert.equal(enabled.enabled, true);
  assert.equal(enabled.mode, 'assertion');
  assert.equal(enabled.sessionReady, true);
  const stored = JSON.parse(values.get('mfcoin.webauthn.credential.v1'));
  assert.equal(stored.mode, 'assertion');
  assert.ok(!JSON.stringify(stored).includes('correct horse'));
  assert.equal(await unlockWebAuthn(), 'correct horse battery staple');
  assert.equal(assertionOptions.publicKey.extensions, undefined);

  await clearSession();
  const expired = await getWebAuthnStatus();
  assert.equal(expired.enabled, true);
  assert.equal(expired.sessionReady, false);
  await assert.rejects(unlockWebAuthn(), /Biometric session expired/);

  await enableWebAuthn('correct horse battery staple');
  assert.equal(createCalls, 1);
  assert.equal((await getWebAuthnStatus()).sessionReady, true);
  assert.equal(await unlockWebAuthn(), 'correct horse battery staple');
  await disableWebAuthn();
  assert.equal((await getWebAuthnStatus()).enabled, false);
});

test('WebAuthn assertion fallback handles empty PRF results', async () => {
  platformAuthenticator();
  globalThis.navigator = {
    credentials: {
      async create() {
        return { rawId: new Uint8Array([1]), getExtensionResults() { return {}; } };
      },
      async get() {
        return { rawId: new Uint8Array([1]), getExtensionResults() { return {}; } };
      }
    }
  };
  await enableWebAuthn('correct horse battery staple');
  assert.equal((await getWebAuthnStatus()).mode, 'assertion');
  assert.equal(await unlockWebAuthn(), 'correct horse battery staple');
  await disableWebAuthn();
});
