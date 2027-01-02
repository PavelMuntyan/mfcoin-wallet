import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const manifest = readFileSync('android/app/src/main/AndroidManifest.xml', 'utf8');
const gradle = readFileSync('android/app/build.gradle', 'utf8');
const activity = readFileSync('android/app/src/main/java/life/mf/wallet/MainActivity.java', 'utf8');
const bridge = readFileSync('android/app/src/main/java/life/mf/wallet/BiometricUnlock.java', 'utf8');
const onboarding = readFileSync('src/ui/Onboarding.tsx', 'utf8');
const settings = readFileSync('src/ui/SettingsPanel.tsx', 'utf8');

test('Android wallet uses strong biometric authentication with password fallback', () => {
  assert.ok(manifest.includes('android.permission.USE_BIOMETRIC'));
  assert.ok(manifest.includes('android.permission.INTERNET'));
  assert.ok(gradle.includes("androidx.biometric:biometric:1.1.0"));
  assert.ok(gradle.includes("versionName '0.7.35.1'"));
  assert.ok(gradle.includes('versionCode 738'));
  assert.ok(activity.includes('extends FragmentActivity'));
  assert.ok(activity.includes('biometric = new BiometricUnlock(this, webView);'));
  assert.ok(activity.includes('addJavascriptInterface(biometric, "MFCoinBiometric")'));
  assert.ok(bridge.includes('BiometricManager.Authenticators.BIOMETRIC_STRONG'));
  assert.ok(bridge.includes('setNegativeButtonText("Use password")'));
  assert.ok(onboarding.includes('Unlock with password'));
  assert.ok(onboarding.includes('requestBiometricUnlock'));
});

test('biometric credential is encrypted by an authentication-bound Android Keystore key', () => {
  assert.ok(bridge.includes('KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")'));
  assert.ok(bridge.includes('Cipher.getInstance("AES/GCM/NoPadding")'));
  assert.ok(bridge.includes('.setUserAuthenticationRequired(true)'));
  assert.ok(bridge.includes('.setUserAuthenticationValidityDurationSeconds(-1)'));
  assert.ok(bridge.includes('.setInvalidatedByBiometricEnrollment(true)'));
  assert.ok(bridge.includes('new BiometricPrompt.CryptoObject(cipher)'));
  assert.ok(bridge.includes('https://appassets.androidplatform.net/assets/'));
  assert.ok(!bridge.includes('putString("password"'));
  assert.ok(!bridge.includes('MODE_WORLD'));
  assert.ok(!bridge.includes('Log.'));
});

test('biometric unlock is opt-in and can be disabled from wallet settings', () => {
  assert.ok(onboarding.includes('Enable biometric unlock after this password login'));
  assert.ok(onboarding.includes('enableBiometric(password)'));
  assert.ok(settings.includes('disableBiometric()'));
  assert.ok(settings.includes('Biometric unlock'));
});

test('password unlock is preserved when optional biometric setup fails', () => {
  assert.ok(onboarding.includes('await enableBiometric(password);'));
  assert.ok(onboarding.includes('biometricNotice = `Biometric unlock was not enabled:'));
  assert.ok(onboarding.includes('onComplete(response.state, biometricNotice, firstStep)'));
  assert.ok(!onboarding.includes("type: 'wallet.lock'"));
  const app = readFileSync('src/App.tsx', 'utf8');
  assert.ok(app.includes('{notice && <p className="form-notice" role="status">{notice}</p>}'));
});

test('biometric setup verifies saved status and reports a failure once, not on every lock screen', () => {
  assert.ok(onboarding.includes('if (!status.enabled)'));
  assert.ok(onboarding.includes('Biometric unlock is enabled on this device.'));
  assert.ok(onboarding.includes('biometricNotice = `Biometric unlock was not enabled: ${reason}. Your wallet is unlocked with the password.`'));
  assert.ok(!onboarding.includes("localStorage.setItem('mfcoin.biometric.setupError.v1'"));
  assert.ok(onboarding.includes("localStorage.removeItem('mfcoin.biometric.setupError.v1')"));
  assert.ok(!onboarding.includes('biometricError'));
});

test('Google Play requirements: target API 36, WebView back navigation kept, privacy policy linked in the app', () => {
  assert.ok(gradle.includes('compileSdk 36'));
  assert.ok(gradle.includes('targetSdk 36'));
  // Android 16 with target 36 stops calling onBackPressed unless predictive back is opted out.
  assert.ok(manifest.includes('android:enableOnBackInvokedCallback="false"'));
  assert.ok(activity.includes('webView.canGoBack()'));
  const app = readFileSync('src/App.tsx', 'utf8');
  assert.ok(app.includes('href="https://mf.life/wallet/privacy.html"'));
});

test('biometric opt-in is a project-styled, accessible switch, not a native checkbox', () => {
  const styles = readFileSync('public/styles.css', 'utf8');
  assert.doesNotMatch(onboarding, /type="checkbox"/);
  assert.ok(onboarding.includes('role="switch" aria-checked={useBiometric}'));
  assert.ok(onboarding.includes('type="button"'));
  assert.ok(styles.includes('.biometric-option[aria-checked="true"] .switch-thumb'));
  assert.ok(styles.includes('.biometric-option:focus-visible'));
  assert.doesNotMatch(styles, /accent-color/);
});

test('an interrupted prompt is answered as cancelled; a null password is refused without a crash', () => {
  assert.ok(bridge.includes('password == null || password.length() < 10'));
  assert.ok(bridge.includes('void cancelActive()'));
  assert.ok(bridge.includes('prompt.cancelAuthentication()'));
  assert.equal((bridge.match(/if \(!finish\(callbackId\)\) return;/g) || []).length, 2);
  assert.ok(activity.includes('if (biometric != null) biometric.cancelActive();'));
});
