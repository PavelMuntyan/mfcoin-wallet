import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { build } from 'esbuild';

// The card of a refused transaction, with the approved wording.
const outfile = join(process.env.MFC_TEST_BUILD, 'check-card.cjs');
await build({
  stdin: { resolveDir: resolve('.'), loader: 'tsx', contents: `
    import { renderToStaticMarkup } from 'react-dom/server';
    import CheckCard from './src/ui/CheckCard';
    export { historyStatus } from './src/ui/CheckCard';
    export { friendlyError } from './src/ui/messages';
    export const render = (check) => renderToStaticMarkup(<CheckCard check={check} onClose={() => {}} />);` },
  outfile, bundle: true, platform: 'node', format: 'cjs', target: ['node20'], jsx: 'automatic', logLevel: 'error'
});
const { friendlyError, historyStatus, render } = createRequire(import.meta.url)(outfile);
const text = (html) => html.replace(/<[^>]+>/g, '|').replace(/\|+/g, '|');
const base = { kind: 'transfer', hash: `0x${'ab'.repeat(32)}`, timestamp: 1, checked: 16, total: 64, offline: false, recipient: `0x${'33'.repeat(32)}`, amount: '25000000000000', state: 'checking', answer: 'Transaction is outdated (1010)' };
const batch = { ...base, kind: 'multisend', recipient: null, recipients: 5, amount: '162750000000000' };

test('checking: progress, time and the answer of the node, and no way to close it', () => {
  const html = render(base);
  const shown = text(html);
  for (const part of ['Not confirmed. Do not send it again yet.', '25 MFC to ', 'This node refused the transaction, but it may still reach the network. The wallet is checking the blocks.', 'About 5 min left', '16 of 64 blocks checked', 'Node’s answer: Transaction is outdated (1010)']) assert.ok(shown.includes(part), part);
  assert.match(html, /aria-valuemax="64" aria-valuenow="16"/);
  assert.doesNotMatch(html, /<button/);
  assert.match(text(render({ ...base, checked: 64 })), /About 1 min left/);
  assert.match(text(render(batch)), /162\.75 MFC to 5 recipients\|This node refused the batch/);
});

test('offline: the check waits, without a promised time', () => {
  const shown = text(render({ ...base, offline: true }));
  assert.ok(shown.includes('Cannot read the blocks now. The check continues when the connection is back.'));
  assert.doesNotMatch(shown, /min left|This node refused/);
});

test('the final cards say what happened and stay until Close', () => {
  const cases = [
    [{ ...base, state: 'notIncluded' }, 'Not included in any block', 'Nothing was paid and no fee was charged. You can send again.', false],
    [{ ...batch, state: 'notIncluded' }, 'Not included in any block', 'Nobody was paid and no fee was charged. You can send again.', false],
    [{ ...base, state: 'included', blockNumber: 412391 }, 'Paid after all', 'The transaction was found in block 412,391. Do not send it again.', true],
    [{ ...batch, state: 'included', blockNumber: 412391, rowStatus: Array(5).fill('paid') }, 'Paid after all: 5 of 5', 'The batch was found in block 412,391. Do not send it again.', true],
    [{ ...base, kind: 'document', recipient: null, state: 'notIncluded' }, 'Not included in any block', 'Nothing was recorded and no fee was charged. You can try again.', false],
    [{ ...base, kind: 'digital', recipient: null, state: 'included', blockNumber: 412391 }, 'Recorded after all', 'The transaction was found in block 412,391. Do not send it again.', true],
    [{ ...base, state: 'failed', error: 'BadOrigin' }, 'Transaction included but failed', 'BadOrigin', true],
    [{ ...base, state: 'notSent', blockNumber: 7 }, 'The tokens were not sent', 'was found in block 7. You can send again.', true]
  ];
  for (const [check, title, body, link] of cases) {
    const html = render(check);
    assert.ok(text(html).includes(title) && text(html).includes(body), title);
    assert.match(html, />Close<\/button>/);
    assert.equal(html.includes('Open in Explorer'), link, title);
  }
  assert.doesNotMatch(render({ ...base, state: 'notIncluded', superseded: true }), /send again/i);
});

test('history words and a crashed runtime call', () => {
  assert.deepEqual([
    historyStatus({ status: 'pending' }), historyStatus({ status: 'pending', refused: { state: 'checking' } }),
    historyStatus({ status: 'dropped', refused: { state: 'notIncluded' } }), historyStatus({ status: 'dropped' }), historyStatus({ status: 'finalized', refused: { state: 'included' } })
  ], ['pending', 'checking', 'not included', 'dropped', 'finalized']);
  assert.equal(friendlyError('4003: Client error: Execution failed: wasm trap: wasm `unreachable` instruction executed\nWASM backtrace: 0: 0x1'), 'The MFCoin network could not process this request. Wait a minute and try again.');
});
