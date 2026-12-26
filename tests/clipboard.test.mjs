import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';

const require = createRequire(import.meta.url);
const { copySecretTemporarily, SECRET_CLIPBOARD_MS } = require(join(process.env.MFC_TEST_BUILD, 'clipboard.cjs'));
const fakeClipboard = (readable = true) => {
  const board = { text: '', async writeText(text) { board.text = text; } };
  if (readable) board.readText = async () => board.text;
  return board;
};

test('D-08: a copied secret is wiped after 30 seconds', async () => {
  const board = fakeClipboard();
  let timer;
  await copySecretTemporarily(board, 'seed words', (run, ms) => { timer = { run, ms }; }, () => {});
  assert.equal(board.text, 'seed words');
  assert.equal(timer.ms, SECRET_CLIPBOARD_MS);
  assert.equal(SECRET_CLIPBOARD_MS, 30_000);
  timer.run();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(board.text, '');
});

test('D-08: something the user copied later is left alone; leaving the window wipes the secret', async () => {
  const board = fakeClipboard();
  let timer;
  let leave;
  await copySecretTemporarily(board, 'seed words', run => { timer = run; }, run => { leave = run; });
  board.text = 'my own text';
  timer();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(board.text, 'my own text');
  const second = fakeClipboard(false);
  await copySecretTemporarily(second, 'seed words', () => {}, run => { leave = run; });
  leave();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(second.text, '');
});

test('D-08: the 30 s limit is checked again when the page comes back (timers sleep in the background)', async () => {
  const board = fakeClipboard();
  let clock = 1_000;
  let back;
  await copySecretTemporarily(board, 'seed words', () => {}, () => {}, run => { back = run; }, () => clock);
  clock += 10_000;
  back();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(board.text, 'seed words');
  clock += SECRET_CLIPBOARD_MS;
  back();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(board.text, '');
});

test('D-08: on Android the secret goes through the native bridge, marked sensitive and cleared natively', async () => {
  const { copySecret } = require(join(process.env.MFC_TEST_BUILD, 'clipboard.cjs'));
  const calls = [];
  const native = { copySensitive: text => calls.push(['copy', text]), clearSensitive: () => calls.push(['clear']) };
  const board = fakeClipboard();
  let leave;
  await copySecret('seed words', native, board, run => { leave = run; });
  assert.equal(board.text, '');
  assert.deepEqual(calls, [['copy', 'seed words']]);
  leave();
  assert.deepEqual(calls, [['copy', 'seed words'], ['clear']]);
  const shell = readFileSync('android/app/src/main/java/life/mf/wallet/AndroidShell.java', 'utf8');
  const activity = readFileSync('android/app/src/main/java/life/mf/wallet/MainActivity.java', 'utf8');
  assert.ok(shell.includes('ClipDescription.EXTRA_IS_SENSITIVE'));
  assert.ok(shell.includes('SECRET_CLIPBOARD_MS = 30_000'));
  assert.ok(shell.includes('SystemClock.elapsedRealtime() + SECRET_CLIPBOARD_MS'));
  assert.ok(activity.includes('addJavascriptInterface(shell, "MFCoinAndroid")'));
  assert.ok(activity.includes('shell.clearExpiredSecret()'));
});
