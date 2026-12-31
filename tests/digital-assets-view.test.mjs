import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build } from 'esbuild';

// The Digital Assets section of the wallet: the answer of the Explorer is checked field by field, the background
// asks only the Explorer, and the section itself runs in a real browser with a fake background.
const require = createRequire(import.meta.url);
const { parseDigitalAssetPage, isDigitalAssetCursor, PREVIEW_BASE } = require(`${process.env.MFC_TEST_BUILD}/digital-asset-list.cjs`);
const { encodeAddress } = require(`${process.env.MFC_TEST_BUILD}/dapp-test-api.cjs`);
const directory = mkdtempSync(join(tmpdir(), 'mfc-da-view-'));
after(() => rmSync(directory, { recursive: true, force: true, maxRetries: 5 }));
const bundle = async (options) => build({ bundle: true, logLevel: 'error', target: ['chrome111'], ...options, define: { 'process.env': '{}', 'process.env.MFCOIN_NETWORK': '"mainnet"', 'process.env.MFCOIN_EXPLORER_URL': '"https://mf.life/api/mainnet-explorer"', 'process.env.MFCOIN_EXPLORER_WEB_URL': '"https://mf.life/mainnet-explorer/"', 'process.env.NODE_ENV': '"production"', ...options.define } });
const loaderFile = join(directory, 'loader.cjs');
await bundle({ entryPoints: ['src/background/digital-asset-list.ts'], outfile: loaderFile, platform: 'node', format: 'cjs' });
const loader = require(loaderFile);
const viewFile = join(directory, 'view.cjs');
await bundle({ entryPoints: ['src/ui/digital-assets-view.ts'], outfile: viewFile, platform: 'node', format: 'cjs' });
const view = require(viewFile);

const ACCOUNT = `0x${'11'.repeat(32)}`;
const ADDRESS = encodeAddress('mfcx', ACCOUNT);
const CID = 'bafkreigh2akiscaildcqabsyg3dfr6chu3fgpregiymsck7e7aqa4s52zy';
const asset = (change = {}) => ({
  id: '5', name: 'Evening harbour', description: 'One\r\n\r\n\r\n\r\ntwo\u202e', attributes: [{ trait_type: 'Colour', value: 'Blue' }], quantity: 5,
  author: ADDRESS, authorListed: true, license: { type: 'spdx', id: 'CC-BY-4.0' }, contentCid: CID, contentSha256: 'ab'.repeat(32), metadataCid: CID,
  extrinsicHash: `0x${'9'.repeat(64)}`, position: 1, previewUrl: `${PREVIEW_BASE}${CID}.webp`, url: `https://ipfs.mf.life/ipfs/${CID}`,
  state: 'ok', ban: 0, blockNumber: 412_003, extrinsicIndex: 2, timestamp: '2026-12-28T15:40:00.000Z', ...change
});
const page = (assets, nextCursor = null, address = ADDRESS) => ({ address, digitalAssets: assets, nextCursor });
const parse = (change, cursor) => parseDigitalAssetPage(page([asset(change)]), ADDRESS, cursor);

test('a page of Digital Assets is read exactly', () => {
  const { assets: [entry], nextCursor } = parseDigitalAssetPage(page([asset()], '412003-2-1'), ADDRESS);
  assert.deepEqual(entry, {
    id: '5', state: 'ok', name: 'Evening harbour', description: 'One\n\ntwo', attributes: [{ name: 'Colour', value: 'Blue' }], quantity: 5, license: 'CC BY 4.0',
    contentCid: CID, metadataCid: CID, contentSha256: 'ab'.repeat(32), previewUrl: `https://ipfs.mf.life/da/preview/${CID}.webp`, blockNumber: 412_003, timestamp: Date.UTC(2026, 11, 28, 15, 40)
  });
  assert.equal(nextCursor, '412003-2-1');
  assert.equal(parse({ license: { type: 'spdx', id: 'constructor' } }).assets[0].license, 'constructor');
  assert.equal(parse({ license: { type: 'all-rights-reserved' } }).assets[0].license, 'All rights reserved');
  assert.equal(parse({ previewUrl: null, description: null, timestamp: null, quantity: null }).assets[0].previewUrl, null);
  assert.equal(parse({ name: '🌅'.repeat(200) }).assets[0].name.length, 400);
});

test('any field of another type, length or form refuses the page', () => {
  const other = encodeAddress('mfcx', `0x${'22'.repeat(32)}`);
  const bad = {
    author: [other, null, undefined, encodeAddress('tmfcx', ACCOUNT)], id: ['0', 5, '1e3', '9'.repeat(20)], name: [null, 5, 'x'.repeat(201), {}], description: [undefined, 'x'.repeat(5_001), 1],
    attributes: [null, {}, Array(65).fill({ trait_type: 'a', value: 'b' }), [null], [{ trait_type: 'a', value: 5 }], [{ trait_type: 'x'.repeat(65), value: '' }], [{ trait_type: 'a', value: 'x'.repeat(257) }]],
    quantity: [0, -1, 1.5, '5', 2 ** 53, undefined], license: [null, 'MIT', { type: 'other' }, { type: 'spdx', id: '<b>' }, { type: 'spdx' }],
    contentCid: [null, 'x', CID.toUpperCase(), `${CID}/../x`, `b${'a'.repeat(58)}`], metadataCid: [null, `${CID}\n`], contentSha256: ['AB'.repeat(32), 'ab'.repeat(31), null],
    previewUrl: [undefined, `https://evil.example/da/preview/${CID}.webp`, `https://ipfs.mf.life/ipfs/${CID}`, `http://ipfs.mf.life/da/preview/${CID}.webp`, `${PREVIEW_BASE}${CID}.webp?x`, 'data:image/png;base64,AA', 'javascript:alert(1)'],
    state: ['other', null], ban: [null, '0', -1], blockNumber: ['1', -1, 2 ** 31], extrinsicIndex: [undefined, -1], position: [null, 1.5], timestamp: [undefined, 5, 'yesterday', '2026-99-28T15:40:00Z']
  };
  for (const [field, values] of Object.entries(bad)) for (const value of values) assert.throws(() => parse({ [field]: value }), /Invalid Digital Assets answer/, `${field}: ${String(JSON.stringify(value)).slice(0, 60)}`);
  for (const value of [null, [], 'x', {}, page([], null, other), page({}), page([null]), page([], '1-1-1'), page([asset()], '1-1-1'), { ...page([asset()]), nextCursor: undefined }, page(Array.from({ length: 21 }, (_, index) => asset({ id: String(index + 1), blockNumber: 1_000 - index })))]) {
    assert.throws(() => parseDigitalAssetPage(value, ADDRESS), /Invalid Digital Assets answer/);
  }
});

test('pages go strictly back in the chain, so nothing repeats or loops', () => {
  const older = { id: '4', position: 0 };
  assert.equal(parseDigitalAssetPage(page([asset(), asset(older)]), ADDRESS).assets.length, 2);
  for (const assets of [[asset(older), asset()], [asset(), asset()], [asset(), asset({ ...older, id: '5' })]]) assert.throws(() => parseDigitalAssetPage(page(assets), ADDRESS), /order/);
  assert.equal(parse({}, '412003-2-2').assets.length, 1);
  for (const cursor of ['412003-2-1', '412003-1-9', '9-9-9']) assert.throws(() => parse({}, cursor), /order/);
  for (const cursor of ['', '1-2', '1-2-3-4', '1-2-x', '2147483648-0-0', '1-2-3&limit=1', null]) assert.equal(isDigitalAssetCursor(cursor), false, String(cursor));
});

test('a banned asset shows no picture and no text, even if the answer still carries them', () => {
  const [entry] = parse({ ban: 1 }).assets;
  assert.deepEqual([entry.state, entry.name, entry.description, entry.attributes, entry.quantity, entry.license, entry.contentCid, entry.previewUrl], ['hidden', '', '', [], null, '', null, null]);
  assert.equal(view.assetTitle(entry), 'Digital asset');
  assert.equal(view.assetSummary(entry), 'Image is hidden');
  assert.equal(parse({ state: 'pending', name: null, license: null, contentCid: null, previewUrl: null }).assets[0].state, 'pending');
  const [shown] = parse({}).assets;
  assert.equal(view.assetSummary(shown), 'Quantity 5 · CC BY 4.0');
  assert.equal(view.assetSummary({ ...shown, quantity: 1200 }), 'Quantity 1,200 · CC BY 4.0');
  assert.equal(view.assetSummary({ ...shown, quantity: null }), 'CC BY 4.0');
  assert.equal(view.assetDate(new Date(2026, 11, 28, 7, 4).getTime(), true), '28 Dec 2026, 07:04');
});

test('the background asks the Explorer for this address only, and every failure has its own calm text', async () => {
  const realFetch = globalThis.fetch;
  const calls = [];
  const answer = (status, body) => { globalThis.fetch = async (url, options) => { calls.push([url, options]); return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status }); }; };
  try {
    answer(200, page([asset()]));
    const listed = await loader.listDigitalAssets(ACCOUNT, '412003-2-2');
    assert.equal(listed.page.assets.length, 1);
    assert.equal(calls[0][0], `https://mf.life/api/mainnet-explorer/accounts/${ADDRESS}/digital-assets?limit=20&cursor=412003-2-2`);
    assert.deepEqual([calls[0][1].credentials, calls[0][1].redirect], ['omit', 'error']);
    answer(404, { error: 'Not found' });
    assert.deepEqual(await loader.listDigitalAssets(ACCOUNT), { status: 'unavailable' });
    for (const status of [429, 500, 502]) { answer(status, {}); await assert.rejects(loader.listDigitalAssets(ACCOUNT), { message: loader.LIST_BUSY }); }
    for (const body of ['<html>', '{}', page([asset({ author: 'x' })]), 'x'.repeat(2_000_001)]) { answer(200, body); await assert.rejects(loader.listDigitalAssets(ACCOUNT), { message: loader.LIST_UNUSABLE }); }
    globalThis.fetch = async () => { throw new TypeError('Failed to fetch'); };
    await assert.rejects(loader.listDigitalAssets(ACCOUNT), { message: loader.LIST_OFFLINE });
    const before = calls.length;
    await assert.rejects(loader.listDigitalAssets(ACCOUNT, '1&x=2'), /Invalid cursor/);
    assert.equal(calls.length, before);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('only the Main Net has the section, and only a Main Net build allows the preview path', () => {
  assert.equal(view.hasDigitalAssetsView('mainnet'), true);
  assert.equal(view.hasDigitalAssetsView('testnet'), false);
  assert.match(view.createNote(true), /^New Digital Assets are created on a computer: /);
  assert.match(view.createNote(false), /^New Digital Assets are created at mf\.life\/tokens\./);
  assert.equal(PREVIEW_BASE, 'https://ipfs.mf.life/da/preview/');
  for (const file of ['public/index.html', 'public/sidepanel.html', 'public/manifest.json']) assert.ok(!readFileSync(file, 'utf8').includes('ipfs.mf.life'), file);
  const script = readFileSync('scripts/build.mjs', 'utf8');
  const [, block] = script.match(/if \(network === 'mainnet'\) \{\n  const \[, previewBase\]([\s\S]+?)\n\}\n/);
  assert.ok(block.includes("for (const documentPath of ['build/index.html', 'build/sidepanel.html', 'dist-web/index.html'])"));
  assert.ok(block.includes("document.replace(\"img-src 'self' data:;\", `img-src 'self' data: ${previewBase};`)"));
  assert.equal(script.split('previewBase').length - 1, 3, 'used for these documents only');
});

const chrome = [process.env.CHROME_BIN, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium'].filter(Boolean).find((path) => existsSync(path));

test('the section in a browser: loads when opened, never mixes accounts, pages, details, 404, empty', { skip: chrome ? false : 'Chrome is not installed', timeout: 90_000 }, async () => {
  await bundle({ entryPoints: ['tests/fixtures/digital-assets-page.tsx'], outfile: join(directory, 'page.js'), platform: 'browser', format: 'iife', jsx: 'automatic' });
  writeFileSync(join(directory, 'page.html'), '<!doctype html><meta charset="utf-8"><body><div id="root"></div><script src="page.js"></script></body>');
  const run = (query) => {
    const { stdout } = spawnSync(chrome, ['--headless=new', '--disable-gpu', '--no-first-run', ...(process.env.CI ? ['--no-sandbox'] : []), `--user-data-dir=${join(directory, 'profile')}`, '--host-resolver-rules=MAP * 127.0.0.1:1', '--virtual-time-budget=10000', '--dump-dom', `file://${join(directory, 'page.html')}${query}`], { encoding: 'utf8', timeout: 40_000, killSignal: 'SIGKILL' });
    const result = stdout?.match(/<pre id="result">([^<]+)<\/pre>/)?.[1];
    assert.ok(result, 'the page finished');
    return JSON.parse(Buffer.from(result, 'base64').toString('utf8'));
  };
  const NOTE = 'New Digital Assets are created on a computer: mf.life/tokens in Chrome. Here you can only view them.';
  assert.deepEqual(run(''), {
    section: true,
    order: ['Send MFC', 'Community assets', 'Digital Assets', 'History', 'Settings'],
    requestsWhileClosed: 0,
    loading: true,
    afterSwitch: ['Of B'],
    asked: ['A', 'B'],
    offline: [['Asset 5', 'Asset 4'], loader.LIST_OFFLINE],
    paged: [['Asset 5', 'Asset 4', 'Asset 3'], false, '412004-0-0', false],
    detail: ['<img src=x onerror=alert(1)>', '<b>one</b>\ntwo', 0, 'Image is unavailable'],
    link: ['https://mf.life/mainnet-explorer/#/block/412007', '_blank', 'noreferrer'],
    back: [1, 'da-row'],
    unavailable: [`The list of Digital Assets is not available here yet. Assets already recorded on the network are not affected.${NOTE}`, false],
    empty: `No Digital Assets from this address yet.${NOTE}`
  });
  const extension = run('?chrome');
  assert.deepEqual([extension.section, extension.order, extension.requestsWhileClosed], [true, ['Send MFC', 'Community assets', 'Digital Assets', 'History', 'Settings'], 0]);
  assert.equal(extension.empty, 'No Digital Assets from this address yet.New Digital Assets are created at mf.life/tokens. Here you can only view them.');
});

test('in the wallet the section stands between Community assets and History', () => {
  const panel = readFileSync('src/ui/ChainPanel.tsx', 'utf8');
  const places = ['<AssetPanel account={account} ', '<DigitalAssetsPanel account={account} />', '<summary>History</summary>'].map((part) => panel.indexOf(part));
  assert.ok(places[0] > 0 && places[0] < places[1] && places[1] < places[2]);
});
