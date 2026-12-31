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
const card = (node, proof, loadError = '') => balanceCardHtml({ node: node ? { free: node, existentialDeposit: '1', block: 412350 } : undefined, proof, loadError, onRefresh() {} });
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
  assert.match(card(A, { status: 'alarm' }), /Two histories of the network were found.*is-unproven/);
  assert.match(card(A, { status: 'unproven', reason: 'x', update: true }), /is-unproven.*update required/);
});

test('balance: a node that differs never gets the large number; first a waiting line, not a warning', () => {
  const html = card(B, proven());
  assert.match(html, /class="balance-value" title="1,250.5 MFC"/);
  assert.match(html, /Node: 1,893.75 MFC. Waiting for the proof…/);
  assert.doesNotMatch(html, /balance-warning/);
  assert.equal(view.PROOF_WAIT_MS, 120_000);
  assert.equal(view.nodeWarningText(B), 'The node reports a different balance: 1,893.75 MFC. Do not rely on it, use the proven balance.');
  // The last request to the node failed: its older number is not held against the proof.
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

/** Runs answers through the card's rule: [seconds, node number, node block, proof answer, node failed]. */
function follow(steps) {
  let claim, shown;
  const seen = [];
  for (const [seconds, free, block, answer, failed = false] of steps) {
    shown = view.nextProof(shown, answer);
    claim = view.nextClaim(claim, { free, existentialDeposit: '1', block }, failed, shown, seconds * 1000);
    seen.push({ large: view.balanceCard(free, shown).shown, claim, red: Boolean(claim?.contradicted) && seconds * 1000 - claim.since >= view.PROOF_WAIT_MS });
  }
  return seen;
}
const refused = { status: 'unproven', reason: 'time limit' };

test('balance: a real payment while the proofs fail or are old is never called wrong', () => {
  const seen = follow([
    [0, A, 412350, proven(A, 412345)], [10, B, 412352, proven(A, 412345)],
    ...Array.from({ length: 60 }, (_, i) => [30 + i * 20, B, 412355 + i * 3, i % 3 === 0 ? proven(A, 412345) : i % 3 === 1 ? proven(A, 412340) : refused]),
    // Proven again, but only up to a block before the payment.
    [1300, B, 412600, proven(A, 412351)]
  ]);
  assert.ok(seen.every((step) => !step.red && step.large === A));
  assert.equal(seen.at(-1).claim.since, 10_000);
  // The light client comes back and proves it.
  const last = follow([[0, B, 412352, proven(A, 412345)], [900, B, 412500, refused], [920, B, 412503, proven(B, 412501)]]).at(-1);
  assert.deepEqual([last.large, last.claim, last.red], [B, undefined, false]);
});

test('balance: a later proof for a block that should contain the number of the node is the evidence for the warning', () => {
  const steps = [[0, B, 412352, proven()], [20, B, 412355, proven(A, 412351)], [40, B, 412358, proven(A, 412352)], [119, B, 412370, proven(A, 412368)], [120, B, 412370, proven(A, 412368)]];
  assert.deepEqual(follow(steps).map((step) => [step.red, Boolean(step.claim.contradicted)]), [[false, false], [false, false], [false, true], [false, true], [true, true]]);
  // Another false number does not start the two minutes again, and refusing to prove afterwards takes nothing back.
  assert.equal(follow([...steps.slice(0, 4), [130, '9', 412372, refused]]).at(-1).red, true);
  // Evidence that comes only after two minutes counts at once.
  assert.deepEqual(follow([[0, B, 412352, proven()], [300, B, 412400, refused], [320, B, 412403, proven(A, 412401)]]).map((step) => step.red), [false, false, true]);
});

test('balance: a miner, whose proven number keeps moving behind the one of the node, sees no warning', () => {
  const steps = Array.from({ length: 40 }, (_, i) => [i * 20, String(1000 + i * 3 + 2), 1000 + i * 3 + 2, proven(String(1000 + i * 3), 1000 + i * 3)]);
  assert.ok(follow(steps).every((step) => !step.red && !step.claim.contradicted));
});

test('balance: a late, failed or blockless answer of the node is no claim that a proof can contradict', () => {
  // The proof was already ahead of the node's answer; then the node fails; then its block is not known.
  const late = follow([[0, B, 412340, proven()], [130, B, 412340, proven(A, 412400)], [150, B, 412340, proven(A, 412410), true], [170, B, undefined, proven(A, 412420)]]);
  assert.ok(late.every((step) => !step.red));
  assert.equal(view.nextClaim(undefined, { free: B, block: 412400 }, true, proven(), 0), undefined);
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
  // The form shows the number, but only as a text that is made elsewhere.
  const sending = part('async function previewTransfer', 'const errorMessage') + part('function sendView()', '<section className="chain-panel">');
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

test('community assets: the block number is grouped like in the balance card', () => {
  const { assetProofText } = require(join(process.env.MFC_TEST_BUILD, 'format.cjs'));
  assert.equal(assetProofText({ status: 'proven', balance: '5', decimals: 0, symbol: 'TST', block: 1412345 }, '5 TST'), 'Proven by the validators at block 1,412,345');
});

test('all networks: only the MFC number carries the mark, by the same rule as in the network list', () => {
  const networks = readFileSync('src/ui/Networks.tsx', 'utf8');
  assert.equal(networks.match(/className="unproven-mark"/g).length, 2);
  assert.equal(networks.match(/\{mfcUnproven && <small className="unproven-mark">not proven<\/small>\}/g).length, 2);
  assert.equal(readFileSync('src/ui/AccountDashboard.tsx', 'utf8').match(/mfcUnproven=\{mfcUnproven\}/g).length, 2);
});

test('the large spinner belongs to the full-screen state only', () => {
  const styles = readFileSync('public/styles.css', 'utf8');
  const sizes = styles.split('\n').filter((line) => /transaction-spinner \{[^}]*width: \d+px/.test(line));
  assert.match(sizes[0], /^\.transaction-spinner \{ width: 16px/);
  const large = sizes.filter((line) => !/width: 16px/.test(line));
  assert.equal(large.length, 1);
  assert.match(large[0], /^\.transaction-state \.transaction-spinner \{.*width: 42px/);
});
