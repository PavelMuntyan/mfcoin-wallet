import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { join } from 'node:path';

const require = createRequire(import.meta.url);
const { syncSystemBars } = require(join(process.env.MFC_TEST_BUILD, 'android-shell.cjs'));

test('the wallet theme is passed to the Android shell; browsers have no shell and nothing happens', () => {
  const themes = [];
  syncSystemBars('light', { setTheme: theme => themes.push(theme) });
  syncSystemBars('dark', { setTheme: theme => themes.push(theme) });
  assert.deepEqual(themes, ['light', 'dark']);
  assert.doesNotThrow(() => syncSystemBars('light', undefined));
  assert.doesNotThrow(() => syncSystemBars('light', {}));
});
