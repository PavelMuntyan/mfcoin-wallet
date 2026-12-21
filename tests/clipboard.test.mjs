import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { join } from 'node:path';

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
