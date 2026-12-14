// Stage 11.4: the wallet's post-quantum flows against a throwaway PQC devnet. Not for Main Net.
//
//   node scripts/pqc-devnet.mjs NODE_122 RUNTIME_123_PQC WORKDIR
//
// NODE_122 and RUNTIME_123_PQC come from the mfcoin-2 branch pqc-on-122 (runtime built with
// `devnet-fast-governance`, so the recovery delay is 20 blocks). The script starts `--dev`, upgrades
// it to 123 through 2-of-3 governance, then runs the wallet's own background code (vault, accounts,
// transfers, src/background/pqc.ts, the fips204 Wasm module) with an in-memory chrome.storage.
// Prints WALLET_PQC_OK n/n or exits 1.
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { ApiPromise, WsProvider } from '@polkadot/api';
import { Keyring } from '@polkadot/keyring';
import { u8aToHex } from '@polkadot/util';
import { blake2AsHex, cryptoWaitReady, mnemonicGenerate } from '@polkadot/util-crypto';

const [bin, wasm123, work] = process.argv.slice(2);
if (!work) throw new Error('usage: pqc-devnet.mjs NODE_122 RUNTIME_123_PQC WORKDIR');
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const RPC = 9983;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
rmSync(work, { recursive: true, force: true });
mkdirSync(work, { recursive: true });

const results = [];
const check = (label, pass, detail) => {
  results.push(Boolean(pass));
  console.log(`${pass ? 'PASS' : 'FAIL'} ${label}${detail !== undefined ? `: ${detail}` : ''}`);
};
const rejects = async (label, promise, pattern) => {
  try {
    await promise;
    check(label, false, 'accepted');
  } catch (error) {
    check(label, pattern.test(error.message), error.message);
  }
};

const node = spawn(bin, ['--dev', '--base-path', join(work, 'chain'), '--rpc-port', String(RPC), '--rpc-methods', 'unsafe', '--no-prometheus', '--no-mdns', '--port', '30583'], { stdio: 'ignore' });
process.on('exit', () => node.kill('SIGINT'));
await cryptoWaitReady();
await sleep(8000);
// Knows CheckPqcSignature, so governance calls keep working after the upgrade; on a runtime
// without the extension the registration has no effect.
const api = await ApiPromise.create({
  provider: new WsProvider(`ws://127.0.0.1:${RPC}`),
  noInitWarn: true,
  types: { PqcSignatureEnc: { _enum: { MlDsa65: 'Bytes' } } },
  signedExtensions: { CheckPqcSignature: { extrinsic: { pqcSignature: 'Option<PqcSignatureEnc>' }, payload: {} } },
});
const keyring = new Keyring({ type: 'sr25519' });
const [alice, bob, charlie, dave] = ['Alice', 'Bob', 'Charlie', 'Dave'].map((n) => keyring.addFromUri(`//${n}`));
const best = async () => (await api.rpc.chain.getHeader()).number.toNumber();
const spec = async () => (await api.rpc.state.getRuntimeVersion()).specVersion.toNumber();
async function waitFor(fn, seconds) {
  for (let i = 0; i < seconds; i++) { try { if (await fn()) return true; } catch {} await sleep(1000); }
  return false;
}
function submit(tx, pair) {
  return new Promise((resolve) => {
    let unsub;
    tx.signAndSend(pair, (r) => {
      if (r.status.isInBlock) {
        const failed = r.events.find(({ event }) => api.events.system.ExtrinsicFailed.is(event));
        api.rpc.chain.getHeader(r.status.asInBlock).then((h) => { unsub?.(); resolve({ ok: !failed, height: h.number.toNumber(), index: r.txIndex }); });
      } else if (r.isError) { unsub?.(); resolve({ ok: false, error: r.status.type }); }
    }).then((u) => { unsub = u; }).catch((e) => resolve({ ok: false, error: String(e.message ?? e) }));
  });
}
async function governanceCall(call) {
  const others = (p) => [alice, bob, charlie].filter((x) => x !== p).sort((x, y) => Buffer.compare(Buffer.from(x.publicKey), Buffer.from(y.publicKey))).map((x) => x.address);
  const maxWeight = { refTime: 200_000_000_000, proofSize: 6_000_000 };
  const first = await submit(api.tx.multisig.asMulti(2, others(alice), null, call, maxWeight), alice);
  if (!first.ok) throw new Error(`first approval: ${first.error}`);
  const second = await submit(api.tx.multisig.asMulti(2, others(bob), { height: first.height, index: first.index }, call, maxWeight), bob);
  if (!second.ok) throw new Error(`second approval: ${second.error}`);
}

// The wallet, bundled for Node with an in-memory chrome.storage.
const store = new Map();
globalThis.chrome = {
  runtime: { lastError: undefined, id: 'devnet', getURL: (p) => p },
  storage: { local: {
    get: (key, cb) => cb(key in Object.fromEntries(store) ? { [key]: structuredClone(store.get(key)) } : {}),
    set: (values, cb) => { for (const [k, v] of Object.entries(values)) store.set(k, structuredClone(v)); cb(); },
    remove: (key, cb) => { store.delete(key); cb(); }
  } }
};
process.env.MFCOIN_NETWORK = 'testnet';
process.env.MFCOIN_RPC_URL = `ws://127.0.0.1:${RPC}`;
process.env.MFCOIN_GENESIS_HASH = api.genesisHash.toHex();
process.env.MFCOIN_FINALITY_TIMEOUT_MS = '120000';
await build({ entryPoints: [join(root, 'tests/pqc-devnet-entry.ts')], outfile: join(work, 'wallet.mjs'), bundle: true, platform: 'node', format: 'esm', target: ['node20'], logLevel: 'error',
  banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" } });
const w = await import(pathToFileURL(join(work, 'wallet.mjs')).href);
w.setWasmLoader(async () => readFileSync(join(root, 'public/pqc/mldsa65-wallet.wasm')));

const PASSWORD = 'devnet password 1';
await w.createVault(PASSWORD);
const accountPhrase = mnemonicGenerate(12);
await w.importSeed('Devnet', accountPhrase);
const account = (await w.getState()).accounts[0];
const id = account.id;
const other = keyring.addFromUri(mnemonicGenerate(12));
const otherAddress = w.encodeAddress('tmfcx', u8aToHex(other.publicKey));
const funded = await submit(api.tx.balances.transferKeepAlive(account.accountId, 50n * 10n ** 12n), dave);
if (!funded.ok) throw new Error(`funding: ${funded.error}`);

// Runtime 122 has no pqcKeys pallet: the wallet must stay legacy and offer nothing.
await waitFor(async () => (await best()) >= 2, 60);
check('122: pqcStatus reports unsupported', (await w.pqcStatus(id)).supported === false);
await rejects('122: createBackup + bind refused', w.createPqcBackup(id, 'bind').then((c) => w.bindPqcKey(id, c.creationId, c.wordIndexes.map((i) => c.words[i]))), /no post-quantum accounts/);
const t0 = await w.transfer(id, otherAddress, '1', '1000000000000');
check('122: legacy transfer through the wallet', t0.status === 'finalized', t0.error);

// Upgrade to 123.
const executeAt = (await best()) + 15;
const code = api.tx.mfcGovernance.setCode(u8aToHex(readFileSync(wasm123)), executeAt);
await governanceCall(code);
await waitFor(async () => (await best()) >= executeAt, 300);
await submit(api.tx.mfcGovernance.execute(blake2AsHex(code.method.toU8a().slice(1))), dave);
// Target spec: 123 on the runtime 122 line, 126 on the 125 line (PQC_SPEC=126).
const PQC_SPEC = Number(process.env.PQC_SPEC ?? 123);
await waitFor(async () => (await spec()) === PQC_SPEC, 60);
check('governance upgrades the chain to 123', (await spec()) === PQC_SPEC, `spec ${await spec()}`);
// Since pqc-on-122 2d132cc the pallet arrives with binding closed; governance opens it.
if ((await api.query.pqcKeys.bindingClosed()).isTrue) {
  await governanceCall(api.tx.pqcKeys.setBindingClosed(false));
  check('governance opens bindings', (await api.query.pqcKeys.bindingClosed()).isFalse);
}
// The wallet's own connection must see the new metadata.
const wapi = await w.getApi();
await waitFor(async () => Boolean(wapi.tx.pqcKeys), 30);

let s = await w.pqcStatus(id);
check('123: account is legacy, no phrase stored', s.supported && s.state === 'legacy' && s.local === null, JSON.stringify(s));
const legacyFee = BigInt((await w.previewTransfer(account.accountId, otherAddress, '1')).fee);

// Backup and bind.
let c = await w.createPqcBackup(id, 'bind');
check('backup: 24 words, 4 to confirm', c.words.length === 24 && c.wordIndexes.length === 4);
const pqcPhrase = c.words.join(' ');
await rejects('bind refused with wrong backup words', w.bindPqcKey(id, c.creationId, c.wordIndexes.map(() => 'abandon')), /do not match/);
w.discardPqcBackup();
await rejects('a discarded backup (lock, timeout) cannot bind', w.bindPqcKey(id, c.creationId, c.wordIndexes.map((i) => c.words[i])), /expired/);
c = await w.createPqcBackup(id, 'bind');
const phrase0 = c.words.join(' ');
check('a new backup has a new phrase', phrase0 !== pqcPhrase);
const bound = await w.bindPqcKey(id, c.creationId, c.wordIndexes.map((i) => c.words[i]));
s = await w.pqcStatus(id);
check('bind finalized; chain key = wallet key, index 0', bound.status === 'finalized' && s.state === 'hybrid' && s.matches === true && s.local.index === 0, JSON.stringify({ ...s, publicKeyHash: undefined }));

// Hybrid transfer and fee.
const hybridFee = BigInt((await w.previewTransfer(account.accountId, otherAddress, '1')).fee);
check('fee preview includes the ML-DSA signature', hybridFee > legacyFee * 5n, `${legacyFee} -> ${hybridFee}`);
const t1 = await w.transfer(id, otherAddress, '1', hybridFee.toString());
check('hybrid transfer through the wallet', t1.status === 'finalized', t1.error);
const ext = (await wapi.rpc.chain.getBlock(t1.blockHash)).block.extrinsics.find((x) => x.hash.toHex() === t1.hash);
check('the transfer carries a PQC signature', ext && ext.toU8a().length > 3300, ext?.toU8a().length);

// Separation rules.
await rejects('the account phrase is refused as a PQC phrase', w.importPqcPhrase(id, accountPhrase), /24 words|account phrase/);
await rejects('the PQC phrase is refused as an account seed', (async () => { await w.assertNotPqcPhrase(phrase0); })(), /post-quantum phrase/);
await rejects('a phrase that does not produce the bound key is refused', w.importPqcPhrase(id, pqcPhrase), /does not produce/);

// Rotation to the next index, then restore from the phrase alone.
await rejects('rotation to the next index needs the wallet password (M07)', w.rotatePqcKey(id, { kind: 'nextIndex' }, 'wrong password'), /Incorrect password/);
const r1 = await w.rotatePqcKey(id, { kind: 'nextIndex' }, PASSWORD);
s = await w.pqcStatus(id);
check('rotate to index 1 (hybrid, old key)', r1.status === 'finalized' && s.matches === true && s.local.index === 1);
await w.deletePqcSecret(id);
s = await w.pqcStatus(id);
check('without the phrase: hybrid, no local key', s.state === 'hybrid' && s.local === null && s.matches === null);
await rejects('a transfer without the phrase is refused', w.transfer(id, otherAddress, '1', hybridFee.toString()), /Restore its post-quantum phrase/);
s = await w.importPqcPhrase(id, phrase0);
check('restore finds index 1 from the phrase', s.matches === true && s.local.index === 1);

// Rotation to a new phrase.
c = await w.createPqcBackup(id, 'rotate');
const phrase1 = c.words.join(' ');
const r2 = await w.rotatePqcKey(id, { kind: 'newPhrase', creationId: c.creationId, words: c.wordIndexes.map((i) => c.words[i]) });
s = await w.pqcStatus(id);
check('rotate to a new phrase, index 0', r2.status === 'finalized' && s.matches === true && s.local.index === 0);
await rejects('the old phrase no longer restores', w.importPqcPhrase(id, phrase0), /does not produce/);
const t2 = await w.transfer(id, otherAddress, '1', hybridFee.toString());
check('hybrid transfer with the new key', t2.status === 'finalized', t2.error);

// Recovery: request with Sr25519, cancel with the PQC key.
const q1 = await w.requestPqcUnbind(id);
s = await w.pqcStatus(id);
check('requestUnbind (Sr25519 only) sets pendingUnbind', q1.status === 'finalized' && s.pendingUnbind !== null, s.pendingUnbind);
const x1 = await w.cancelPqcUnbind(id);
s = await w.pqcStatus(id);
check('cancelUnbind (hybrid) clears it', x1.status === 'finalized' && s.pendingUnbind === null);
// Spec 1.1 and the review fixes: the wallet-wide alert, the cooldown and the recovery switch.
const alerts1 = await w.pqcAlerts();
check('1.1: no recovery alert after the cancel', alerts1.supported && alerts1.alerts.length === 0, JSON.stringify(alerts1.alerts));
await rejects('1.1: a new request during the cooldown is refused', w.requestPqcUnbind(id), /cancelled recently/);
const off = await w.setPqcRecoveryAllowed(id, false, PASSWORD);
s = await w.pqcStatus(id);
check('1.1: the owner switches recovery off (hybrid)', off.status === 'finalized' && s.recoveryDisabled === true, JSON.stringify({ status: off.status, disabled: s.recoveryDisabled }));
const on = await w.setPqcRecoveryAllowed(id, true, PASSWORD);
s = await w.pqcStatus(id);
check('1.1: and back on', on.status === 'finalized' && s.recoveryDisabled === false);

// Unbind with the PQC key, then bind the stored phrase again.
const u1 = await w.unbindPqcKey(id, PASSWORD);
s = await w.pqcStatus(id);
check('unbind (hybrid) returns the account to legacy', u1.status === 'finalized' && s.state === 'legacy' && s.local !== null);
const b2 = await w.bindStoredPqcKey(id);
s = await w.pqcStatus(id);
check('bind the stored phrase again', b2.status === 'finalized' && s.state === 'hybrid' && s.matches === true);

// Lost PQC key: request, wait the delay, finish with Sr25519 alone.
await w.deletePqcSecret(id);
const q2 = await w.requestPqcUnbind(id);
s = await w.pqcStatus(id);
await new Promise((r) => setTimeout(r, 11000)); // alerts are cached for 10 s
const alerts2 = await w.pqcAlerts();
check('1.1: the wallet-wide alert shows the pending request', alerts2.alerts.some((x) => x.id === id && x.pendingUnbind === s.pendingUnbind), JSON.stringify(alerts2.alerts));
await rejects('finish before the delay is refused', w.finishPqcUnbind(id, PASSWORD), /can finish from block/);
const ready = await waitFor(async () => (await best()) >= s.pendingUnbind, 180);
const f2 = ready ? await w.finishPqcUnbind(id, PASSWORD) : { status: 'timeout' };
s = await w.pqcStatus(id);
check('recovery finishes; the account is legacy', q2.status === 'finalized' && f2.status === 'finalized' && s.state === 'legacy');
const t3 = await w.transfer(id, otherAddress, '1', legacyFee.toString());
check('legacy transfer after recovery', t3.status === 'finalized', t3.error);
void phrase1;

// KEEP_DEVNET=file: bind a key once more, write the wallet storage (localStorage format of the web
// build) to that file and keep the node running, for looking at the UI by hand.
if (process.env.KEEP_DEVNET) {
  const k = await w.createPqcBackup(id, 'bind');
  await w.bindPqcKey(id, k.creationId, k.wordIndexes.map((i) => k.words[i]));
  const { writeFileSync } = await import('node:fs');
  // Throwaway devnet only: the account phrase lets a browser test send the classical recovery request.
  writeFileSync(process.env.KEEP_DEVNET, JSON.stringify({ genesis: api.genesisHash.toHex(), rpc: `ws://127.0.0.1:${RPC}`, password: PASSWORD, accountPhrase, accountId: account.accountId, storage: Object.fromEntries([...store].map(([key, v]) => [key, JSON.stringify(v)])) }));
  const { chmodSync } = await import('node:fs');
  chmodSync(process.env.KEEP_DEVNET, 0o600);
  console.log(`KEEP_DEVNET written; node stays up on ws://127.0.0.1:${RPC}`);
}
const passed = results.filter(Boolean).length;
console.log(passed === results.length ? `WALLET_PQC_OK ${passed}/${results.length}` : `WALLET_PQC_FAILED ${passed}/${results.length}`);
await api.disconnect();
if (process.env.KEEP_DEVNET) await new Promise(() => {});
process.exit(passed === results.length ? 0 : 1);
