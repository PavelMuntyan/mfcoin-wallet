import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { build } from 'esbuild';

// Burn MFC: the zero account is reached only from the burn review, with the word typed there.
const require = createRequire(import.meta.url);
globalThis.chrome = { runtime: {}, storage: { local: { get: (_key, done) => done({}), set: (_values, done) => done() } } };
const outfile = join(process.env.MFC_TEST_BUILD, 'burn.cjs');
await build({
  stdin: { resolveDir: resolve('.'), loader: 'tsx', contents: `
    import { renderToStaticMarkup } from 'react-dom/server';
    import CheckCard from './src/ui/CheckCard';
    import { ConfirmSigning } from './src/ui/ConfirmSigning';
    export { accountAddress, historyTitle } from './src/ui/format';
    export { createConfirmGate } from './src/ui/confirm-gate';
    export { issueReview } from './src/background/reviews';
    export { transfer } from './src/background/chain';
    export { pendingError } from './src/ui/messages';
    export const card = (check) => renderToStaticMarkup(<CheckCard check={check} onClose={() => {}} />);
    export const confirm = (props) => renderToStaticMarkup(<ConfirmSigning {...props} onConfirm={() => {}} />);` },
  outfile, bundle: true, platform: 'node', format: 'cjs', target: ['node20'], jsx: 'automatic', logLevel: 'error'
});
const { historyTitle, pendingError, card, confirm, accountAddress, createConfirmGate, issueReview, transfer } = require(outfile);
const { encodeAddress } = require(`${process.env.MFC_TEST_BUILD}/dapp-test-api.cjs`);
const read = (file) => readFileSync(file, 'utf8');

const ZERO = `0x${'00'.repeat(32)}`;
const OTHER = `0x${'33'.repeat(32)}`;
const zero = encodeAddress('tmfcx', ZERO);
const other = encodeAddress('tmfcx', OTHER);
const ONE = '1000000000000';
const payment = { recipient: ZERO, amount: ONE, fee: '1', total: '1000000000001', free: '9000000000000', remaining: '7999999999999' };
// Reviews as the background gives them out. An unknown account: whatever passes the checks stops there, before any key or connection.
const burning = () => issueReview('payment', OTHER, { ...payment, burn: true });
const paying = () => issueReview('payment', ZERO, { ...payment, recipient: OTHER });
const send = (to, amount, review, burn) => transfer('no-such-account', to, amount, '1', review, burn);
const word = (review, change = {}) => ({ word: 'BURN', amount: review.amount, reviewId: review.reviewId, ...change });

test('an ordinary payment request never reaches the zero account', async () => {
  const review = burning();
  await assert.rejects(send(zero, '1', review), /zero \(burn\) address/);
  await assert.rejects(send(zero, '1', review, null), /zero \(burn\) address/);
  const unmarked = issueReview('payment', OTHER, payment);
  await assert.rejects(send(zero, '1', unmarked, word(unmarked)), /zero \(burn\) address/);
  await assert.rejects(send(zero, '1', undefined, word(review)), /already used or has expired/);
});

test('native transfer signs only the recipient and amount that were reviewed', async () => {
  const review = paying();
  await assert.rejects(send(other, '100', review), /changed after review/);
  await assert.rejects(send(encodeAddress('tmfcx', `0x${'22'.repeat(32)}`), '1', review), /changed after review/);
  await assert.rejects(send(other, '1', undefined), /Check History first, then review the payment again/);
  // The same payment, however the amount is written, goes on to the next check.
  for (const amount of ['1', '1.0', '1,00']) await assert.rejects(send(other, amount, review), /Account not found/);
});

test('only the exact word confirms a burn', async () => {
  const review = burning();
  for (const wrong of ['', 'burn', 'Burn', 'BURN ', ' BURN', 'BURNN', undefined, true, ['BURN']]) {
    await assert.rejects(send(zero, '1', review, word(review, { word: wrong })), /Type BURN to confirm/, String(wrong));
  }
  await assert.rejects(send(zero, '1', review, word(review)), /Account not found/);
});

test('the confirmation belongs to one review: another amount, recipient or review is refused', async () => {
  const review = burning();
  await assert.rejects(send(zero, '100', review, word(review)), /changed after review/);
  await assert.rejects(send(zero, '1', review, word(review, { amount: undefined })), /changed after review/);
  await assert.rejects(send(zero, '1', review, word(review, { reviewId: burning().reviewId })), /belongs to another review/);
  await assert.rejects(send(zero, '1', review, word(review, { reviewId: undefined })), /belongs to another review/);
  await assert.rejects(send(other, '1', review, word(review)), /changed after review/);
  const plain = paying();
  await assert.rejects(send(zero, '1', plain, word(plain)), /changed after review/);
  await assert.rejects(send(other, '1', plain, word(plain)), /not a burn/);
});

test('right before signing the new preview must agree with the confirmation; the password is asked as always', () => {
  const background = read('src/background/chain.ts');
  const unlocked = background.slice(background.indexOf('async function transferUnlocked'), background.indexOf('export async function transfer('));
  const guard = unlocked.indexOf('if (Boolean(preview.burn) !== Boolean(review.preview.burn)) throw');
  assert.ok(guard > 0 && guard < unlocked.indexOf('readSecret('));
  assert.ok(unlocked.indexOf('Fee increased after preview') < unlocked.indexOf('readSecret('));
  assert.match(background, /isBurn\(decodedRecipient\.accountId\) \? \{ burn: true as const \}/);
  assert.match(read('src/background.ts'), /case 'chain\.transfer':\n\s+await confirmPassword\(request\.request\.password\);\n\s+data = await transfer\([^;]*request\.request\.burn\);/);
});

test('sites and batches still cannot burn MFC', () => {
  for (const file of ['src/background/dapp.ts', 'src/shared/dapp.ts', 'src/content/routing.ts', 'src/content/bridge.ts', 'src/content/inject.ts']) {
    assert.doesNotMatch(read(file), /BurnConfirmation|BURN_WORD|chain\.transfer\b|tx\.balances/, file);
  }
  const { validateMultisendRows } = require(`${process.env.MFC_TEST_BUILD}/multisend-test-api.cjs`);
  const batch = validateMultisendRows([{ address: zero, amount: '1' }], { network: 'testnet', sender: OTHER, assetId: null, decimals: 12 });
  assert.match(batch.rows[0].error, /the zero \(burn\) address is not allowed here/);
  assert.doesNotMatch(read('src/ui/MultisendPanel.tsx'), /BURN/);
});

test('the burn button is off without the word and is the danger button', () => {
  const html = confirm({ busy: false, disabled: true, danger: true, label: 'Burn 5 MFC', busyLabel: '…', children: 'WORD' });
  assert.match(html, /WORD<label>Password to sign/);
  assert.match(html, /<button class="danger-button" type="submit" disabled="">Burn 5 MFC/);
  assert.match(confirm({ busy: false, label: 'Sign and send', busyLabel: '…' }), /class="primary-button" type="submit"/);
  const signing = read('src/ui/ConfirmSigning.tsx');
  assert.ok(signing.includes('if (!password || busy || disabled || prompting) return;'));
  assert.ok(signing.includes('disabled={busy || disabled || prompting || !password}'));
  assert.ok(signing.includes('disabled={busy || disabled || prompting} onClick={useBiometrics}'));
  const panel = read('src/ui/ChainPanel.tsx');
  const shared = read('src/ui/Burn.tsx');
  assert.ok(shared.includes('disabled={disabled || word !== BURN_WORD}'));
  assert.ok(shared.includes('These {what} will be destroyed for good. Nobody can return them.'));
  assert.ok(panel.includes('<BurnWarning what="MFC" />'));
  assert.ok(panel.includes('<p>Network fee, about <strong>{formatMfc(preview.fee)}</strong></p>'));
  assert.match(panel, /resultStatus === 'finalized'\n\s+\? result\.burn \? `✓ \$\{formatMfc\(result\.amount\)\} burned`/);
});

test('history: «Burned» only when final, also from the Explorer; other lines keep their words', () => {
  const me = `0x${'11'.repeat(32)}`;
  const entry = { sender: me, recipient: ZERO, amount: ONE, status: 'finalized' };
  assert.equal(historyTitle(entry, me), 'Burned');
  assert.equal(historyTitle({ ...entry, kind: 'transfer' }, me), 'Burned');
  for (const status of ['pending', 'failed', 'dropped']) assert.equal(historyTitle({ ...entry, status }, me), 'Burn');
  assert.equal(historyTitle({ ...entry, recipient: OTHER }, me), 'Sent');
  assert.equal(historyTitle({ ...entry, recipient: null }, me), 'Sent');
  assert.equal(historyTitle({ ...entry, sender: OTHER, recipient: me }, me), 'Received');
  assert.equal(historyTitle({ ...entry, kind: 'withdraw' }, me), 'Fee / withdrawal');
  assert.equal(historyTitle({ ...entry, sender: null, recipient: null }, me), 'Transaction');
  assert.equal(historyTitle({ ...entry, kind: 'something' }, me), 'Other: something');
});

test('a burn with an unknown result: the card and the lost connection speak of a burn', () => {
  const text = (html) => html.replace(/<[^>]+>/g, '|').replace(/\|+/g, '|');
  const base = { kind: 'transfer', hash: `0x${'ab'.repeat(32)}`, timestamp: 1, checked: 16, total: 64, offline: false, recipient: ZERO, amount: '5000000000000', state: 'checking', answer: 'x' };
  assert.match(text(card(base)), /Do not burn again yet\.\|Burn 5 MFC\|/);
  assert.match(text(card({ ...base, state: 'notIncluded' })), /Burn 5 MFC\|Nothing was burned and no fee was charged\. You can try again\./);
  assert.match(text(card({ ...base, state: 'included', blockNumber: 7 })), /Burned after all\|Burn 5 MFC\|The transaction was found in block 7\. Do not burn again\./);
  assert.match(text(card({ ...base, state: 'failed', error: 'BadOrigin' })), /Burn included but failed: only the fee was charged/);
  assert.match(pendingError('RPC connection was lost', true), /The burn may still go through: check History before burning again\./);
  assert.match(pendingError('RPC connection was lost'), /The payment may still go through: check History before sending again\./);
});

test('one confirmation at a time: a password during a biometric prompt, a late answer, a changed card', async () => {
  const signed = [];
  const confirm = () => (password) => { signed.push(password); };
  const gate = createConfirmGate();
  gate.show();
  let touch;
  const prompt = gate.run(() => new Promise((done) => { touch = done; }), confirm);
  assert.equal(await gate.run(() => 'typed', confirm), 'ignored');
  touch('finger');
  assert.equal(await prompt, 'confirmed');
  assert.deepEqual(signed, ['finger']);
  // The card is gone when the prompt answers.
  const late = gate.run(() => new Promise((done) => { touch = done; }), confirm);
  gate.hide();
  touch('late');
  assert.equal(await late, 'ignored');
  // The card is there, but may no longer be confirmed: another word, a pending transaction.
  gate.show();
  assert.equal(await gate.run(() => 'x', () => undefined), 'changed');
  // A cancelled prompt leaves the password usable.
  await assert.rejects(gate.run(() => Promise.reject(new Error('cancelled')), confirm), /cancelled/);
  assert.equal(await gate.run(() => 'typed', confirm), 'confirmed');
  assert.deepEqual(signed, ['finger', 'typed']);
});

test('every card that signs is a new one for a new review', () => {
  for (const file of ['src/ui/ChainPanel.tsx', 'src/ui/MultisendPanel.tsx', 'src/ui/AssetPanel.tsx']) {
    const cards = (name) => read(file).split(`<${name} key={preview.reviewId} `).length - 1;
    assert.deepEqual([cards('ConfirmSigning'), cards('ConfirmBurn')], [1, file.includes('Multisend') ? 0 : 1], file);
    assert.equal(read(file).match(/<Confirm(Signing|Burn) /g).length, file.includes('Multisend') ? 1 : 2, file);
  }
});

test('a burn that no block has comes back to the form with the address, not with words about it', () => {
  assert.equal(accountAddress(ZERO), zero);
  for (const file of ['src/ui/ChainPanel.tsx', 'src/ui/AssetPanel.tsx']) {
    assert.match(read(file), /setRecipient\(accountAddress\(last\.recipient!\)\)/);
    assert.doesNotMatch(read(file), /setRecipient\(recipientDisplay/);
  }
});

test('Android: the same review, the burn button with biometrics, one prompt for one signature', () => {
  // The app shows this source in its WebView; the native prompt answers through the same function.
  const signing = read('src/ui/ConfirmSigning.tsx');
  assert.match(signing, /requestBiometricUnlock/);
  assert.match(read('src/web/biometric.ts'), /if \(globalThis\.MFCoinBiometric\) \{\s+const password = await invoke\(\(callbackId\) => nativeBridge\(\)\.unlock\(callbackId\)/);
  assert.match(read('src/ui/Burn.tsx'), /biometricLabel="Burn with biometrics"/);
  assert.match(read('android/app/build.gradle'), /versionCode 738\n\s+versionName '0\.7\.35\.1'/);
});
