import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const background = readFileSync('src/background/chain.ts', 'utf8');
const panel = readFileSync('src/ui/ChainPanel.tsx', 'utf8');
const shared = readFileSync('src/shared/chain.ts', 'utf8');

test('native transfer returns submission errors to the UI', () => {
  assert.ok(background.includes('error: outcome.error'));
  assert.ok(shared.includes('error?: string;'));
  assert.ok(panel.includes('if (response.data.error) setError(response.data.error)'));
});

test('native transfer shows immediate progress and errors next to the send form', () => {
  assert.ok(panel.includes('<ConfirmSigning busy={busy} disabled={hasPending} label="Sign and send" busyLabel="Signing and sending…" onConfirm={confirmTransfer} />'));
  assert.ok(panel.indexOf('{error &&') < panel.indexOf('<AssetPanel'));
});


test('native transfer hides the hash while pending and links it after finalization', () => {
  assert.ok(panel.includes('resultHistoryStatus'));
  assert.ok(panel.includes('transactionPending'));
  assert.ok(panel.includes('transaction-spinner'));
  assert.ok(panel.includes('Transaction is on its way. Waiting for finalization…'));
  assert.ok(panel.includes('href={`${EXPLORER_WEB_URL}/#/tx/${result.hash}`}'));
  assert.ok(panel.includes('<code>{result.hash}</code>'));
  assert.ok(!panel.includes('<code>{shortHash(result.hash)}</code>'));
  const styles = readFileSync('public/styles.css', 'utf8');
  assert.ok(styles.includes('@keyframes transaction-spin'));
});

test('native transfer signs only the recipient and amount that were reviewed', async () => {
  const require = createRequire(import.meta.url);
  globalThis.chrome = { runtime: {}, storage: { local: { get: (_key, done) => done({}), set: (_values, done) => done() } } };
  const chain = require(`${process.env.MFC_TEST_BUILD}/chain.cjs`);
  const { encodeAddress } = require(`${process.env.MFC_TEST_BUILD}/dapp-test-api.cjs`);
  const accountId = `0x${'22'.repeat(32)}`;
  const recipient = encodeAddress('tmfcx', accountId);
  const reviewed = { recipient: accountId, amount: '1000000000000', fee: '1', total: '1000000000001', free: '9000000000000', remaining: '7999999999999' };
  const send = (to, amount, confirmed) => chain.transfer('no-such-account', to, amount, '1', confirmed);
  await assert.rejects(send(recipient, '100', reviewed), /changed after review/);
  await assert.rejects(send(encodeAddress('tmfcx', `0x${'33'.repeat(32)}`), '1', reviewed), /changed after review/);
  await assert.rejects(send(recipient, '1', undefined), /Review the payment before signing/);
  // The same payment, however the amount is written, goes on to the next check.
  for (const amount of ['1', '1.0', '1,00']) await assert.rejects(send(recipient, amount, reviewed), /Account not found/);
  assert.ok(/await transfer\([^;]*request\.request\.confirmedPreview, request\.request\.burn\);/.test(readFileSync('src/background.ts', 'utf8')));
});

test('a fee answer for fields that were edited meanwhile is not shown', () => {
  assert.ok(/formRevision\.current \+= 1;\n\s+update\(\);\n\s+setPreview\(undefined\);/.test(panel));
  assert.ok(/revision === formRevision\.current/.test(panel));
  assert.ok(panel.includes('if (current()) setPreview(response.data);'));
  assert.ok(panel.includes('editForm(() => setRecipient(value))') && panel.includes('editForm(() => setAmount(value))'));
  assert.ok(/confirmedPreview: preview, \.\.\.\(preview\.burn \? [^;]*password \}/.test(panel));
});

test('native transfer refuses a first payment the chain would refuse', async () => {
  const require = createRequire(import.meta.url);
  globalThis.chrome = { runtime: {}, storage: { local: { get: (_key, done) => done({}), set: (_values, done) => done() } } };
  const chain = require(`${process.env.MFC_TEST_BUILD}/chain.cjs`);
  const account = (free, reserved = 0n) => ({ data: { free, reserved } });
  const deposit = 1_000_000_000n;
  assert.throws(() => chain.assertRecipientCanReceive(account(0n), deposit - 1n, deposit), /A new account needs at least 0\.001 MFC/);
  assert.doesNotThrow(() => chain.assertRecipientCanReceive(account(0n), deposit, deposit));
  assert.doesNotThrow(() => chain.assertRecipientCanReceive(account(deposit), 1n, deposit));
  assert.doesNotThrow(() => chain.assertRecipientCanReceive(account(0n, deposit), 1n, deposit));
  // The rule is part of the preview, which is also made again right before signing.
  assert.ok(/async function createPreview[\s\S]*?assertRecipientCanReceive\(recipientAccount, amountBase, existentialDeposit\);[\s\S]*?\n}/.test(background));
});

test('a payment that ends after the form stopped waiting: «waiting for finalization» goes, a dropped payment is said in the form', () => {
  const effect = panel.slice(panel.indexOf('// «Waiting for finalization» ends'), panel.indexOf('// A payment that no block has comes back'));
  assert.match(effect, /if \(!resultHistoryStatus \|\| resultHistoryStatus === 'pending'\) return;\n    setNotice\(''\);/);
  assert.match(effect, /=== 'finalized'\) setError\(''\);/);
  assert.match(effect, /=== 'dropped'\) setError\('Transaction expired or was dropped\. Review it before trying again\.'\);/);
  assert.match(effect, /\}, \[resultHistoryStatus\]\);/);
});
