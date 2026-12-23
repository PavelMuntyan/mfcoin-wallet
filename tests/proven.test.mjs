import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const require = createRequire(import.meta.url);
const file = join(process.env.MFC_TEST_BUILD, 'proven.cjs');
const { getProvenAsset, getProvenBalance, assertNoAlarm } = require(file);

test('a network without a pinned checkpoint is not called proven, and signing is not held up', async () => {
  assert.deepEqual(await getProvenBalance(`0x${'00'.repeat(32)}`), { status: 'unavailable' });
  assert.deepEqual(await getProvenAsset(`0x${'00'.repeat(32)}`, 1), { status: 'unavailable' });
  await assertNoAlarm();
});

test('a kept alarm stops signing and balances', async () => {
  delete require.cache[require.resolve(file)];
  process.env.MFCOIN_GENESIS_HASH = '0xfb9eb1e056d815df2090d33f049d1e823430eb7d700cc12eb6949acac470382a';
  let kept = {};
  globalThis.chrome = { runtime: {}, storage: { local: { get: (key, reply) => reply({ [key]: kept[key] }) } } };
  const pinned = require(file);
  await pinned.assertNoAlarm();
  kept = new Proxy({}, { get: (_, key) => (String(key).endsWith('.alarm') ? 'two histories' : undefined) });
  await assert.rejects(pinned.assertNoAlarm(), /Two histories/);
  assert.deepEqual(await pinned.getProvenBalance(`0x${'00'.repeat(32)}`), { status: 'alarm' });
  assert.deepEqual(await pinned.getProvenAsset(`0x${'00'.repeat(32)}`, 1), { status: 'alarm' });
});

test('no transaction is signed while two histories of the network are known', () => {
  for (const [file, uses] of Object.entries({ chain: 1, assets: 1, signature: 1 })) {
    const source = readFileSync(`src/background/${file}.ts`, 'utf8');
    assert.equal(source.split('await readSecret(').length - 1, uses);
    assert.ok(source.includes('  await assertNoAlarm();\n  const secret = await readSecret('));
  }
});

test('a token amount that the Explorer made up is shown beside the proven one', () => {
  const { assetProofText } = require(join(process.env.MFC_TEST_BUILD, 'format.cjs'));
  const proof = { status: 'proven', balance: '9300', decimals: 2, symbol: 'TST', block: 5 };
  assert.equal(assetProofText(proof, '93 TST'), 'Proven by the validators at block 5');
  for (const shown of ['9,300 TST', '93 USDT', '94 TST']) assert.equal(assetProofText(proof, shown), 'Proven by the validators at block 5: 93 TST');
  assert.match(assetProofText({ status: 'unproven', reason: 'x' }, '93 TST'), /^Not proven/);
  assert.match(assetProofText({ status: 'alarm' }, '93 TST'), /^Not proven/);
  assert.equal(assetProofText({ status: 'unavailable' }, '93 TST'), '');
  assert.match(assetProofText(undefined, '93 TST'), /^Checking/);
});

test('the alarm is cleared only with the wallet password, and dApp account proofs respect it', () => {
  const background = readFileSync('src/background.ts', 'utf8');
  assert.match(background, /case 'chain\.clearProvenAlarm':\s*await confirmPassword\(request\.request\.password\);\s*await clearProvenAlarm\(\);/);
  assert.match(readFileSync('src/background/proven.ts', 'utf8'), /export async function clearProvenAlarm[\s\S]*?await clearAlarm\(WALLET_NETWORK\)/);
  assert.match(readFileSync('src/background/dapp.ts', 'utf8'), /async function proveAccounts[\s\S]*?await assertNoAlarm\(\);/);
  const ui = readFileSync('src/ui/ProvenAlarm.tsx', 'utf8');
  assert.match(ui, /type: 'chain\.clearProvenAlarm', request: \{ password: value \}/);
  assert.match(readFileSync('src/ui/ChainPanel.tsx', 'utf8'), /proven\?\.status === 'alarm' && <ProvenAlarm/);
});

test('the proven token symbol passes the same filter as the listed one', () => {
  assert.match(readFileSync('src/ui/format.ts', 'utf8'), /formatAsset\(proof\.balance, proof\.decimals, tokenText\(proof\.symbol\)\)/);
});
