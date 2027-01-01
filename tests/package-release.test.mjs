import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, readFileSync, utimesSync } from 'node:fs';

test('release ZIP contains extension files at the archive root', () => {
  const { version } = JSON.parse(readFileSync('package.json', 'utf8'));
  if (!existsSync('build/manifest.json')) {
    const built = spawnSync('node', ['scripts/build.mjs'], { encoding: 'utf8' });
    assert.equal(built.status, 0, built.stderr);
  }
  const packaged = spawnSync('node', ['scripts/package-release.mjs'], { encoding: 'utf8', env: { ...process.env, MFCOIN_NETWORK: 'testnet' } });
  assert.equal(packaged.status, 0, packaged.stderr);
  const listing = spawnSync('unzip', ['-Z1', `dist/mfcoin-wallet-chrome-${version}.zip`], { encoding: 'utf8' });
  assert.equal(listing.status, 0, listing.stderr);
  const files = listing.stdout.trim().split(/\r?\n/);
  assert.ok(files.includes('index.html'));
  assert.ok(files.includes('sidepanel.html'));
  assert.ok(files.includes('manifest.json'));
  assert.ok(files.includes('index.js'));
  assert.ok(files.includes('background.js'));
  assert.ok(!files.some((file) => file.startsWith('mfcoin-wallet/build/') || file.startsWith('build/')));
});

test('the same files give the same ZIP, whenever and wherever it is made', () => {
  const { version } = JSON.parse(readFileSync('package.json', 'utf8'));
  const pack = (env) => {
    const packaged = spawnSync('node', ['scripts/package-release.mjs'], { encoding: 'utf8', env: { ...process.env, MFCOIN_NETWORK: 'testnet', ...env } });
    assert.equal(packaged.status, 0, packaged.stderr);
    return readFileSync(`dist/mfcoin-wallet-chrome-${version}.zip`);
  };
  const first = pack({ TZ: 'Europe/Athens' });
  utimesSync('build/manifest.json', new Date('2026-06-01T12:00:00Z'), new Date('2026-06-01T12:00:00Z'));
  chmodSync('build/index.js', 0o600);
  assert.ok(first.equals(pack({ TZ: 'America/New_York' })));
});

test('side panel layout follows the panel width instead of the browser viewport', () => {
  const styles = readFileSync('public/styles.css', 'utf8');
  assert.ok(styles.includes('body { min-width: 320px; width: 400px; }'));
  assert.ok(styles.includes('html.side-panel body, html.web-wallet body { min-width: 0; width: 100%; }'));
  assert.ok(!styles.includes('container-type: inline-size'));
  assert.ok(styles.includes('@media (max-width: 800px)'));
  assert.ok(styles.includes('font-size: clamp(28px, 7vw, 36px)'));
  assert.ok(styles.includes('.topbar-actions { flex-shrink: 0; margin-left: auto; }'));
});
