import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';

// chrome.storage.local in memory, shared by every fresh copy of the vault module.
const store = new Map();
globalThis.chrome = {
  runtime: {},
  storage: { local: {
    get: (key, done) => done(store.has(key) ? { [key]: store.get(key) } : {}),
    set: (values, done) => { for (const [k, v] of Object.entries(values)) store.set(k, structuredClone(v)); done(); },
    remove: (key, done) => { store.delete(key); done(); }
  } }
};
const require = createRequire(import.meta.url);
const path = join(process.env.MFC_TEST_BUILD, 'vault.cjs');
/** A new copy of the module: what a restarted MV3 service worker or a reloaded Android page sees. */
function freshVault() {
  delete require.cache[require.resolve(path)];
  return require(path);
}

test('D-12: failed password attempts survive a restart of the background worker', async () => {
  let vault = freshVault();
  await vault.createVault('correct horse battery');
  vault.lockVault();
  for (let i = 0; i < 5; i++) await assert.rejects(vault.unlockVault('wrong password!'), /Incorrect password/);
  vault = freshVault();
  await assert.rejects(vault.unlockVault('correct horse battery'), /Too many incorrect attempts/, 'the lockout outlives the worker');
  assert.equal(vault.lockoutAfter(4), 0);
  assert.equal(vault.lockoutAfter(5), 1_000);
  assert.equal(vault.lockoutAfter(8), 8_000);
  assert.equal(vault.lockoutAfter(40), 300_000, 'capped at five minutes');
});

test('D-09: signing needs the password again, and wrong confirmations count as failed attempts', async () => {
  store.clear();
  const vault = freshVault();
  await vault.createVault('correct horse battery');
  await assert.rejects(vault.confirmPassword(undefined), /Confirm with your password or biometrics/);
  await assert.rejects(vault.confirmPassword(''), /Confirm with your password or biometrics/);
  await vault.confirmPassword('correct horse battery');
  await assert.rejects(vault.confirmPassword('wrong password!'), /Incorrect password/);
  assert.equal([...store.entries()].find(([k]) => k.includes('throttle'))?.[1].failed, 1);
  await vault.confirmPassword('correct horse battery');
  assert.ok(![...store.keys()].some((k) => k.includes('throttle')), 'a correct password clears the counter');
  vault.lockVault();
  await assert.rejects(vault.confirmPassword('correct horse battery'), /Wallet is locked/);
});

test('a device clock that was ahead does not extend the wait after wrong passwords', async () => {
  store.clear();
  const realNow = Date.now;
  try {
    let vault = freshVault();
    await vault.createVault('correct horse battery');
    Date.now = () => realNow() + 400 * 86_400_000;
    for (let i = 0; i < 5; i++) await assert.rejects(vault.unlockVault('wrong password!'), /Incorrect password/);
    let now = realNow();
    Date.now = () => now;
    vault = freshVault();
    await assert.rejects(vault.unlockVault('correct horse battery'), /Try again in 1 seconds/, 'the usual wait still applies');
    now += 500;
    await assert.rejects(vault.unlockVault('correct horse battery'), /Try again in 1 seconds/);
    now += 500;
    await vault.unlockVault('correct horse battery');
    assert.equal(vault.isUnlocked(), true, 'the wait ends');
    // With a right clock nothing is shortened: eight failures still wait eight seconds.
    for (let i = 0; i < 8; i++) { await assert.rejects(vault.unlockVault('wrong password!'), /Incorrect password/); now += i < 7 ? 300_000 : 0; }
    await assert.rejects(vault.unlockVault('correct horse battery'), /Try again in 8 seconds/);
    now += 7_999;
    await assert.rejects(vault.unlockVault('correct horse battery'), /Try again in 1 seconds/);
  } finally {
    Date.now = realNow;
  }
});

test('wrong passwords tried at the same time are counted one by one', async () => {
  store.clear();
  const vault = freshVault();
  await vault.createVault('correct horse battery');
  const results = await Promise.allSettled(Array.from({ length: 12 }, () => vault.unlockVault('wrong password')));
  const answers = results.map(({ reason }) => reason.message);
  assert.ok(answers.filter((message) => message === 'Incorrect password').length <= 6, answers.join());
  assert.match(answers.at(-1), /Too many incorrect attempts/);
});

test('The background checks the password before every in-wallet transfer and token operation', () => {
  const background = readFileSync('src/background.ts', 'utf8');
  for (const type of ['chain.transfer', 'chain.assetSubmit', 'chain.assetMetadataSubmit']) {
    assert.match(background, new RegExp(`case '${type.replace('.', '\\.')}':\\n\\s+await confirmPassword\\(request\\.request\\.password\\);`), type);
  }
  const assets = readFileSync('src/ui/AssetPanel.tsx', 'utf8');
  assert.match(assets, /<ConfirmSigning key=\{preview\.reviewId\} busy=\{busy\} disabled=\{hasPending\}/);
});

test('D-09: signing through the dApp path (mf.life) also needs the password or biometrics', () => {
  const dapp = readFileSync('src/background/dapp.ts', 'utf8');
  assert.match(dapp, /export function needsSigningConfirmation\(kind[^)]*\): boolean \{\n\s+return kind === 'sign' \|\| kind === 'signature' \|\| kind === 'digital';/);
  const resolve = dapp.slice(dapp.indexOf('export async function resolveDappRequest'));
  const check = resolve.indexOf('if (approved && needsSigningConfirmation(request.kind)) await confirmPassword(password);');
  assert.ok(check > 0, 'resolveDappRequest checks the password');
  assert.ok(check < resolve.indexOf('clearPending(id);'), 'before the request is taken, so a wrong password can be retried');
  const background = readFileSync('src/background.ts', 'utf8');
  assert.match(background, /resolveDappRequest\([^)]*request\.request\.password\)/);
  const panel = readFileSync('src/ui/DappRequestPanel.tsx', 'utf8');
  assert.equal((panel.match(/<ConfirmSigning /g) || []).length, 3, 'document/certificate signature, Digital Assets and token operation');
  assert.ok(!/onClick=\{\(\) => resolve\(true\)\}>Sign and send/.test(panel), 'no one-click Sign and send left');
});
