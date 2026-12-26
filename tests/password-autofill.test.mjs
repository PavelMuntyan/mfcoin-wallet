import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('wallet password fields do not invite password managers to save or generate the password', () => {
  for (const file of ['src/ui/Onboarding.tsx', 'src/ui/ConfirmSigning.tsx', 'src/ui/SettingsPanel.tsx']) {
    const source = readFileSync(file, 'utf8');
    assert.doesNotMatch(source, /current-password|new-password/, file);
    for (const input of source.match(/<input\b(?:[^>]|=>)*?type="password"(?:[^>]|=>)*?\/>/gs) || []) assert.ok(input.includes('autoComplete="off"'), `${file}: ${input}`);
  }
  const onboarding = readFileSync('src/ui/Onboarding.tsx', 'utf8');
  assert.equal((onboarding.match(/autoComplete="off"/g) || []).length, 2);
});

test('Android excludes the wallet WebView from autofill services', () => {
  const activity = readFileSync('android/app/src/main/java/life/mf/wallet/MainActivity.java', 'utf8');
  assert.ok(activity.includes('webView.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS)'));
  assert.ok(activity.includes('settings.setSaveFormData(false)'));
});
