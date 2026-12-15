import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

const derive = await import(`${process.env.MFC_TEST_BUILD}/derive.cjs`);
const mldsa = await import(`${process.env.MFC_TEST_BUILD}/mldsa.cjs`);
const chain = await import(`${process.env.MFC_TEST_BUILD}/chain.cjs`);
const wasm = readFileSync(new URL('../public/pqc/mldsa65-wallet.wasm', import.meta.url));
mldsa.setWasmLoader(async () => wasm);

const hex = (u8a) => Buffer.from(u8a).toString('hex');
const sha256 = (u8a) => createHash('sha256').update(u8a).digest('hex');

// mfcoin-2 docs/PQC-KEYS-11.4.md, section 8.
const SEQ = '000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f';
const VECTORS = [
  ['abandon '.repeat(23) + 'art', 0, 'f71de9b2c9dfe8c829ba8ef57e7b79870d63cb0bb7d70bee3f094d87ce092985', 'a6a4b6806cb31295305334b56297e436144dd11c649d0a2707f1e73291bcdfc3', '00'.repeat(32)],
  ['abandon '.repeat(23) + 'art', 1, '39d8a5223d37e4b4e72331cb7b04b3a514b770b4e0b7156471801af04dcd0dcb', 'fb5a3db64ac009ca9419091484e7f2494e86f57522e396b63df614d195d74c45', '00'.repeat(32)],
  ['abandon amount liar amount expire adjust cage candy arch gather drum bullet absurd math era live bid rhythm alien crouch range attend journey unaware', 0, '94d84824d02d6bd11be6ea5d87e8955f791df260cce028312b7746130d9fefc1', 'cb5951c2f8583c5881fec0b4980f7cc7a228dd4e6d77a5697a07c670b0e5fe40', SEQ],
  ['abandon amount liar amount expire adjust cage candy arch gather drum bullet absurd math era live bid rhythm alien crouch range attend journey unaware', 1, 'd9a399b41b937b661b4d8d6193e903d87aa67ef5936e63d684ad38d5f908516d', '2f1039ae4e5c49176f0f8bd9b88d04498867235cc37877ca1dc89af0823c8c14', SEQ],
  ['zoo '.repeat(23) + 'vote', 0, '282314aa0389510dadbc5e63d55135398cf005e588aa72643b23934a11d34f40', '88e69e621cff7ddc18a2ad4c5c1fee1ae138b4853ed9b12964ae8e46cc258603', 'ff'.repeat(32)],
  ['zoo '.repeat(23) + 'vote', 1, 'c5dcb36769b0c4ce2a53ee2f236b23f398fd1891807bc11f32f0615a1f29c0c1', '2dc5d8bead914de5ff963071130faf986c74e1a30add83726317af7a5b07accd', 'ff'.repeat(32)]
];

test('the shipped ML-DSA module is the pinned build', () => {
  assert.equal(sha256(wasm), mldsa.WASM_SHA256);
});

test('11.4 test vectors: phrase -> entropy -> (HKDF, KeyGen in Wasm) -> public key', async () => {
  for (const [phrase, index, xi, pkSha, entropy] of VECTORS) {
    const e = derive.pqcEntropy(phrase);
    assert.equal(hex(e), entropy);
    assert.equal(xi.length, 64, 'xi is checked by the public key: it never leaves the module');
    assert.equal(sha256(await mldsa.publicKeyAt(e, index)), pkSha, `pk for index ${index}`);
  }
  assert.equal(derive.deriveXi, undefined, 'no HKDF path in JavaScript');
});

test('PQC phrases must be exactly 24 valid words', () => {
  assert.throws(() => derive.pqcEntropy('abandon '.repeat(11) + 'about'), /exactly 24 words/);
  assert.throws(() => derive.pqcEntropy('abandon '.repeat(24).trim()), /Invalid post-quantum phrase/);
  assert.equal(derive.pqcEntropy('  ZOO ' + 'zoo '.repeat(22) + ' vote ').length, 32);
  const generated = derive.generatePqcPhrase();
  assert.equal(generated.split(' ').length, 24);
  assert.notEqual(generated, derive.generatePqcPhrase());
});

test('sign and verify with the transaction and bind contexts', async () => {
  const entropy = derive.pqcEntropy(VECTORS[0][0]);
  const message = Uint8Array.from({ length: 2019 }, (_, i) => i & 255);
  const { publicKey, signature } = await mldsa.signAt(entropy, 0, message, chain.PQC_CONTEXT_BIND);
  assert.equal(publicKey.length, 1952);
  assert.equal(signature.length, 3309);
  assert.equal(sha256(publicKey), VECTORS[0][3]);
  assert.equal(await mldsa.verify(publicKey, message, signature, chain.PQC_CONTEXT_BIND), true);
  assert.equal(await mldsa.verify(publicKey, message, signature, chain.PQC_CONTEXT_TX), false, 'context separates bind and tx');
  const tampered = Uint8Array.from(message);
  tampered[0] ^= 1;
  assert.equal(await mldsa.verify(publicKey, tampered, signature, chain.PQC_CONTEXT_BIND), false);
  const again = await mldsa.signAt(entropy, 0, message, chain.PQC_CONTEXT_BIND);
  assert.notEqual(hex(again.signature), hex(signature), 'hedged signing uses fresh randomness');
  await assert.rejects(mldsa.signAt(new Uint8Array(31), 0, message, chain.PQC_CONTEXT_TX), /32 bytes/);
  await assert.rejects(mldsa.signAt(entropy, -1, message, chain.PQC_CONTEXT_TX), /u32/);
  const second = await mldsa.signAt(entropy, 1, message, chain.PQC_CONTEXT_TX);
  assert.equal(sha256(second.publicKey), VECTORS[1][3], 'index 1 signs with pk_1');
});

test('a module with a different checksum is refused', async () => {
  const bad = Uint8Array.from(wasm);
  bad[bad.length - 1] ^= 1;
  mldsa.setWasmLoader(async () => bad);
  await assert.rejects(mldsa.publicKeyAt(new Uint8Array(32), 0), /checksum mismatch/);
  mldsa.setWasmLoader(async () => wasm);
});

test("pqcTransactionMessage matches the SDK and the runtime's implication encoding", async () => {
  const { TypeRegistry } = await import('@polkadot/types');
  const { blake2AsU8a, cryptoWaitReady } = await import('@polkadot/util-crypto');
  await cryptoWaitReady();
  const registry = new TypeRegistry();
  const genesis = new Uint8Array(32).fill(0x0a);
  const birth = new Uint8Array(32).fill(0x0b);
  const names = ['AuthorizeCall', 'CheckPqcSignature', 'CheckNonZeroSender', 'CheckSpecVersion', 'CheckTxVersion', 'CheckGenesis',
    'CheckMortality', 'CheckNonce', 'CheckWeight', 'ChargeTransactionPayment', 'CheckMetadataHash', 'WeightReclaim'];
  const api = (extensions) => ({
    registry: { signedExtensions: extensions },
    runtimeVersion: { specVersion: 123, transactionVersion: 2 },
    genesisHash: { toU8a: () => genesis },
    createType: (type, value) => registry.createType(type, value)
  });
  const call = { method: { toU8a: () => Uint8Array.from([0, 7, 8, 1, 2, 3, 4, 5, 6, 7, 8]) } };
  const era = registry.createType('ExtrinsicEra', { current: 100, period: 64 });
  const account = new Uint8Array(32).fill(0x11);
  const got = chain.pqcTransactionMessage(api(names), account, call, { nonce: 5, era, eraHash: { toU8a: () => birth } });
  const u32 = (n) => Uint8Array.from([n & 255, (n >> 8) & 255, (n >> 16) & 255, n >>> 24]);
  const expected = blake2AsU8a(Uint8Array.from([...account, 0, ...call.method.toU8a(), ...era.toU8a(), 20, 0, 0,
    ...u32(123), ...u32(2), ...genesis, ...birth, 0]), 256);
  assert.deepEqual(got, expected);
  assert.throws(() => chain.pqcTransactionMessage(api(names.filter((n) => n !== 'CheckPqcSignature')), account, call, { nonce: 0, era, eraHash: { toU8a: () => birth } }), /no CheckPqcSignature/);
  assert.throws(() => chain.pqcTransactionMessage(api([...names, 'SomethingNew']), account, call, { nonce: 0, era, eraHash: { toU8a: () => birth } }), /Unknown transaction extension after CheckPqcSignature: SomethingNew/);
});

test('bind message layout: genesis, account, MlDsa65 variant, compact length, key', () => {
  const api = { genesisHash: { toU8a: () => new Uint8Array(32).fill(7) }, createType: (_t, n) => ({ toU8a: () => Uint8Array.from([(n << 2) & 255 | 1, n >> 6]) }) };
  const msg = chain.pqcBindMessage(api, new Uint8Array(32).fill(1), new Uint8Array(1952).fill(2));
  assert.equal(msg.length, 32 + 32 + 1 + 2 + 1952);
  assert.equal(msg[64], 0);
  assert.throws(() => chain.pqcBindMessage(api, new Uint8Array(32), new Uint8Array(10)), /1952 bytes/);
});

test('the key fingerprint is blake2_256 of SCALE(PqcPublicKey::MlDsa65), as in KeyBound/KeyRotated (V11-03)', async () => {
  const { blake2AsHex, cryptoWaitReady } = await import('@polkadot/util-crypto');
  await cryptoWaitReady();
  const key = new Uint8Array(1952).map((_, i) => i & 255);
  const scale = chain.pqcPublicKeyScale(key);
  assert.deepEqual([...scale.slice(0, 3)], [0, 0x81, 0x1e], 'variant 0, Compact(1952)');
  assert.equal(scale.length, 3 + 1952);
  assert.equal(chain.pqcPublicKeyHash(key), blake2AsHex(scale, 256));
  assert.notEqual(chain.pqcPublicKeyHash(key), blake2AsHex(key, 256), 'not the hash of the raw key');
  assert.throws(() => chain.pqcPublicKeyScale(new Uint8Array(10)), /1952 bytes/);
});

test('the ML-DSA signature must cover versions, genesis, era, nonce and tip (M04.1)', async () => {
  const { TypeRegistry } = await import('@polkadot/types');
  const registry = new TypeRegistry();
  const api = (extensions) => ({
    registry: { signedExtensions: extensions },
    runtimeVersion: { specVersion: 125, transactionVersion: 2 },
    genesisHash: { toU8a: () => new Uint8Array(32) },
    createType: (type, value) => registry.createType(type, value)
  });
  const call = { method: { toU8a: () => Uint8Array.from([0, 1]) } };
  const options = { nonce: 0, era: registry.createType('ExtrinsicEra', { current: 100, period: 64 }), eraHash: { toU8a: () => new Uint8Array(32) } };
  const full = ['AuthorizeCall', 'CheckPqcSignature', 'CheckNonZeroSender', 'CheckSpecVersion', 'CheckTxVersion', 'CheckGenesis',
    'CheckEra', 'CheckNonce', 'CheckWeight', 'ChargeTransactionPayment', 'CheckMetadataHash', 'WeightReclaim'];
  assert.equal(chain.pqcTransactionMessage(api(full), new Uint8Array(32), call, options).length, 32, 'CheckEra stands for CheckMortality');
  for (const missing of ['CheckSpecVersion', 'CheckTxVersion', 'CheckGenesis', 'CheckEra', 'CheckNonce', 'ChargeTransactionPayment']) {
    assert.throws(() => chain.pqcTransactionMessage(api(full.filter((n) => n !== missing)), new Uint8Array(32), call, options), /Missing transaction extension after CheckPqcSignature/, missing);
  }
  const before = ['AuthorizeCall', 'CheckNonce', 'CheckPqcSignature', ...full.slice(2).filter((n) => n !== 'CheckNonce')];
  assert.throws(() => chain.pqcTransactionMessage(api(before), new Uint8Array(32), call, options), /CheckNonce/, 'an extension before CheckPqcSignature is not covered');
});

test('the published test entropies are refused for real keys (M07.1)', () => {
  for (const [phrase] of VECTORS) {
    const entropy = derive.pqcEntropy(phrase);
    assert.equal(derive.isPublishedTestEntropy(entropy), true);
    assert.throws(() => derive.assertUsableEntropy(entropy), /published test phrase/);
  }
  const fresh = derive.pqcEntropy(derive.generatePqcPhrase());
  assert.equal(derive.isPublishedTestEntropy(fresh), false);
  assert.doesNotThrow(() => derive.assertUsableEntropy(fresh));
});

test('a pending rotation is promoted only when the chain shows its key (M04.3)', () => {
  assert.equal(chain.rotationOutcome('0xnew', '0xold', '0xnew', 10, 100), 'promote');
  assert.equal(chain.rotationOutcome('0xnew', '0xold', '0xnew', 500, 100), 'promote', 'late inclusion still promotes');
  assert.equal(chain.rotationOutcome('0xold', '0xold', '0xnew', 100, 100), 'keep', 'still inside the lifetime');
  assert.equal(chain.rotationOutcome('0xold', '0xold', '0xnew', 101, 100), 'drop');
  assert.equal(chain.rotationOutcome('0xother', '0xold', '0xnew', 101, 100), 'keep', 'an unknown key never drops the pending one');
});

// Behavioral tests of the background logic (M04.2, M07.2, M07.3, L01, H04a, H05) are in pqc-background.test.mjs.
// What is left here is wiring and UI, which have no test harness.
test('wallet source: PQC guards stay in place', () => {
  const pqc = readFileSync(new URL('../src/background/pqc.ts', import.meta.url), 'utf8');
  const panel = readFileSync(new URL('../src/ui/PqcPanel.tsx', import.meta.url), 'utf8');
  const dashboard = readFileSync(new URL('../src/ui/AccountDashboard.tsx', import.meta.url), 'utf8');
  const background = readFileSync(new URL('../src/background.ts', import.meta.url), 'utf8');
  const withAccount = pqc.slice(pqc.indexOf('async function withAccount'), pqc.indexOf('async function bindProof'));
  assert.match(withAccount, /hasPendingTransaction\(id, account\.accountId\)/, 'M07.3: one pending transaction per account');
  assert.match(pqc, /stored\.index \+ 1 > PQC_GAP_LIMIT/, 'rotation stays inside the restore gap limit');
  const rotate = pqc.slice(pqc.indexOf('export async function rotatePqcKey'), pqc.indexOf('async function hybridAction'));
  assert.ok(rotate.indexOf('pendingRotation:') < rotate.indexOf('await submit('), 'the next key is stored before the rotation is sent');
  assert.match(pqc, /await historySink\(entry\)/, 'PQC actions are recorded in history');
  assert.match(background, /assertNotPqcPrivateKey\(request\.request\.privateKey\)/, 'M07.2');
  assert.ok(!panel.includes('setStatus({ supported: false })'), 'H04a: a status error never hides the panel');
  assert.match(panel, /Retry/);
  assert.ok(!panel.includes('move your funds to a new account'), 'H04c');
  assert.match(panel, /PQC_RECOVERY_ADVICE/);
  assert.ok(!/onClick=\{\(\) => run\(\(\) => sendPqcRequest\(\{ type: 'pqc\.(unbind|rotate|finishUnbind|setRecoveryAllowed)'/.test(panel), 'M07.3: destructive actions need a confirmation step');
  for (const type of ['unbind', 'finishUnbind', 'setRecoveryAllowed']) {
    assert.match(background, new RegExp(`case 'pqc\\.${type}': data = await \\w+\\([^)]*request\\.request\\.password\\)`), `M07.3: pqc.${type} passes the password to the background check`);
  }
  assert.match(background, /case 'pqc\.rotate': data = await rotatePqcKey\([^)]*request\.request\.password\)/, 'M07.3: pqc.rotate passes the password');
  assert.equal((panel.match(/needsPassword: true/g) || []).length, 6, 'M07.3: rotate, unbind, finish recovery and both recovery switches ask for the password; V11-04: so does signing without the post-quantum key');
  assert.match(background, /case 'pqc\.allowLegacyDowngrade': data = await allowPqcLegacyDowngrade\(request\.request\.id, request\.request\.password\)/, 'V11-04');
  assert.match(panel, /type="password"/);
  assert.match(background, /installPqcWatch\(\)/, 'H04a: the background watch is installed');
  assert.match(panel, /\{preBindNotice\}[\s\S]*\{preBindNotice\}/, 'H05: the notice is shown on both binding paths');
  assert.match(dashboard, /pqcAlertError && pqcAlerts\?\.supported !== false/, 'H04b: the first failed check shows its error');
  assert.match(dashboard, /type: 'pqc\.alerts'/, 'H04b: every account is checked');
  assert.match(dashboard, /Recovery pending/);
});

test('the module refuses an all-zero rnd, zeroes rnd after signing and keeps no secret-key buffer (audit 2026-12-15, M01/L01)', async () => {
  const { instance } = await WebAssembly.instantiate(wasm, {});
  const m = instance.exports;
  const mem = () => new Uint8Array(m.memory.buffer);
  assert.equal(m.sk_ptr, undefined, 'no exported secret-key buffer');
  mem().set(derive.pqcEntropy('abandon '.repeat(23) + 'art'), m.entropy_ptr());
  mem().set(new TextEncoder().encode('mfcoin'), m.msg_ptr());
  assert.equal(m.sign(0, 6, 0), 0, 'all-zero rnd is refused');
  mem().set(new Uint8Array(32).fill(7), m.rnd_ptr());
  assert.equal(m.sign(0, 6, 0), 1);
  assert.equal(m.verify(6, 0), 1);
  assert.ok(mem().slice(m.rnd_ptr(), m.rnd_ptr() + 32).every((b) => b === 0), 'rnd is zeroed after signing');
  assert.equal(m.sign(0, 6, 0), 0, 'a second call without a fresh rnd is refused');
  m.wipe();
});
