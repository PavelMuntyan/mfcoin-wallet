// Review gap N6 (H05 lookup): the wallet's pre-bind rights check against a real throwaway PQC devnet.
// Not for Main Net.
//
//   node scripts/pqc-prebind-devnet.mjs NODE RUNTIME_PQC_WASM WORKDIR
//
// Builds a dev chain spec whose genesis code is the PQC runtime (no upgrade wait), starts one node with
// --alice, then gives a wallet account rights that binding does not cover: asset roles (all four on one asset,
// issuer and freezer on another), a proxy, an asset approval and a pending multisig approval, plus enough other
// assets that the scan needs more than one storage page. Proxies are checked only where the runtime has
// pallet_proxy (runtime 126 has none, so the wallet must report them as not checked). It then runs the wallet's own background code
// (pqcPreBindRights from src/background/pqc.ts over the wallet's chain connection) and checks each right is
// reported. Prints WALLET_PREBIND_OK n/n or exits 1. Kills the node and deletes WORKDIR at the end.
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { ApiPromise, WsProvider } from '@polkadot/api';
import { Keyring } from '@polkadot/keyring';
import { u8aToHex } from '@polkadot/util';
import { cryptoWaitReady, mnemonicGenerate } from '@polkadot/util-crypto';

const [bin, wasm, work] = process.argv.slice(2);
if (!work) throw new Error('usage: pqc-prebind-devnet.mjs NODE RUNTIME_PQC_WASM WORKDIR');
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const RPC = Number(process.env.RPC_PORT ?? 9991);
const P2P = Number(process.env.P2P_PORT ?? 30591);
const OTHER_ASSETS = Number(process.env.OTHER_ASSETS ?? 620); // more than one page of 500
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
rmSync(work, { recursive: true, force: true });
mkdirSync(work, { recursive: true });

const results = [];
const check = (label, pass, detail) => {
  results.push(Boolean(pass));
  console.log(`${pass ? 'PASS' : 'FAIL'} ${label}${detail !== undefined ? `: ${detail}` : ''}`);
};

// Dev chain spec with the PQC runtime as genesis code.
const specOut = spawnSync(bin, ['build-spec', '--chain', 'dev', '--raw'], { maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] });
if (specOut.status !== 0) throw new Error('build-spec failed');
const spec = JSON.parse(specOut.stdout.toString());
spec.genesis.raw.top['0x3a636f6465'] = u8aToHex(readFileSync(wasm));
const specPath = join(work, 'spec.json');
writeFileSync(specPath, JSON.stringify(spec));
const base = join(work, 'chain');
if (spawnSync(bin, ['key', 'generate-node-key', '--chain', specPath, '--base-path', base], { stdio: 'ignore' }).status !== 0) throw new Error('generate-node-key failed');
const node = spawn(bin, ['--chain', specPath, '--alice', '--force-authoring', '--base-path', base, '--rpc-port', String(RPC), '--rpc-methods', 'unsafe', '--no-prometheus', '--no-mdns', '--port', String(P2P)], { stdio: 'ignore' });
let cleaned = false;
const cleanup = () => {
  if (cleaned) return;
  cleaned = true;
  node.kill('SIGKILL');
  rmSync(work, { recursive: true, force: true });
};
process.on('exit', cleanup);
process.on('SIGINT', () => process.exit(130));

await cryptoWaitReady();
let api;
for (let i = 0; i < 60 && !api; i++) {
  await sleep(1000);
  try {
    const provider = new WsProvider(`ws://127.0.0.1:${RPC}`, false);
    await provider.connect();
    await provider.isReady;
    api = await ApiPromise.create({
      provider,
      noInitWarn: true,
      types: { PqcSignatureEnc: { _enum: { MlDsa65: 'Bytes' } } },
      signedExtensions: { CheckPqcSignature: { extrinsic: { pqcSignature: 'Option<PqcSignatureEnc>' }, payload: {} } }
    });
  } catch { api = undefined; }
}
if (!api) throw new Error('node did not start');
const specVersion = (await api.rpc.state.getRuntimeVersion()).specVersion.toNumber();
check('devnet runs the PQC runtime', Boolean(api.query.pqcKeys), `spec ${specVersion}`);

const keyring = new Keyring({ type: 'sr25519' });
const [alice, bob, charlie, dave] = ['Alice', 'Bob', 'Charlie', 'Dave'].map((n) => keyring.addFromUri(`//${n}`));
function submit(tx, pair) {
  return new Promise((resolve) => {
    let unsub;
    tx.signAndSend(pair, (r) => {
      if (r.status.isInBlock) {
        const failed = r.events.find(({ event }) => api.events.system.ExtrinsicFailed.is(event) || api.events.utility?.BatchInterrupted?.is(event));
        unsub?.();
        resolve(failed ? { ok: false, error: JSON.stringify(failed.event.data.toHuman()) } : { ok: true });
      } else if (r.isError) { unsub?.(); resolve({ ok: false, error: r.status.type }); }
    }).then((u) => { unsub = u; }).catch((e) => resolve({ ok: false, error: String(e.message ?? e) }));
  });
}
async function must(label, tx, pair) {
  const r = await submit(tx, pair);
  if (!r.ok) throw new Error(`${label}: ${r.error}`);
}

// The wallet, bundled for Node with an in-memory chrome.storage (as in scripts/pqc-devnet.mjs).
const store = new Map();
globalThis.chrome = {
  runtime: { lastError: undefined, id: 'devnet', getURL: (p) => p },
  storage: { local: {
    get: (key, cb) => cb(store.has(key) ? { [key]: structuredClone(store.get(key)) } : {}),
    set: (values, cb) => { for (const [k, v] of Object.entries(values)) store.set(k, structuredClone(v)); cb(); },
    remove: (key, cb) => { store.delete(key); cb(); }
  } }
};
process.env.MFCOIN_NETWORK = 'testnet';
process.env.MFCOIN_RPC_URL = `ws://127.0.0.1:${RPC}`;
process.env.MFCOIN_GENESIS_HASH = api.genesisHash.toHex();
await build({ entryPoints: [join(root, 'tests/pqc-devnet-entry.ts')], outfile: join(work, 'wallet.mjs'), bundle: true, platform: 'node', format: 'esm', target: ['node20'], logLevel: 'error',
  banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" } });
const w = await import(pathToFileURL(join(work, 'wallet.mjs')).href);

await w.createVault('devnet password 1');
const accountPhrase = mnemonicGenerate(12);
await w.importSeed('Devnet', accountPhrase);
const account = (await w.getState()).accounts[0];
const mine = keyring.addFromUri(accountPhrase);
if (u8aToHex(mine.publicKey) !== account.accountId) throw new Error('wallet account does not match its phrase');
const delegate = keyring.addFromUri(mnemonicGenerate(12));
const delegateHex = u8aToHex(delegate.publicKey);

// Rights before binding: nothing yet.
await must('funding', api.tx.balances.transferKeepAlive(account.accountId, 10_000n * 10n ** 12n), dave);
let rights = await w.pqcPreBindRights(account.id);
const hasProxy = Boolean(api.tx.proxy);
check('a fresh account has no rights listed', rights.proxies === (hasProxy ? 0 : null) && rights.assetRoles?.length === 0 && rights.approvals?.length === 0 && rights.multisigApprovals?.length === 0, JSON.stringify(rights));

// Asset ids must equal NextAssetId on this runtime.
const nextId = async () => (await api.query.assets.nextAssetId()).unwrapOr(null)?.toNumber() ?? 0;
// Other accounts' assets, so the asset map needs more than one page of 500.
const batch = api.tx.utility?.batchAll ?? api.tx.utility?.batch;
const CHUNK = 100;
for (let from = 0; from < OTHER_ASSETS; from += CHUNK) {
  const calls = [];
  const first = await nextId();
  for (let i = from; i < Math.min(from + CHUNK, OTHER_ASSETS); i++) calls.push(api.tx.assets.create(first + i - from, alice.address, 1));
  if (batch) await must(`other assets ${from}`, batch(calls), dave);
  else for (const call of calls) await must('other asset', call, dave);
}

// Asset A: created by the wallet account, which holds all four roles. Asset B: Dave's, the wallet account is
// issuer and freezer. Asset C: Dave's, no role for the wallet account.
const A = await nextId();
const B = A + 1;
const C = A + 2;
await must('create A', api.tx.assets.create(A, account.accountId, 1), mine);
await must('create B', api.tx.assets.create(B, dave.address, 1), dave);
await must('team B', api.tx.assets.setTeam(B, account.accountId, dave.address, account.accountId), dave);
await must('create C', api.tx.assets.create(C, dave.address, 1), dave);
// An approval from the wallet account on asset 7, and one from Dave on 9 to the wallet account (not its right).
await must('mint A', api.tx.assets.mint(A, account.accountId, 1_000_000), mine);
await must('approve A', api.tx.assets.approveTransfer(A, delegateHex, 1_000), mine);
await must('mint C', api.tx.assets.mint(C, dave.address, 1_000_000), dave);
await must('approve C', api.tx.assets.approveTransfer(C, account.accountId, 1_000), dave);
// A proxy of the wallet account, where the runtime has pallet_proxy (runtime 126 does not).
if (hasProxy) await must('proxy', api.tx.proxy.addProxy(delegateHex, 'Any', 0), mine);
// A pending 2-of-2 multisig operation the wallet account approved, and one between Alice and Bob it is not in.
const maxWeight = { refTime: 1_000_000_000, proofSize: 100_000 };
const sorted = (pairs) => pairs.map((p) => p.address).sort((x, y) => Buffer.compare(keyring.decodeAddress(x), keyring.decodeAddress(y)));
const pendingCall = api.tx.system.remark('pqc pre-bind devnet');
await must('multisig mine', api.tx.multisig.asMulti(2, sorted([charlie]), null, pendingCall, maxWeight), mine);
await must('multisig others', api.tx.multisig.asMulti(2, sorted([bob]), null, api.tx.system.remark('not ours'), maxWeight), alice);
const multisigKeys = await api.query.multisig.multisigs.keys();
const myMultisig = (await Promise.all(multisigKeys.map(async (key) => [key, await api.query.multisig.multisigs(...key.args)])))
  .find(([, value]) => value.isSome && value.unwrap().approvals.some((a) => a.toHex() === account.accountId));

// The wallet's own check, over its own chain connection.
rights = await w.pqcPreBindRights(account.id);
const totalAssets = (await api.query.assets.asset.keys()).length;
if (hasProxy) check('proxy found', rights.proxies === 1, rights.proxies);
else check('no pallet_proxy on this runtime: proxies reported as not checked (null)', rights.proxies === null, rights.proxies);
const roles = Object.fromEntries((rights.assetRoles ?? []).map((r) => [r.assetId, r.roles.join(',')]));
check(`asset ${A}: owner, admin, issuer, freezer`, roles[A] === 'owner,admin,issuer,freezer', roles[A]);
check(`asset ${B}: issuer, freezer only`, roles[B] === 'issuer,freezer', roles[B]);
check('no other asset roles listed', Object.keys(roles).length === 2, JSON.stringify(Object.keys(roles)));
check('asset scan covered every asset over several pages', rights.assetScan?.complete === true && rights.assetScan.checked === totalAssets && totalAssets > 500, JSON.stringify(rights.assetScan));
check('asset approval to the delegate found, the incoming one not listed', rights.approvals?.length === 1 && rights.approvals[0].assetId === A && rights.approvals[0].delegate === delegateHex, JSON.stringify(rights.approvals?.map((a) => a.assetId)));
check('approval scan complete', rights.approvalScan?.complete === true && rights.approvalScan.checked === 2, JSON.stringify(rights.approvalScan));
check('pending multisig approval found, the other one not listed', rights.multisigApprovals?.length === 1 && Boolean(myMultisig)
  && rights.multisigApprovals[0].multisig === myMultisig[0].args[0].toHex() && rights.multisigApprovals[0].callHash === myMultisig[0].args[1].toHex() && rights.multisigApprovals[0].approvals === 1,
  JSON.stringify(rights.multisigApprovals?.map((m) => m.approvals)));
check('multisig scan complete', rights.multisigScan?.complete === true && rights.multisigScan.checked === 2, JSON.stringify(rights.multisigScan));

// The same check for a watch-only copy stored as its tmfcx address must give the same answer.
await w.removeAccount(account.id, 'devnet password 1');
await w.addWatchOnly('Watch', w.encodeAddress('tmfcx', account.accountId), 'testnet');
const watch = (await w.getState()).accounts.find((a) => a.accountId === account.accountId);
check('watch-only copy added', Boolean(watch));
if (watch) {
  const again = await w.pqcPreBindRights(watch.id);
  check('watch-only copy (from its tmfcx address) gives the same rights', JSON.stringify(again) === JSON.stringify(rights));
}

const passed = results.filter(Boolean).length;
console.log(passed === results.length ? `WALLET_PREBIND_OK ${passed}/${results.length}` : `WALLET_PREBIND_FAILED ${passed}/${results.length}`);
await (await w.getApi()).disconnect();
await api.disconnect();
process.exit(passed === results.length ? 0 : 1);
