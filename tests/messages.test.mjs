import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { join } from 'node:path';

const require = createRequire(import.meta.url);
const { friendlyError, pendingError, noticeClass, formProblem } = require(join(process.env.MFC_TEST_BUILD, 'messages.cjs'));

test('technical errors are shown in plain words and row prefixes stay', () => {
  assert.equal(friendlyError('Bech32m checksum mismatch'), 'This address has a typo. Copy it again from the recipient.');
  assert.match(friendlyError('Invalid Bech32 character: b'), /^This is not an MFCoin address\. It starts with (t)?mfcx1\.$/);
  assert.match(friendlyError('Row 2: bech32m checksum mismatch'), /^Row 2: This address has a typo/);
  assert.equal(friendlyError('balances.InsufficientBalance'), 'Not enough MFC to cover this.');
  assert.equal(friendlyError('MFCoin Main Net RPC did not respond. Try again in a moment.'), 'Cannot reach the MFCoin network. Check your internet connection and try again.');
  assert.equal(friendlyError('Insufficient balance for amount, fee and the 0.001 MFC existential deposit'), 'Not enough MFC. You need the amount + the fee, and 0.001 MFC must stay on the account.');
  assert.equal(friendlyError('Insufficient balance for the total, the fee and the 0.001 MFC existential deposit'), 'Not enough MFC. You need the total + the fee, and 0.001 MFC must stay on the account.');
  assert.match(friendlyError('Insufficient MFC for fees, deposits and the existential deposit'), /fees \+ deposits, and 0\.001 MFC/);
  assert.equal(friendlyError('Incorrect password'), 'Incorrect password');
});

test('a lost connection on a pending payment never asks to try again', () => {
  const text = pendingError('MFCoin Main Net RPC did not respond. Try again in a moment.');
  assert.ok(!/try again/i.test(text));
  assert.match(text, /may still go through/);
});

test('a connection that breaks half-way is said in plain words, whatever the library calls it', () => {
  const plain = 'Cannot reach the MFCoin network. Check your internet connection and try again.';
  const broken = [
    'FATAL: Unable to initialize the API: disconnected from wss://mf.life/mainnet-ws: 1006:: Abnormal Closure',
    'disconnected from ws://127.0.0.1:9944: 1000:: Normal Closure',
    'WebSocket is not connected\nFailed WS Request: {"method":"state_getMetadata","params":[]}'
  ];
  for (const raw of broken) {
    assert.equal(friendlyError(raw), plain);
    assert.match(pendingError(raw), /may still go through/);
    assert.ok(!/try again/i.test(pendingError(raw)));
  }
  // Another reason not to start is not a lost connection.
  const other = 'FATAL: Unable to initialize the API: Unsupported metadata version';
  assert.equal(friendlyError(other), other);
});

test('pending and unfinished notices get no success mark', () => {
  assert.equal(noticeClass('Transaction submitted. Waiting for finalization; do not submit it again.'), 'form-info');
  assert.equal(noticeClass('Asset created, but its metadata was not set.'), 'form-info');
  assert.equal(noticeClass('Seed phrase imported'), 'form-notice');
});

test('an incomplete form is named in the wallet’s own words', () => {
  let focused = false;
  const field = { validity: { valid: false, valueMissing: true }, focus: () => { focused = true; }, closest: () => ({ firstChild: { textContent: 'Wallet password' } }) };
  assert.equal(formProblem({ elements: [{}, field] }), 'Fill in “Wallet password”.');
  assert.ok(focused);
  assert.equal(formProblem({ elements: [{ validity: { valid: true } }] }), '');
});
