import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';

const require = createRequire(import.meta.url);
globalThis.chrome ??= { storage: { local: { get(_key, done) { done({}); }, set(_values, done) { done?.(); } } }, runtime: {} };
const api = require(`${process.env.MFC_TEST_BUILD}/multisend-test-api.cjs`);

// Test builds are Testnet builds (tmfcx); the Main Net prefix must be refused there.
const NETWORK = 'testnet';
const SENDER = `0x${'aa'.repeat(32)}`;
const id = (byte) => `0x${byte.repeat(32)}`;
const addr = (byte, hrp = 'tmfcx') => api.encodeAddress(hrp, id(byte));
const options = (extra = {}) => ({ network: NETWORK, sender: SENDER, assetId: null, decimals: 12, ...extra });

test('CSV: address,amount[,asset] with header, comments, BOM, CRLF, semicolon, tab and quotes', () => {
  const text = `\uFEFFaddress,amount,asset\r\n# payroll\r\n${addr('11')},1.5\r\n\r\n"${addr('22')}";"0.000000000001"\n${addr('33')}\t7\tMFC\n`;
  const parsed = api.parseMultisendCsv(text);
  assert.deepEqual(parsed.errors, []);
  assert.deepEqual(parsed.rows, [
    { address: addr('11'), amount: '1.5', line: 3 },
    { address: addr('22'), amount: '0.000000000001', line: 5 },
    { address: addr('33'), amount: '7', asset: 'MFC', line: 6 }
  ]);
});

test('CSV: malformed lines are reported with their line number', () => {
  const parsed = api.parseMultisendCsv(`${addr('11')}\n${addr('22')},1,MFC,extra\n,5\n${addr('33')},2`);
  assert.deepEqual(parsed.errors, [
    'Line 1: expected address,amount or address,amount,asset',
    'Line 2: expected address,amount or address,amount,asset',
    'Line 3: expected address,amount or address,amount,asset'
  ]);
  assert.equal(parsed.rows.length, 1);
  // a thousands separator becomes an extra column, so it is refused instead of read as 1
  const thousands = api.validateMultisendRows(api.parseMultisendCsv(`${addr('11')},1,000`).rows, options());
  assert.equal(thousands.valid, false);
});

test('validation: network, checksum, case, zero account, own address, duplicates', () => {
  const good = addr('11');
  const badChecksum = `${good.slice(0, -1)}${good.endsWith('q') ? 'p' : 'q'}`;
  const result = api.validateMultisendRows([
    { address: good, amount: '1' },
    { address: addr('22', 'mfcx'), amount: '1' },
    { address: badChecksum, amount: '1' },
    { address: good.toUpperCase(), amount: '1' },
    { address: addr('00'), amount: '1' },
    { address: api.encodeAddress('tmfcx', SENDER), amount: '1' },
    { address: good, amount: '2' }
  ], options());
  assert.equal(result.valid, false);
  const errors = result.rows.map((row) => row.error || '');
  assert.equal(errors[0], '');
  assert.match(errors[1], /not a Testnet address/);
  assert.match(errors[2], /checksum/);
  assert.match(errors[3], /lowercase/);
  assert.match(errors[4], /zero \(burn\) address is not allowed/);
  assert.match(errors[5], /your own address/);
  assert.equal(errors[6], '');
  assert.match(result.rows[6].warning, /same address as row 1/);
  assert.equal(result.warnings.length, 1);
});

test('validation: amounts are exact, positive and within the asset decimals', () => {
  const rows = (amounts) => amounts.map((amount, index) => ({ address: addr((index + 1).toString(16).padStart(2, '0')), amount }));
  const mfc = api.validateMultisendRows(rows(['1', '0.000000000001', '12.5', '0', '1.0000000000001', '1e3', '-1', ' 2 ', '0x10']), options());
  assert.deepEqual(mfc.rows.map((row) => row.amount ?? null), ['1000000000000', '1', '12500000000000', null, null, null, null, '2000000000000', null]);
  assert.equal(mfc.errors.length, 5);
  assert.match(mfc.rows[3].error, /greater than zero/);
  assert.match(mfc.rows[4].error, /at most 12 decimal places/);
  const token = api.validateMultisendRows(rows(['5', '0.5']), options({ assetId: 10, decimals: 0 }));
  assert.equal(token.rows[0].amount, '5');
  assert.match(token.rows[1].error, /whole number/);
  const ok = api.validateMultisendRows(rows(['1', '2.25']), options({ assetId: 10, decimals: 2 }));
  assert.equal(ok.valid, true);
  assert.equal(ok.total, '325');
});

test('validation: one asset per batch; the CSV asset column must match', () => {
  const rows = [{ address: addr('11'), amount: '1', asset: '10' }, { address: addr('22'), amount: '1', asset: 'MFC' }, { address: addr('33'), amount: '1' }];
  const asToken = api.validateMultisendRows(rows, options({ assetId: 10, decimals: 0 }));
  assert.deepEqual(asToken.rows.map((row) => Boolean(row.error)), [false, true, false]);
  const asMfc = api.validateMultisendRows(rows, options());
  assert.deepEqual(asMfc.rows.map((row) => Boolean(row.error)), [true, false, false]);
  assert.match(asMfc.rows[0].error, /one batch carries one asset/);
});

test('validation: at most 100 recipients, at least one', () => {
  const make = (count) => Array.from({ length: count }, (_, index) => ({ address: api.encodeAddress('tmfcx', `0x${(index + 1).toString(16).padStart(64, '0')}`), amount: '0.01' }));
  assert.equal(api.MULTISEND_MAX_RECIPIENTS, 100);
  const full = api.validateMultisendRows(make(100), options());
  assert.equal(full.valid, true);
  assert.equal(full.total, String(100n * 10_000_000_000n));
  const over = api.validateMultisendRows(make(101), options());
  assert.equal(over.valid, false);
  assert.match(over.errors[0], /At most 100 recipients per batch \(101 given\)/);
  assert.match(api.validateMultisendRows([], options()).errors[0], /at least one recipient/);
});

test('fee cap: never above the reviewed fee, never above the 1 MFC batch ceiling', () => {
  assert.doesNotThrow(() => api.assertMultisendFee(45_275_677_863n, '45275677863'));
  assert.doesNotThrow(() => api.assertMultisendFee(40_000_000_000n, '45275677863'));
  assert.throws(() => api.assertMultisendFee(45_275_677_864n, '45275677863'), /Fee increased after preview/);
  assert.throws(() => api.assertMultisendFee(1_000_000_000_001n, '2000000000000'), /above the 1 MFC limit/);
  assert.throws(() => api.assertMultisendFee(1n, ''), /valid maximum fee/);
  assert.throws(() => api.assertMultisendFee(1n, '1.5'), /valid maximum fee/);
});

async function mainNetTx() {
  const { expandMetadata, Metadata, TypeRegistry } = await import('@polkadot/types');
  const registry = new TypeRegistry();
  const metadata = new Metadata(registry, gunzipSync(readFileSync(new URL('./fixtures/mainnet-125-metadata.scale.gz', import.meta.url))));
  registry.setMetadata(metadata);
  return { registry, decorated: expandMetadata(registry, metadata) };
}

test('batch call: Main Net runtime 125 metadata, byte-exact with polkadot.js ApiPromise on Main Net', async () => {
  const { decorated, registry } = await mainNetTx();
  // Expected bytes were produced on 2026-12-25 by @polkadot/api 16.4.4 connected to Main Net (spec 125).
  const mfc = api.buildMultisendCall(decorated.tx, null, [{ accountId: id('22'), amount: 1_000_000_000_000n }, { accountId: id('33'), amount: 2_500_000_000_000n }]);
  assert.equal(mfc.toHex(), '0x0d02080403002222222222222222222222222222222222222222222222222222222222222222070010a5d4e804030033333333333333333333333333333333333333333333333333333333333333330b00a89c134602');
  assert.equal(`${mfc.section}.${mfc.method}`, 'utility.batchAll');
  const calls = mfc.args[0];
  assert.equal(calls.length, 2);
  assert.equal(`${calls[0].section}.${calls[0].method}`, 'balances.transferKeepAlive');
  assert.equal(calls[1].args[0].type, 'Id'); // MultiAddress::Id, built from the 0x account ID
  assert.equal(calls[1].args[0].value.toHex(), id('33'));
  assert.equal(calls[1].args[1].toString(), '2500000000000');
  const token = api.buildMultisendCall(decorated.tx, 10, [{ accountId: id('22'), amount: 5n }]);
  assert.equal(token.toHex(), '0x0d02040c080a00000000222222222222222222222222222222222222222222222222222222222222222214');
  assert.equal(`${token.args[0][0].section}.${token.args[0][0].method}`, 'assets.transfer');
  // decoding the bytes back gives the same recipients and amounts
  const decoded = registry.createType('Call', mfc.toU8a());
  assert.equal(decoded.args[0][0].args[1].toString(), '1000000000000');
});

test('batch call: 100 recipients fits easily; bare bytes and bad amounts are refused', async () => {
  const { decorated } = await mainNetTx();
  const transfers = Array.from({ length: 100 }, (_, index) => ({ accountId: `0x${(index + 1).toString(16).padStart(64, '0')}`, amount: 123_456_789_012_345_678n }));
  const mfc = api.buildMultisendCall(decorated.tx, null, transfers);
  assert.equal(mfc.args[0].length, 100);
  assert.ok(mfc.encodedLength < 5_000, `MFC batch is ${mfc.encodedLength} bytes`);
  const token = api.buildMultisendCall(decorated.tx, 10, transfers);
  assert.ok(token.encodedLength < 5_000, `token batch is ${token.encodedLength} bytes`);
  assert.throws(() => api.buildMultisendCall(decorated.tx, null, [...transfers, transfers[0]]), /At most 100 recipients/);
  assert.throws(() => api.buildMultisendCall(decorated.tx, null, []), /at least one recipient/);
  assert.throws(() => api.buildMultisendCall(decorated.tx, null, [{ accountId: new Uint8Array(32), amount: 1n }]), /32-byte hex/);
  assert.throws(() => api.buildMultisendCall(decorated.tx, null, [{ accountId: id('22'), amount: 1 }]), /greater than zero/);
  assert.throws(() => api.buildMultisendCall(decorated.tx, null, [{ accountId: id('22'), amount: 0n }]), /greater than zero/);
  assert.throws(() => api.buildMultisendCall({ balances: decorated.tx.balances }, null, [{ accountId: id('22'), amount: 1n }]), /does not support batch/);
});

test('result: rows are paid only by their own Transfer event; batchAll is all or nothing', () => {
  const kinds = { transfer: 'balances.Transfer', item: 'utility.ItemCompleted', asset: 'assets.Transferred' };
  const event = (kind, data = []) => ({ event: { kind, data: data.map((value) => ({ toHex: () => value, toString: () => String(value) })) } });
  const fakeApi = { events: {
    balances: { Transfer: { is: (e) => e.kind === kinds.transfer } },
    utility: { ItemCompleted: { is: (e) => e.kind === kinds.item } },
    assets: { Transferred: { is: (e) => e.kind === kinds.asset } }
  } };
  const transfers = [{ accountId: id('11'), amount: 5n }, { accountId: id('22'), amount: 7n }, { accountId: id('11'), amount: 5n }];
  const events = [
    event(kinds.transfer, [SENDER, id('11'), 5n]), event(kinds.item),
    event(kinds.transfer, [SENDER, id('22'), 7n]), event(kinds.item),
    event(kinds.transfer, [id('99'), id('11'), 5n])
  ];
  const result = api.rowStatusFromEvents(fakeApi, events, SENDER, null, transfers);
  assert.equal(result.itemsCompleted, 2);
  assert.deepEqual(result.rowStatus, ['paid', 'paid', 'unknown']);
  const token = api.rowStatusFromEvents(fakeApi, [event(kinds.asset, [10, SENDER, id('11'), 5n]), event(kinds.asset, [11, SENDER, id('22'), 7n])], SENDER, 10, transfers.slice(0, 2));
  assert.deepEqual(token.rowStatus, ['paid', 'unknown']);
});

test('signing: the signed batch must equal the reviewed one', () => {
  const preview = { assetId: null, decimals: 12, total: '3', rows: [{ accountId: id('11'), amount: '1' }, { accountId: id('22'), amount: '2' }] };
  assert.doesNotThrow(() => api.assertMultisendMatches(preview, structuredClone(preview)));
  assert.throws(() => api.assertMultisendMatches(undefined, preview), /Review the batch/);
  assert.throws(() => api.assertMultisendMatches(preview, { ...preview, rows: [preview.rows[1], preview.rows[0]] }), /changed after review/);
  assert.throws(() => api.assertMultisendMatches(preview, { ...preview, assetId: 10 }), /changed after review/);
});

test('UI and background: password or biometrics on every batch, reviewed fee as the cap', () => {
  const background = readFileSync(new URL('../src/background.ts', import.meta.url), 'utf8');
  assert.match(background, /case 'chain\.multisendSubmit':\s*await confirmPassword\(request\.request\.password\);\s*data = await multisend\(/);
  const panel = readFileSync(new URL('../src/ui/MultisendPanel.tsx', import.meta.url), 'utf8');
  assert.match(panel, /<ConfirmSigning key=\{preview\.reviewId\} busy=\{busy\} disabled=\{hasPending\}/);
  assert.match(panel, /maxFee: preview\.fee, confirmedPreview: preview, password/);
  assert.equal((panel.match(/chain\.multisendSubmit/g) || []).length, 1);
  assert.doesNotMatch(panel, /<select|type="checkbox"|type="radio"/);
  const background2 = readFileSync(new URL('../src/background/multisend.ts', import.meta.url), 'utf8');
  assert.match(background2, /assertMultisendMatches\(review\.preview, preview\);\s*assertMultisendFee\(BigInt\(preview\.fee\), maxFee\);/);
  assert.match(background2, /acquireAccountLock\(accountId\)/);
  assert.match(background2, /hasPendingTransaction\(/);
  assert.match(background2, /await signingStart\(api, account\.accountId\);\n[^\n]*\n  review\.take\([^\n]+\n[^\n]*signAsync\(pair, options\)/);
});

test('a repeated new address is new only on its first row (Testnet 2 check 2026-12-25)', () => {
  // Row 3 pays the same empty account as row 1: by then row 1 has landed, so only row 1 must reach the deposit.
  assert.deepEqual(api.markNewAccounts([id('11'), id('22'), id('11'), id('33')], [true, true, true, false]), [true, true, false, false]);
  assert.deepEqual(api.markNewAccounts([id('11'), id('11')], [false, false]), [false, false]);
  const background = readFileSync(new URL('../src/background/multisend.ts', import.meta.url), 'utf8');
  assert.match(background, /const isNew = markNewAccounts\(accountIds, emptyBefore\);/);
  assert.match(background, /if \(firstRow\.get\(row\.accountId\) !== index\) return;/);
});

test('the batch review shows the token symbol only after clean-up', () => {
  const panel = readFileSync(new URL('../src/ui/MultisendPanel.tsx', import.meta.url), 'utf8');
  assert.ok(/const previewSymbol = preview && \(tokenText\(preview\.symbol\) \|\| `#\$\{preview\.assetId\}`\);/.test(panel));
  assert.ok(!/\{preview\.symbol\}/.test(panel));
});

test('a fee answer for a list that was edited meanwhile is not shown', () => {
  const panel = readFileSync(new URL('../src/ui/MultisendPanel.tsx', import.meta.url), 'utf8');
  const part = (from, to) => { const start = panel.indexOf(from); assert.ok(start > 0, from); return panel.slice(start, panel.indexOf(to, start)); };
  assert.ok(part('function reset() {', '\n  }').includes('formRevision.current += 1;'));
  for (const name of ['updateRow', 'addRow', 'removeRow', 'loadCsv']) assert.ok(part(`function ${name}(`, '\n  }\n').includes('reset();'), name);
  // Outside of those, the asset changes only for another account, for a returned batch and with its own buttons.
  assert.equal((panel.match(/onClick=\{\(\) => \{ setAssetId\([^)]+\); reset\(\); \}\}/g) || []).length, 2);
  assert.match(panel, /returned\.current = last\.hash;\n\s+formRevision\.current \+= 1;/);
  const review = part('async function review(', '\n  }\n');
  assert.ok(review.indexOf('const revision = formRevision.current;') > review.indexOf('reset();'));
  assert.ok(review.includes('revision === formRevision.current') && review.includes('if (current()) setPreview(response.data);') && review.includes('if (current()) setError('));
  // The button comes back even when the answer is dropped.
  assert.ok(review.includes('if (started === generation.current) setBusy(false);'));
});
