import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { formatMfcBalance } = require(`${process.env.MFC_TEST_BUILD}/format.cjs`);

const activity = readFileSync('android/app/src/main/java/life/mf/wallet/MainActivity.java', 'utf8');
const panel = readFileSync('src/ui/ChainPanel.tsx', 'utf8');
const card = readFileSync('src/ui/BalanceCard.tsx', 'utf8');
const styles = readFileSync('public/styles.css', 'utf8');

test('Android WebView pads content below system bars', () => {
  assert.ok(activity.includes('WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout()'));
  assert.ok(activity.includes('rootView.setPadding(bars.left, bars.top, bars.right, bars.bottom)'));
  assert.ok(activity.includes('rootView.setFitsSystemWindows(true)'));
});

test('balance uses a separate top line and a larger centered value', () => {
  assert.ok(card.includes('className="balance-topline"'));
  assert.ok(card.includes("'balance-value'"));
  assert.ok(styles.includes('justify-content: space-between'));
  assert.ok(styles.includes('text-align: center'));
});

test('balance groups thousands, truncates to seven decimals and preserves exact value in title', () => {
  const formatted = formatMfcBalance('10688506785887077');
  assert.equal(formatted.whole, '10,688');
  assert.equal(formatted.fraction, '5067858');
  assert.equal(formatted.exact, '10,688.506785887077 MFC');
  assert.ok(card.includes('formatMfcBalance(card.shown)'));
  assert.ok(card.includes('title={card.shown ? formatMfc(card.shown)'));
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

test('Android system bars follow the wallet theme with light/dark appearance flags', () => {
  const shell = readFileSync('android/app/src/main/java/life/mf/wallet/AndroidShell.java', 'utf8');
  const app = readFileSync('src/App.tsx', 'utf8');
  assert.ok(app.includes('useEffect(() => { syncSystemBars(theme); }, [theme]);'));
  assert.ok(shell.includes('public void setTheme(String theme)'));
  assert.ok(activity.includes('WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS'));
  assert.ok(activity.includes('View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR'));
  assert.ok(activity.includes('LIGHT_BACKGROUND = Color.rgb(243, 245, 237)'));
  assert.ok(activity.includes('if (rootView != null) rootView.setBackgroundColor(color);'));
});
