import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build } from 'esbuild';

// First run, main screen, Send, Receive and Add account: the real page in a real browser, with a fake background.
const directory = mkdtempSync(join(tmpdir(), 'mfc-screens-'));
after(() => rmSync(directory, { recursive: true, force: true, maxRetries: 5 }));
const chromePath = [process.env.CHROME_BIN, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium'].filter(Boolean).find((path) => existsSync(path));

test('the screens of the wallet, step by step', { skip: chromePath ? false : 'Chrome is not installed', timeout: 90_000 }, async (t) => {
  await build({ entryPoints: ['tests/fixtures/wallet-screens-page.tsx'], outfile: join(directory, 'page.js'), bundle: true, platform: 'browser', format: 'iife', jsx: 'automatic', target: ['chrome111'], logLevel: 'error', define: { 'process.env': '{}', 'process.env.MFCOIN_NETWORK': '"mainnet"', 'process.env.MFCOIN_EXPLORER_WEB_URL': '"https://mf.life/mainnet-explorer"', 'process.env.NODE_ENV': '"production"' } });
  writeFileSync(join(directory, 'page.html'), `<!doctype html><meta charset="utf-8"><style>${readFileSync('public/styles.css', 'utf8')}</style><body><div id="root"></div><script src="page.js"></script></body>`);
  const { stdout } = spawnSync(chromePath, ['--headless=new', '--disable-gpu', '--no-first-run', ...(process.env.CI ? ['--no-sandbox'] : []), `--user-data-dir=${join(directory, 'profile')}`, '--host-resolver-rules=MAP * 127.0.0.1:1', '--virtual-time-budget=30000', '--dump-dom', `file://${join(directory, 'page.html')}`], { encoding: 'utf8', timeout: 60_000, killSignal: 'SIGKILL' });
  const result = stdout?.match(/<pre id="result">([^<]+)<\/pre>/)?.[1];
  assert.ok(result, 'the page finished');
  const seen = JSON.parse(Buffer.from(result, 'base64').toString('utf8'));
  assert.equal(seen.failure, undefined);
  if (process.env.SHOW_SCREENS) console.log(JSON.stringify(seen, null, 1));

  await t.test('first run with a seed phrase: the choice, the password rule beforehand, then the import form', () => {
    assert.deepEqual(seen.welcome, ['Welcome to MFCoin Wallet.', false, false]);
    assert.deepEqual(seen.password, ['At least 10 characters', 'If you forget the password, you need your seed phrase or private key to get your MFC back. MF Life cannot reset it.']);
    assert.deepEqual(seen.importOpen, ['Add account', 'Import', false, true]);
    assert.deepEqual(seen.imported, ['Seed phrase imported', 'A', true, null]);
  });

  await t.test('Back drops the review: no card, the background forgets it, nothing is signed', () => {
    assert.deepEqual(seen.review, ['Check the payment', 'Check the payment', true, ['Amount', 'Network fee, about', 'You pay in total', 'Balance after']]);
    assert.equal(seen.left[0], 'Send MFC');
    assert.equal(seen.left[1][1], '1.5');
    assert.deepEqual(seen.left.slice(2), [false, 'chain.dropReview', 'r1']);
    assert.deepEqual(seen.home, [true, 'Send', null]);
    assert.equal(seen.reopened[0], false);
    assert.deepEqual(seen.late, [false, ['r1', 'r2']]);
    assert.equal(seen.signedByNow, 0);
  });

  await t.test('Max fills the exact amount; when it cannot be calculated it says so and fills nothing', () => {
    assert.deepEqual(seen.max, ['8.997000000001', false]);
    assert.deepEqual(seen.maxTooSmall, ['', 'Max cannot be calculated. Not enough MFC. You need MFC for the fee, and 0.001 MFC must stay on the account.']);
    assert.deepEqual(seen.maxOffline, ['', 'Max cannot be calculated. Cannot reach the MFCoin network. Check your internet connection and try again.']);
  });

  await t.test('a payment on its way is on the main screen, also after another account, and so is its result', () => {
    assert.match(seen.signing, /Transaction is on its way/);
    assert.match(seen.pendingOnMain, /^Your transaction is on its way\./);
    assert.deepEqual(seen.other, ['B', null]);
    assert.equal(seen.backOnA[0], 'A');
    assert.match(seen.backOnA[1], /^Your transaction is on its way\./);
    assert.match(seen.resumed[0], /Transaction is on its way/);
    assert.equal(seen.resumed[1], false);
    assert.match(seen.resultOnMain, /^✓ Sent 1\.5 MFC to mfcx1\w{5}…\w{6}Open$/);
    assert.match(seen.result[0], /^✓ Sent 1\.5 MFC to mfcx1\w{5}…\w{6}$/);
    assert.equal(seen.result[1], `https://mf.life/mainnet-explorer/#/tx/0x${'aa'.repeat(32)}`);
    assert.deepEqual(seen.after, [null, 1]);
    assert.match(seen.wrongPassword[0], /^Incorrect password/);
    assert.equal(seen.wrongPassword[1], true);
    assert.match(seen.pendingInHistory, /^A transaction of this account is on its way\./);
  });

  await t.test('a failed payment stays failed, whatever the Explorer lists; a pending one is settled only by its own movement', () => {
    const failed = ['! Transaction included but failed', true];
    for (const shown of seen.failed) {
      assert.deepEqual([shown[0], shown[1], shown[3]], [...failed, false]);
      assert.ok(shown[2], 'the reason stays');
    }
    assert.match(seen.self[0], /^✓ Sent 1\.5 MFC to /);
    assert.deepEqual([seen.self[1], seen.self[3]], [false, false]);
    const [feeOnly, other, paid, later] = seen.pendingResult;
    assert.deepEqual([feeOnly[0], feeOnly[3], other[0], other[3]], [null, true, null, true]);
    assert.match(paid[0], /^✓ Sent 1\.5 MFC to /);
    assert.deepEqual([paid[1], paid[3]], [false, false]);
    assert.deepEqual([later[0], later[1], later[3]], [...failed, false]);
  });

  await t.test('the alarm is above the balance and stays on the Send view', () => assert.deepEqual(seen.alarm, [true, true, false]));

  await t.test('the Back button of Android closes one view at a time and leaves nothing in the page history', () => {
    assert.deepEqual(seen.back, [['Check the payment', 2], ['Send MFC', 1], [null, 0], [null, 0, 'Receive']]);
  });

  await t.test('Receive has the full address and the AccountId for miners; watch-only cannot send; Add account opens and closes', () => {
    assert.match(seen.receive[0], /^mfcx1\w{50,}$/);
    assert.equal(seen.receive[1], 'Send only MFC and tokens of MFCoin 2.0 to this address. Old MFCoin and other coins will not arrive.');
    assert.deepEqual(seen.receive[2], [`0x${'12'.repeat(32)}`]);
    assert.deepEqual(seen.watchOnly, [false, true, 'Watch-only · Main Net', 'Watch-only accounts cannot sign transactions.']);
    assert.deepEqual(seen.add, ['Add account', 'Add account', 'New']);
    assert.deepEqual(seen.addClosed, ['account-card-switch', false]);
  });

  await t.test('burning tokens needs the typed word, and the word goes with its review', () => {
    assert.deepEqual(seen.burn, ['These tokens will be destroyed for good. Nobody can return them.', 'BURN · ASSET #1 · MAIN NET · UNVERIFIEDTest (TST)', ['Amount 5 TST', 'Network fee, about 0.00151 MFC', 'MFC balance after 8 MFC']]);
    assert.deepEqual(seen.burnLocked, [true, 'danger-button', true, false]);
    assert.deepEqual(seen.burnAgain, ['', true, ['Amount 6 TST', 'Network fee, about 0.00151 MFC', 'Fee + deposit for the burn address 0.00251 MFC', 'MFC balance after 8 MFC']]);
    assert.deepEqual(seen.burnSent, [1, 'BURN', '6000000', true]);
  });

  await t.test('an error does not stay on a form it does not belong to', () => {
    assert.match(seen.stale[0], /^Incorrect password/);
    assert.deepEqual(seen.stale.slice(1), ['Send MFC', null, true, null]);
  });

  await t.test('a token or batch review that another view covers is dropped: a biometric answer signs nothing', () => {
    assert.deepEqual(seen.covered, [1, true, 0, false]);
    assert.deepEqual(seen.tokenBack, [1, 0, false, true]);
    assert.deepEqual(seen.tokenLate, [false, true]);
    assert.deepEqual(seen.batchCovered, [2, true, 0]);
    assert.equal(seen.batchFee, 'Network fee, about 0.002 MFC');
  });

  await t.test('leaving the backup tells the background to forget the seed', () => {
    assert.deepEqual(seen.backupLeft[0], ['c1']);
    assert.match(seen.backupLeft[1], /^The account was not created\. Do not use the words/);
  });

  await t.test('the Back button of Android does nothing while the account is being created', () => {
    const still = ['Back up the new account', 2, false];
    assert.deepEqual(seen.creating, [still, still, still]);
    assert.deepEqual(seen.created, ['Backup verified. Account created.', 0, 1]);
  });

  await t.test('a site that asks to destroy tokens: the same warning as in the wallet, without the typed word', () => {
    const warning = ['These tokens will be destroyed for good. Nobody can return them.', false];
    assert.deepEqual(seen.requestWarning, [null, warning, warning]);
  });

  await t.test('the token request of a site names the account and the network, and keeps every row', () => {
    const [[site, account], rows] = seen.request;
    assert.deepEqual([site, account[0]], [['Site', 'https://mf.life'], 'Account “A B” · Main Net']);
    assert.match(account[1], /^mfcx1\w{50,}$/);
    assert.deepEqual(rows, ['Operation TRANSFER · ASSET #1', 'Name Test (TST) · UNVERIFIED', 'Amount 5 TST', 'Network fee, about 0.001510000000 MFC', 'Fee + refundable reserves 0.001510000000 MFC', 'MFC balance after 8.000000000000 MFC']);
  });

  await t.test('Settings: the connected site and Disconnect in the browser extension only', () => {
    assert.ok(!seen.noSites[0].includes('Connected site'));
    assert.equal(seen.noSites[1], 0);
    assert.deepEqual(seen.site.slice(0, 3), ['Connected site', 'mf.life', 'Account “A B”']);
    assert.match(seen.site[3], /^The site sees the address, name and type of this account and the date you added it\. It sees other accounts only if you choose them/);
    assert.deepEqual(seen.siteGone, ['dapp.disconnect', 'https://mf.life', false, ['No site is connected. Only mf.life can ask to connect, and you approve it here in the wallet.', 'mf.life is disconnected.'], 'Connected site']);
  });
});

test('Max: the balance minus the fee and the existential deposit, in base units, and never zero or less', () => {
  globalThis.chrome = { runtime: {}, storage: { local: { get: (_key, done) => done({}), set: (_values, done) => done() } } };
  const { maxAmount } = createRequire(import.meta.url)(join(process.env.MFC_TEST_BUILD, 'chain.cjs'));
  const deposit = 1_000_000_000n;
  assert.equal(maxAmount(10_688_506_785_887_077n, 1_480_000_001n, deposit), 10_688_504_305_887_076n);
  assert.equal(maxAmount(deposit + 5n + 1n, 5n, deposit), 1n);
  for (const free of [0n, deposit, deposit + 5n]) assert.throws(() => maxAmount(free, 5n, deposit), /Insufficient MFC for the fee and the existential deposit/);
  // The fee is asked from the node for the longest call this account can make.
  const source = readFileSync('src/background/chain.ts', 'utf8');
  assert.match(source, /transferKeepAlive!\(sender, free\)\.paymentInfo\(sender\)/);
});

test('a dropped review cannot be opened again', async () => {
  const outfile = join(directory, 'reviews.cjs');
  await build({ entryPoints: ['src/background/reviews.ts'], outfile, bundle: true, platform: 'node', format: 'cjs', logLevel: 'error' });
  const { issueReview, openReview, dropReview } = createRequire(import.meta.url)(outfile);
  const review = issueReview('payment', '0x01', { fee: '1' });
  const opened = openReview('payment', review, '1');
  dropReview(review.reviewId);
  assert.throws(() => openReview('payment', review, '1'), /already used or has expired/);
  assert.throws(() => opened.take('0x01', review.genesis), /already used or has expired/);
});
