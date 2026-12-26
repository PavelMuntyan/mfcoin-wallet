import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const gradle = readFileSync('android/app/build.gradle', 'utf8');
const workflow = readFileSync('.github/workflows/android-release.yml', 'utf8');
const createKey = readFileSync('scripts/create-android-release-key.sh', 'utf8');

test('release build requires protected signing and never falls back to the debug key', () => {
  assert.ok(gradle.includes('MFC_ANDROID_KEYSTORE'));
  assert.ok(gradle.includes('MFC_ANDROID_STORE_PASSWORD'));
  assert.ok(gradle.includes('MFC_ANDROID_KEY_PASSWORD'));
  assert.ok(gradle.includes('validateReleaseSigning'));
  assert.ok(gradle.includes("tasks.named('preReleaseBuild')"));
  assert.ok(gradle.includes('if (hasReleaseSigning) signingConfig signingConfigs.release'));
  assert.ok(!gradle.includes('debug signingConfig'));
  assert.ok(workflow.includes('assembleRelease lint'));
  assert.ok(workflow.includes('apksigner'));
  assert.ok(workflow.includes('production) PACKAGE_SUFFIX="" APP_ID_SUFFIX="" ;;'));
  assert.ok(workflow.includes('candidate) PACKAGE_SUFFIX="-rc" APP_ID_SUFFIX=".rc" ;;'));
  assert.ok(workflow.includes('export MFC_ANDROID_APPLICATION_ID_SUFFIX="$APP_ID_SUFFIX"'));
  assert.ok(!workflow.includes('mf.life/wallet/'));
});

test('release key generation uses RSA-4096, random passwords and encrypted recovery', () => {
  assert.ok(createKey.includes('-keyalg RSA -keysize 4096 -validity 10000'));
  assert.ok(createKey.includes('openssl rand -hex 32'));
  assert.ok(createKey.includes('rsa_padding_mode:oaep'));
  assert.ok(createKey.includes('rsa_oaep_md:sha256'));
  assert.ok(createKey.includes('gh secret set MFC_ANDROID_KEYSTORE_BASE64'));
  assert.ok(!createKey.includes('androiddebugkey'));
});

test('APK assets leave out source maps and the web service worker', () => {
  assert.ok(gradle.includes("exclude '**/*.map', 'service-worker.js'"));
});

test('release file and artifact names follow the package version, which must match the Android versionName', () => {
  const { version } = JSON.parse(readFileSync('package.json', 'utf8'));
  assert.ok(gradle.includes(`versionName '${version}'`));
  assert.doesNotMatch(workflow, /mainnet-\d+\.\d+\.\d+/);
  assert.ok(workflow.includes(`VERSION="$(node -p "require('./package.json').version")"`));
  assert.ok(workflow.includes('"mfcoin-wallet-android-mainnet-${VERSION}${PACKAGE_SUFFIX}.apk"'));
  assert.ok(workflow.includes('name: mfcoin-wallet-android-mainnet-${{ steps.package.outputs.version }}-${{ inputs.channel }}'));
});
