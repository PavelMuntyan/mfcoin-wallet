import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { formatMfcBalance } = require(`${process.env.MFC_TEST_BUILD}/format.cjs`);

const activity = readFileSync('android/app/src/main/java/life/mf/wallet/MainActivity.java', 'utf8');
const panel = readFileSync('src/ui/ChainPanel.tsx', 'utf8');
const styles = readFileSync('public/styles.css', 'utf8');

test('Android WebView pads content below system bars', () => {
  assert.ok(activity.includes('WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout()'));
  assert.ok(activity.includes('rootView.setPadding(bars.left, bars.top, bars.right, bars.bottom)'));
  assert.ok(activity.includes('rootView.setFitsSystemWindows(true)'));
});

test('balance uses a separate top line and a larger centered value', () => {
  assert.ok(panel.includes('className="balance-topline"'));
  assert.ok(panel.includes('className="balance-value"'));
  assert.ok(styles.includes('justify-content: space-between'));
  assert.ok(styles.includes('text-align: center'));
});

test('balance groups thousands, truncates to seven decimals and preserves exact value in title', () => {
  const formatted = formatMfcBalance('10688506785887077');
  assert.equal(formatted.whole, '10,688');
  assert.equal(formatted.fraction, '5067858');
  assert.equal(formatted.exact, '10,688.506785887077 MFC');
  assert.ok(panel.includes('formatMfcBalance(balance).fraction'));
  assert.ok(panel.includes('title={balance ? formatMfc(balance)'));
  assert.ok(styles.includes('.balance-value small'));
});

test('transaction preview groups native MFC and preserves all twelve decimals', () => {
  const { formatMfcExact } = require(`${process.env.MFC_TEST_BUILD}/format.cjs`);
  assert.equal(formatMfcExact('10885867668308999'), '10,885.867668308999 MFC');
  assert.equal(formatMfcExact('2846801597'), '0.002846801597 MFC');
});

test('Android keeps the wallet activity across dark mode, font size, language and window changes', () => {
  const manifest = readFileSync('android/app/src/main/AndroidManifest.xml', 'utf8');
  const changes = manifest.match(/android:configChanges="([^"]+)"/)[1].split('|');
  for (const change of ['uiMode', 'fontScale', 'locale', 'layoutDirection', 'screenLayout', 'smallestScreenSize', 'screenSize', 'orientation', 'density', 'keyboardHidden']) {
    assert.ok(changes.includes(change), change);
  }
  assert.ok(activity.includes('public void onConfigurationChanged(Configuration newConfig)'));
  assert.ok(activity.includes('setTextZoom(Math.round(baseTextZoom * newConfig.fontScale / baseFontScale))'));
});
