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
    export { historyTitle } from './src/ui/format';
    export { pendingError } from './src/ui/messages';
    export const card = (check) => renderToStaticMarkup(<CheckCard check={check} onClose={() => {}} />);
    export const confirm = (props) => renderToStaticMarkup(<ConfirmSigning {...props} onConfirm={() => {}} />);` },
  outfile, bundle: true, platform: 'node', format: 'cjs', target: ['node20'], jsx: 'automatic', logLevel: 'error'
});
const { historyTitle, pendingError, card, confirm } = require(outfile);
const chain = require(`${process.env.MFC_TEST_BUILD}/chain.cjs`);
const { encodeAddress } = require(`${process.env.MFC_TEST_BUILD}/dapp-test-api.cjs`);
const read = (file) => readFileSync(file, 'utf8');

const ZERO = `0x${'00'.repeat(32)}`;
const OTHER = `0x${'33'.repeat(32)}`;
const zero = encodeAddress('tmfcx', ZERO);
const other = encodeAddress('tmfcx', OTHER);
const ONE = '1000000000000';
const reviewed = (change = {}) => ({ burn: true, recipient: ZERO, amount: ONE, fee: '1', total: '1000000000001', free: '9000000000000', remaining: '7999999999999', ...change });
const word = (change = {}) => ({ word: 'BURN', amount: ONE, ...change });
// An unknown account: whatever passes the checks of the review stops there, before any key or connection.
const send = (to, amount, confirmed, burn) => chain.transfer('no-such-account', to, amount, '1', confirmed, burn);

test('an ordinary payment request never reaches the zero account', async () => {
  await assert.rejects(send(zero, '1', reviewed()), /zero \(burn\) address/);
  await assert.rejects(send(zero, '1', reviewed(), null), /zero \(burn\) address/);
  await assert.rejects(send(zero, '1', reviewed({ burn: undefined })), /zero \(burn\) address/);
  await assert.rejects(send(zero, '1', reviewed({ burn: undefined }), word()), /zero \(burn\) address/);
  await assert.rejects(send(zero, '1', undefined, word()), /Review the payment before signing/);
});

test('only the exact word confirms a burn', async () => {
  for (const wrong of ['', 'burn', 'Burn', 'BURN ', ' BURN', 'BURNN', undefined, true, ['BURN']]) {
    await assert.rejects(send(zero, '1', reviewed(), word({ word: wrong })), /Type BURN to confirm/, String(wrong));
  }
  await assert.rejects(send(zero, '1', reviewed(), word()), /Account not found/);
});

test('the confirmation belongs to one review: another amount or recipient is refused', async () => {
  await assert.rejects(send(zero, '100', reviewed(), word()), /changed after review/);
  await assert.rejects(send(zero, '100', reviewed({ amount: '100000000000000' }), word()), /changed after review/);
  await assert.rejects(send(zero, '1', reviewed(), word({ amount: undefined })), /changed after review/);
  await assert.rejects(send(other, '1', reviewed(), word()), /changed after review/);
  await assert.rejects(send(zero, '1', reviewed({ recipient: OTHER }), word()), /changed after review/);
  await assert.rejects(send(other, '1', reviewed({ recipient: OTHER }), word()), /not a burn/);
  await assert.rejects(send(other, '1', reviewed({ recipient: OTHER, burn: undefined }), word()), /not a burn/);
});

test('right before signing the new preview must agree with the confirmation; the password is asked as always', () => {
  const background = read('src/background/chain.ts');
  const unlocked = background.slice(background.indexOf('async function transferUnlocked'), background.indexOf('export async function transfer('));
  const guard = unlocked.indexOf('if (Boolean(preview.burn) !== burnConfirmed) throw');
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
  assert.ok(signing.includes('if (!password || busy || disabled) return;'));
  assert.ok(signing.includes('disabled={busy || disabled} onClick={useBiometrics}'));
  const panel = read('src/ui/ChainPanel.tsx');
  assert.ok(panel.includes('disabled={hasPending || burnWord !== BURN_WORD}'));
  assert.ok(panel.includes("useEffect(() => { setBurnWord(''); }, [preview]);"));
  assert.ok(panel.includes('These MFC will be destroyed for good. Nobody can return them.'));
  assert.ok(panel.includes("resultStatus === 'finalized' ? result.burn ? `✓ ${formatMfc(result.amount)} burned`"));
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
