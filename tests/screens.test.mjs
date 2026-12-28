import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';

const require = createRequire(import.meta.url);
const view = require(join(process.env.MFC_TEST_BUILD, 'balance-view.cjs'));
const { batchAssetTitle, tokenTabLabel } = require(join(process.env.MFC_TEST_BUILD, 'format.cjs'));
const { balanceCardHtml, reviewHtml } = require(join(process.env.MFC_TEST_BUILD, 'screens-test-api.cjs'));

const A = '1250500000000000', B = '1893750000000000';
const proven = (free = A, block = 412345) => ({ status: 'proven', free, block });
const card = (node, proof, loadError = '') => balanceCardHtml({ node, proof, loadError, onRefresh() {} });
const text = (html) => html.replace(/<[^>]+>/g, '|').replace(/\|+/g, '|');

test('balance: the proven number is the large one, in the accent colour, with a grouped block number', () => {
  const html = card(A, proven());
  assert.match(html, /class="balance-value" title="1,250.5 MFC">1,250<small>.5000000 MFC/);
  assert.match(html, /Proven by the validators at block 412,345</);
  assert.doesNotMatch(html, /Node:|is-unproven|balance-warning/);
  // The proof may come before the node's answer.
  assert.match(card('', proven()), />1,250<small>/);
});

test('balance: before a proof the node number is plain and says so', () => {
  const html = card(A, undefined);
  assert.match(html, /class="balance-value is-unproven"/);
  assert.match(html, /Not proven yet: this is what the node says. Checking…/);
  assert.match(card('', undefined), /Loading….*Checking the balance…/);
  assert.match(card(A, { status: 'unproven', reason: 'x' }), /is-unproven.*Not proven: this is only what the node says/);
  assert.match(card(A, { status: 'alarm' }), /is-unproven.*Two histories of the network were found/);
  assert.match(card(A, { status: 'unproven', reason: 'x', update: true }), /is-unproven.*update required/);
});

test('balance: a node that differs never gets the large number; first a waiting line, not a warning', () => {
  const html = card(B, proven());
  assert.match(html, /class="balance-value" title="1,250.5 MFC"/);
  assert.match(html, /Node: 1,893.75 MFC. Waiting for the proof…/);
  assert.doesNotMatch(html, /balance-warning/);
  assert.equal(view.PROOF_WAIT_MS, 120_000);
  assert.equal(view.nodeWarningText(B), 'The node reports a different balance: 1,893.75 MFC. Do not rely on it, use the proven balance above.');
  // The last request to the node failed: its older number is not compared.
  assert.doesNotMatch(card(B, proven(), 'No answer'), /Node:/);
});

test('balance: without a light client for the network it stays as before, with no endless checking', () => {
  const html = card(A, { status: 'unavailable' });
  assert.match(html, /class="balance-value" title/);
  assert.equal(text(html), '|Available|Refresh|1,250|.5000000 MFC|');
});

test('balance: a proven number is not replaced by a failed or older proof, but alarm and update always win', () => {
  const old = proven();
  assert.equal(view.nextProof(old, { status: 'unproven', reason: 'time limit' }), old);
  assert.equal(view.nextProof(old, proven(B, 412344)), old);
  for (const next of [proven(B, 412346), { status: 'alarm' }, { status: 'unproven', reason: 'x', update: true }, { status: 'unavailable' }]) assert.equal(view.nextProof(old, next), next);
  const failed = { status: 'unproven', reason: 'x' };
  assert.equal(view.nextProof(undefined, failed), failed);
});

test('lists: only the number proven for the open account is without the mark', () => {
  const proof = { accountId: '0x01', view: proven() };
  assert.equal(view.needsUnprovenMark(proof, '0x01', A), false);
  assert.equal(view.needsUnprovenMark(proof, '0x01', B), true);
  assert.equal(view.needsUnprovenMark(proof, '0x02', A), true);
  assert.equal(view.needsUnprovenMark(undefined, '0x01', A), true);
  assert.equal(view.needsUnprovenMark({ accountId: '0x01' }, '0x01', A), true);
  assert.equal(view.needsUnprovenMark({ accountId: '0x01', view: { status: 'unavailable' } }, '0x02', A), false);
});

test('the payment preview and the limits never use the number of the balance card', () => {
  const panel = readFileSync('src/ui/ChainPanel.tsx', 'utf8');
  const part = (from, to) => panel.slice(panel.indexOf(from), panel.indexOf(to));
  const sending = part('async function previewTransfer', 'const errorMessage') + part('<details className="send-panel">', 'Watch-only accounts cannot');
  assert.ok(sending.length > 3000);
  assert.doesNotMatch(sending, /\bproven\b|\bbalance\b/);
  assert.match(panel, /type: 'chain\.preview', request: \{ sender: account\.accountId, recipient: recipient\.trim\(\), amount \}/);
});

test('send to many: tokens are named with their ID and UNVERIFIED, MFC as the native coin', () => {
  assert.equal(batchAssetTitle(null, 'MFC'), 'MFC (native coin)');
  assert.equal(batchAssetTitle(42, 'EXMPL'), 'TOKEN #42 · EXMPL · UNVERIFIED');
  assert.equal(batchAssetTitle(0, 'MFC'), 'TOKEN #0 · MFC · UNVERIFIED');
  assert.equal(batchAssetTitle(42, '\u202e'), 'TOKEN #42 · UNVERIFIED');
  assert.equal(tokenTabLabel(42, 'EXMPL'), 'EXMPL · #42');
  assert.equal(tokenTabLabel(42, '\u200b'), '#42');
});

test('send to many: every recipient is a button that names its full address, closed at first', () => {
  const address = `mfcx1${'q'.repeat(58)}`;
  const html = reviewHtml({ rows: [{ address, accountId: '0x01', amount: '12500000' }, { address, accountId: '0x01', amount: '1', newAccount: true }], decimals: 6 });
  assert.match(html, /Tap a recipient to see the full address\./);
  assert.equal(html.match(/<button class="review-row" type="button" aria-expanded="false" aria-controls="review-address-\d"/g).length, 2);
  assert.equal(html.match(new RegExp(`hidden="">${address}<`, 'g')).length, 2);
  assert.match(html, /<strong>12.5<\/strong>/);
  assert.equal(html.match(/<small>new<\/small>/g).length, 1);
});

test('the large spinner belongs to the full-screen state only', () => {
  const styles = readFileSync('public/styles.css', 'utf8');
  const sizes = styles.split('\n').filter((line) => /transaction-spinner \{[^}]*width: \d+px/.test(line));
  assert.equal(sizes.length, 2);
  assert.match(sizes[0], /^\.transaction-spinner \{ width: 16px/);
  assert.match(sizes[1], /^\.transaction-state \.transaction-spinner \{.*width: 42px/);
});
