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
const biometric = require(`${process.env.MFC_TEST_BUILD}/biometric.cjs`);

test('biometric API is absent outside the Android wrapper', async () => {
  delete globalThis.MFCoinBiometric;
  assert.deepEqual(await biometric.getBiometricStatus(), { supported: false, available: false, enabled: false, sessionReady: false, mode: 'none' });
});

test('Android bridge enables, unlocks and disables biometrics without browser storage', async () => {
  let configuredPassword = '';
  let disabled = false;
  globalThis.MFCoinBiometric = {
    getStatus() {
      return JSON.stringify({ available: true, enabled: Boolean(configuredPassword) });
    },
    enable(password, callbackId) {
      configuredPassword = password;
      globalThis.MFCoinBiometricCallback(callbackId, JSON.stringify({ ok: true }));
    },
    unlock(callbackId) {
      globalThis.MFCoinBiometricCallback(callbackId, JSON.stringify({ ok: true, password: configuredPassword }));
    },
    disable() {
      configuredPassword = '';
      disabled = true;
    }
  };
  assert.deepEqual(await biometric.getBiometricStatus(), { supported: true, available: true, enabled: false });
  await biometric.enableBiometric('correct horse battery staple');
  assert.equal((await biometric.getBiometricStatus()).enabled, true);
  assert.equal(await biometric.requestBiometricUnlock(), 'correct horse battery staple');
  biometric.disableBiometric();
  assert.equal(disabled, true);
  assert.equal((await biometric.getBiometricStatus()).enabled, false);
});

test('Android bridge surfaces authentication failures', async () => {
  globalThis.MFCoinBiometric = {
    getStatus() { return JSON.stringify({ available: true, enabled: true }); },
    enable(_password, _callbackId) { throw new Error('not used'); },
    unlock(callbackId) {
      globalThis.MFCoinBiometricCallback(callbackId, JSON.stringify({ ok: false, error: 'Biometric authentication was cancelled' }));
    },
    disable() {}
  };
  await assert.rejects(biometric.requestBiometricUnlock(), /cancelled/);
});

test('a prompt that never answers times out, asks the app to close it, and ignores a late answer', async () => {
  let callback;
  let cancelled = 0;
  globalThis.MFCoinBiometric = {
    getStatus() { return JSON.stringify({ available: true, enabled: true }); },
    enable() {},
    unlock(callbackId) { callback = callbackId; },
    disable() {},
    cancel() { cancelled += 1; }
  };
  await assert.rejects(biometric.requestBiometricUnlock(20), /timed out/);
  assert.equal(cancelled, 1);
  assert.doesNotThrow(() => globalThis.MFCoinBiometricCallback(callback, JSON.stringify({ ok: true, password: 'late' })));
  assert.equal(biometric.BIOMETRIC_PROMPT_TIMEOUT_MS, 120_000);
});

test('a cancellation from the app (prompt closed in the background) rejects the request', async () => {
  globalThis.MFCoinBiometric = {
    getStatus() { return JSON.stringify({ available: true, enabled: true }); },
    enable() {},
    unlock(callbackId) {
      setTimeout(() => globalThis.MFCoinBiometricCallback(callbackId, JSON.stringify({ ok: false, error: 'Biometric authentication was cancelled. Use your wallet password' })), 5);
    },
    disable() {}
  };
  await assert.rejects(biometric.requestBiometricUnlock(), /cancelled/);
});
