import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// 2026-12-22: on Android the wallet stayed unlocked after minutes asleep, and every balance
// refresh failed with "WebSocket is not connected" until the app was restarted.
const activity = readFileSync('android/app/src/main/java/life/mf/wallet/MainActivity.java', 'utf8');
const web = readFileSync('src/web.ts', 'utf8');
const chain = readFileSync('src/background/chain.ts', 'utf8');

test('D-09: the Android app locks after a minute in the background on its own', () => {
  assert.match(activity, /BACKGROUND_LOCK_MS = 60_000/);
  assert.match(activity, /void onStop\(\)[\s\S]*?backgroundSince = SystemClock\.elapsedRealtime\(\)/);
  assert.match(activity, /void onStart\(\)[\s\S]*?>= BACKGROUND_LOCK_MS\)[\s\S]*?evaluateJavascript\("window\.mfcoinBackgroundLock && window\.mfcoinBackgroundLock\(\)"/);
  assert.match(activity, /void onPause\(\)[\s\S]*?webView\.onPause\(\)/);
  assert.match(activity, /void onResume\(\)[\s\S]*?webView\.onResume\(\)/);
  assert.match(web, /mfcoinBackgroundLock = lockWallet/);
  assert.match(web, /if \(vault\.isUnlocked\(\)\) window\.location\.reload\(\)/);
  assert.match(readFileSync('src/web/background-lock.ts', 'utf8'), /BACKGROUND_LOCK_MS = 60_000/);
});

test('a connection lost while the app slept is replaced once instead of failing every refresh', () => {
  assert.match(chain, /if \(!api\.isConnected\) throw new Error/);
  assert.match(chain, /if \(retry\) return getApi\(false\);/);
  assert.doesNotMatch(chain.replace(/export async function getApi\(retry = true\)/, ''), /getApi\(true\)/);
});
