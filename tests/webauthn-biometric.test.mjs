import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

// Since Node.js 21 navigator is a getter, which a plain assignment does not replace.
Object.defineProperty(globalThis, 'navigator', { value: undefined, writable: true, configurable: true });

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
      },
      async get() {
        return { rawId: new Uint8Array([1]), getExtensionResults() { return {}; } };
      }
    }
  };
  await assert.rejects(enableWebAuthn('correct horse battery staple'), /required WebAuthn PRF extension/);
  assert.equal((await getWebAuthnStatus()).enabled, false);
});

test('WebAuthn reads PRF output from an assertion when creation only reports prf.enabled', async () => {
  platformAuthenticator();
  let creationOptions;
  const requests = [];
  globalThis.navigator = {
    credentials: {
      async create(options) {
        creationOptions = options;
        return { rawId: new Uint8Array([7, 7]), getExtensionResults() { return { prf: { enabled: true } }; } };
      },
      async get(options) { requests.push(options); return credential(); }
    }
  };
  await enableWebAuthn('correct horse battery staple');
  assert.equal(creationOptions.publicKey.authenticatorSelection.authenticatorAttachment, undefined);
  assert.equal(creationOptions.publicKey.authenticatorSelection.userVerification, 'required');
  assert.equal(requests.length, 1);
  assert.deepEqual([...requests[0].publicKey.allowCredentials[0].id], [7, 7]);
  assert.equal(requests[0].publicKey.allowCredentials[0].transports, undefined);
  assert.equal(requests[0].publicKey.userVerification, 'required');
  assert.equal((await getWebAuthnStatus()).enabled, true);
  assert.equal(await unlockWebAuthn(), 'correct horse battery staple');
  await disableWebAuthn();
});

test('WebAuthn does not prompt again when creation reports prf.enabled false', async () => {
  platformAuthenticator();
  let assertions = 0;
  globalThis.navigator = {
    credentials: {
      async create() { return { rawId: new Uint8Array([1]), getExtensionResults() { return { prf: { enabled: false } }; } }; },
      async get() { assertions += 1; return credential(); }
    }
  };
  await assert.rejects(enableWebAuthn('correct horse battery staple'), /required WebAuthn PRF extension/);
  assert.equal(assertions, 0);
  assert.equal(values.has('mfcoin.webauthn.credential.v1'), false);
});

test('WebAuthn asks the passkey provider to forget a passkey without PRF', async () => {
  const signals = [];
  globalThis.PublicKeyCredential = {
    async isUserVerifyingPlatformAuthenticatorAvailable() { return true; },
    async signalUnknownCredential(options) { signals.push(options); }
  };
  globalThis.location = { hostname: 'testextensionid' };
  globalThis.navigator = {
    credentials: {
      async create() { return { rawId: new Uint8Array([9, 9]), getExtensionResults() { return {}; } }; },
      async get() { return { rawId: new Uint8Array([9, 9]), getExtensionResults() { return {}; } }; }
    }
  };
  await assert.rejects(enableWebAuthn('correct horse battery staple'), /required WebAuthn PRF extension.*no PRF answer/);
  assert.deepEqual(signals, [{ rpId: 'testextensionid', credentialId: 'CQk' }]);
  delete globalThis.location;
});
