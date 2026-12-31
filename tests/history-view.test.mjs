import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { build } from 'esbuild';

// History of MFC: days and times of the device, signs only where the data is certain, no made-up time or address.
process.env.TZ = 'Europe/Athens';
globalThis.chrome = { runtime: {}, storage: { local: { get: (_key, done) => done({}), set: (_values, done) => done() } } };
const outfile = join(process.env.MFC_TEST_BUILD, 'history-list.cjs');
await build({
  stdin: { resolveDir: '.', loader: 'tsx', contents: `
    import { renderToStaticMarkup } from 'react-dom/server';
    import HistoryList from './src/ui/HistoryList';
    export * from './src/ui/history-view';
    export { historyTitle } from './src/ui/format';
    export const list = (entries, accountId) => renderToStaticMarkup(<HistoryList entries={entries} accountId={accountId} />);` },
  outfile, bundle: true, platform: 'node', format: 'cjs', target: ['node20'], jsx: 'automatic', logLevel: 'error'
});
const { historyDays, historyDetail, historyRows, historySign, historyState, historyTime, historyTitle, list } = createRequire(import.meta.url)(outfile);

const ME = `0x${'11'.repeat(32)}`;
const OTHER = `0x${'33'.repeat(32)}`;
const ZERO = `0x${'00'.repeat(32)}`;
const NOW = Date.UTC(2026, 11, 31, 12, 5);
const sent = { sender: ME, recipient: OTHER, amount: '12500000000000', fee: '1480000000', hash: `0x${'ab'.repeat(32)}`, blockHash: null, status: 'finalized', timestamp: NOW };
const received = { ...sent, sender: OTHER, recipient: ME };
const SHORT = /^(To|From) t?mfcx1\w{4,5}…\w{6}/;

test('days and times are those of the device, also around midnight', () => {
  // Athens is two hours ahead in winter: 22:30 UTC is already the next day.
  const late = { ...sent, timestamp: Date.UTC(2026, 11, 30, 22, 30) };
  const before = { ...sent, timestamp: Date.UTC(2026, 11, 30, 21, 51) };
  const days = historyDays([sent, late, before], NOW);
  assert.deepEqual(days.map(({ title, entries }) => [title, entries.length]), [['Today', 2], ['30 December 2026', 1]]);
  assert.deepEqual([sent, late, before].map(historyTime), ['14:05', '00:30', '23:51']);
  // The next day the same entries are no longer «Today».
  assert.deepEqual(historyDays([sent], NOW + 86_400_000).map(({ title }) => title), ['31 December 2026']);
});

test('without a valid time there is no time and no day', () => {
  const broken = [NaN, 0, -1, undefined, null, 'x', 9e99].map((timestamp) => ({ ...sent, timestamp }));
  assert.deepEqual(broken.map(historyTime), broken.map(() => ''));
  const days = historyDays([broken[0], sent, ...broken.slice(1)], NOW);
  assert.deepEqual(days.map(({ title, entries }) => [title, entries.length]), [['Today', 1], ['Date unknown', broken.length]]);
  assert.doesNotMatch(list(broken, ME), /1970|Invalid|NaN/);
});

test('signs: only when the direction is certain and the amount moved', () => {
  const sign = (change, base = sent) => historySign({ ...base, ...change }, ME);
  assert.equal(sign({}), '−');
  assert.equal(sign({ kind: 'transfer' }), '−');
  assert.equal(sign({ status: 'pending' }), '−');
  assert.equal(sign({ recipient: ZERO }), '−');
  assert.equal(sign({ recipient: null }), '−');
  assert.equal(sign({ kind: 'multisend', recipient: null }), '−');
  assert.equal(sign({}, received), '+');
  assert.equal(sign({ sender: null }, received), '+');
  assert.equal(sign({ kind: 'deposit', sender: null, recipient: ME }), '+');
  for (const kind of ['withdraw', 'dustLost', 'slashed']) assert.equal(sign({ kind, recipient: null }), '−', kind);
  for (const kind of ['reserved', 'unreserved', 'newer']) assert.equal(sign({ kind, recipient: null }), '', kind);
  for (const change of [{ recipient: ME }, { sender: null, recipient: null }, { sender: OTHER }, { status: 'failed' }, { status: 'dropped' }, { kind: 'deposit' }]) assert.equal(sign(change), '', JSON.stringify(change));
});

test('who and the fee: the fee only on what this account sent, no address that is not there', () => {
  const detail = (change, base = sent) => historyDetail({ ...base, ...change }, ME).text;
  assert.match(detail({}), SHORT);
  assert.match(detail({}), /^To .* · Fee 0\.00148 MFC$/);
  assert.match(detail({}, received), /^From \S+$/);
  assert.doesNotMatch(detail({ status: 'pending' }), /Fee/);
  assert.doesNotMatch(detail({ fee: '0' }), /Fee/);
  assert.equal(detail({ recipient: ZERO }), 'To the burn address · Fee 0.00148 MFC');
  assert.equal(detail({ recipient: null }), 'Fee 0.00148 MFC');
  assert.equal(detail({ recipient: '0x12' }), 'Fee 0.00148 MFC');
  assert.equal(detail({ sender: null }, received), '');
  assert.equal(detail({ kind: 'deposit', sender: null, recipient: ME, blockNumber: 465007 }), 'Block 465,007');
  assert.equal(detail({ kind: 'multisend', recipient: null, recipients: 3 }), 'Fee 0.00148 MFC');
});

test('every status that is not final is said, also an unknown one', () => {
  const state = (change) => historyState({ ...sent, ...change });
  assert.equal(state({}), '');
  assert.equal(state({ status: 'pending' }), 'Waiting for the network');
  assert.equal(state({ status: 'pending', refused: { state: 'checking' } }), 'Being checked. Do not send it again yet.');
  assert.equal(state({ status: 'failed' }), 'Failed');
  assert.equal(state({ status: 'dropped' }), 'Expired or dropped');
  assert.equal(state({ status: 'dropped', refused: { state: 'notIncluded' } }), 'Not included in any block');
  assert.equal(state({ status: 'newer' }), 'newer');
});

test('a row: title, sign, amount, who, time, the mark of the Explorer, and the reason of a failure', () => {
  const text = (entry) => list([entry], ME).replace(/<[^>]+>/g, '|').replace(/\|+/g, '|');
  const today = { ...sent, timestamp: Date.now() };
  assert.match(text(today), /^\|Today\|Sent\|−12\.5 MFC\|To \S+ · Fee 0\.00148 MFC\|\d\d:\d\d \|↗\|$/);
  assert.match(text({ ...today, status: 'pending' }), /\|Waiting for the network\|$/);
  assert.match(text({ ...today, status: 'failed', error: 'balances.InsufficientBalance' }), /\|Sent\|12\.5 MFC\|.*\|Failed\|[^|]+\|$/);
  assert.match(text({ ...today, kind: 'multisend', recipient: null, recipients: 3, assetId: 7, assetAmount: '5', assetDecimals: 0, assetSymbol: 'T\u202eT' }), /\|Batch to 3\|−5 TT\|/);
  assert.match(list([today], ME), /href="[^"]+\/#\/tx\/0x(ab){32}" target="_blank" rel="noreferrer"/);
  assert.equal(historyTitle({ ...today, kind: 'reserved' }, ME), 'Reserved');
});

test('the fee of one payment is said once; a fee of its own and the fee of a batch keep their row', () => {
  const pay = { ...sent, id: '2', kind: 'transfer' };
  const fee = { ...sent, id: '1', kind: 'withdraw', recipient: null, amount: sent.fee };
  const ids = (entries, account = ME) => historyRows(entries, account).map((entry) => entry.id);
  assert.deepEqual(ids([pay, fee]), ['2']);
  assert.match(list([pay, fee], ME), /Fee 0\.00148 MFC/);
  assert.doesNotMatch(list([pay, fee], ME), /Fee \/ withdrawal/);
  assert.deepEqual(ids([fee]), ['1'], 'a token operation has only its fee');
  assert.deepEqual(ids([pay, { ...fee, hash: `0x${'cd'.repeat(32)}` }]), ['2', '1'], 'another transaction');
  assert.deepEqual(ids([{ ...pay, hash: '' }, { ...fee, hash: '' }]), ['2', '1'], 'nothing that links them');
  assert.deepEqual(ids([pay, { ...fee, amount: '1480000001' }]), ['2', '1'], 'another amount was taken');
  assert.deepEqual(ids([{ ...pay, fee: '0' }, fee]), ['2', '1'], 'the payment does not know its fee');
  assert.deepEqual(ids([{ ...pay, status: 'pending' }, fee]), ['2', '1'], 'the fee is not shown while it waits');
  assert.deepEqual(ids([received, { ...fee, sender: OTHER }]), [undefined, '1'], 'not the account of this list');
  const batch = [{ ...pay, id: '4' }, { ...pay, id: '3', recipient: ZERO }, fee];
  assert.deepEqual(ids(batch), ['4', '3', '1']);
  assert.equal(list(batch, ME).match(/0\.00148 MFC/g).length, 1, 'one fee for the whole batch');
  assert.equal(batch[0].fee, sent.fee, 'the entries of the page are not changed');
});
