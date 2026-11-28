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

test('WebAuthn PRF enables and unlocks without storing the password', async () => {
  globalThis.PublicKeyCredential = {
    async isUserVerifyingPlatformAuthenticatorAvailable() { return true; }
  };
  let creationOptions;
  globalThis.navigator = {
    credentials: {
      async create(options) { creationOptions = options; return credential(); },
      async get() { return credential(); }
    }
  };
  assert.deepEqual(await getWebAuthnStatus(), { supported: true, available: true, enabled: false });
  await enableWebAuthn('correct horse battery staple');
  assert.equal(creationOptions.publicKey.rp.id, undefined);
  assert.equal(creationOptions.publicKey.rp.name, 'MFCoin Wallet');
  const status = await getWebAuthnStatus();
  assert.equal(status.enabled, true);
  const stored = JSON.parse(values.get('mfcoin.webauthn.credential.v1'));
  assert.ok(stored.credentialId);
  assert.ok(!JSON.stringify(stored).includes('correct horse'));
  assert.equal(await unlockWebAuthn(), 'correct horse battery staple');
  await disableWebAuthn();
  assert.equal((await getWebAuthnStatus()).enabled, false);
});

test('WebAuthn PRF requires an authenticator result', async () => {
  globalThis.PublicKeyCredential = {
    async isUserVerifyingPlatformAuthenticatorAvailable() { return true; }
  };
  globalThis.navigator = {
    credentials: {
      async create() {
        return { rawId: new Uint8Array([1]), getExtensionResults() { return {}; } };
      }
    }
  };
  await assert.rejects(enableWebAuthn('correct horse battery staple'), /PRF extension/);
});

test('WebAuthn rejects credential managers without extension results', async () => {
  globalThis.PublicKeyCredential = {
    async isUserVerifyingPlatformAuthenticatorAvailable() { return true; }
  };
  globalThis.navigator = {
    credentials: {
      async create() { return { rawId: new Uint8Array([1]) }; }
    }
  };
  await assert.rejects(enableWebAuthn('correct horse battery staple'), /credential manager does not support the WebAuthn PRF extension/);
  assert.equal(values.has('mfcoin.webauthn.credential.v1'), false);
});
