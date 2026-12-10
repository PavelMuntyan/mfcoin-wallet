import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const manifest = JSON.parse(readFileSync('public/manifest.json', 'utf8'));
const bridge = readFileSync('src/content/bridge.ts', 'utf8');
const tokens = readFileSync('../tokens/tokens.js', 'utf8');

test('wallet provider is limited to MF Life and structured token methods', () => {
  assert.equal(manifest.version, '0.7.16');
  assert.equal(manifest.content_scripts.length, 2);
  for (const script of manifest.content_scripts) {
    assert.deepEqual(script.matches, ['https://mf.life/*']);
    assert.ok(['MAIN', 'ISOLATED'].includes(script.world));
  }
  assert.ok(!manifest.host_permissions);
  for (const method of ['mfc_requestAccounts', 'mfc_previewTokenOperation', 'mfc_submitTokenOperation', 'mfc_submitTokenMetadata']) assert.ok(bridge.includes(method));
  assert.ok(!bridge.includes('signRaw'));
  assert.ok(!bridge.includes('author_submitExtrinsic'));
});

test('Tokens uses staged metadata signing and never embeds secrets or raw metadata HTML', () => {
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
