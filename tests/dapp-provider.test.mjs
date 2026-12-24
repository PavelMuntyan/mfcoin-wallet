import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';

const manifest = JSON.parse(readFileSync('public/manifest.json', 'utf8'));
const bridge = readFileSync('src/content/bridge.ts', 'utf8');
// The Tokens page lives in the mf-life site repository, checked out next to the wallet in development. A
// standalone checkout (CI) has no sibling, so that cross-repository check is skipped there, visibly.
const TOKENS_PATH = '../tokens/tokens.js';
const tokens = existsSync(TOKENS_PATH) ? readFileSync(TOKENS_PATH, 'utf8') : null;
const { version } = JSON.parse(readFileSync('package.json', 'utf8'));

test('wallet provider is limited to MF Life and structured token methods', () => {
  assert.equal(manifest.version, version);
  assert.equal(manifest.content_scripts.length, 2);
  for (const script of manifest.content_scripts) {
    assert.deepEqual(script.matches, ['https://mf.life/account/*', 'https://mf.life/tokens/*']);
    assert.ok(['MAIN', 'ISOLATED'].includes(script.world));
  }
  assert.ok(!manifest.host_permissions);
  for (const method of ['mfc_requestAccounts', 'mfc_previewTokenOperation', 'mfc_submitTokenOperation', 'mfc_submitTokenMetadata']) assert.ok(bridge.includes(method));
  assert.ok(!bridge.includes('signRaw'));
  assert.ok(!bridge.includes('author_submitExtrinsic'));
});

test('Tokens uses staged metadata signing and never embeds secrets or raw metadata HTML', { skip: tokens === null && `${TOKENS_PATH} is not checked out (mf-life site repository)` }, () => {
  assert.ok(tokens.includes('mfc_submitTokenMetadata'));
  assert.ok(tokens.includes('historyId'));
  assert.ok(tokens.includes('mfc_previewTokenOperation'));
  assert.ok(!tokens.includes('innerHTML'));
  assert.ok(!tokens.includes('secretPhrase'));
  assert.ok(!tokens.includes('privateKey'));
});


test('background separates content-script requests from privileged wallet UI', () => {
  const background = readFileSync('src/background.ts', 'utf8');
  assert.ok(background.includes('sender.tab === undefined'));
  assert.ok(background.includes('sender.url.startsWith(extensionOrigin)'));
  assert.ok(background.includes('Privileged wallet UI required'));
  assert.ok(background.includes('Invalid dApp sender'));
});
