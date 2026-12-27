// Opt-in, read-only check of the Digital Assets transactions against the live Main Net metadata (never part of `npm test`).
// Run: MFC_LIVE=1 npm run test:digital-assets-live [-- <mfcx1… address>]
// It builds the transactions for 1 and 20 assets with the wallet's own code, decodes them back and asks the node for
// the fee. There is no key here: nothing is signed or sent.
import { build } from 'esbuild';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ApiPromise, WsProvider } from '@polkadot/api';
import { u8aToString } from '@polkadot/util';
import { base32nopad } from '@scure/base';
import { decodeAddress } from '../src/lib/mfc-address.js';

if (process.env.MFC_LIVE !== '1') {
  console.log('Live Digital Assets check skipped: set MFC_LIVE=1 to contact the public Main Net RPC.');
  process.exit(0);
}
const GENESIS = '0x1a468127d7396489006914e0b82cbf7638f0447b044b41e0b64a456e1be2be7e';
const sha = (text) => createHash('sha256').update(text).digest();
const assets = Array.from({ length: 20 }, (_, index) => ({
  metadataCid: `b${base32nopad.encode(Uint8Array.from([0x01, 0x55, 0x12, 0x20, ...sha(`metadata ${index}`)])).toLowerCase()}`,
  contentSha256: sha(`content ${index}`).toString('hex'),
  name: `Asset ${index + 1}`
}));

const output = mkdtempSync(join(tmpdir(), 'mfcoin-digital-assets-live-'));
const provider = new WsProvider('wss://mf.life/mainnet-ws', false, {}, 15_000);
try {
  const outfile = join(output, 'api.cjs');
  await build({ entryPoints: ['tests/dapp-test-api.ts'], outfile, bundle: true, platform: 'node', format: 'cjs', target: ['node20'], logLevel: 'error', define: { 'process.env.MFCOIN_NETWORK': '"mainnet"', 'process.env.MFCOIN_GENESIS_HASH': JSON.stringify(GENESIS) } });
  const { buildDigitalAssetsExtrinsic, digitalAssetRemark, parseDigitalAssetsRequest } = createRequire(import.meta.url)(outfile);
  await provider.connect();
  const api = await ApiPromise.create({ provider, signedExtensions: { AuthorizeCall: { extrinsic: {}, payload: {} } }, throwOnConnect: true });
  assert.equal(api.genesisHash.toHex(), GENESIS);
  const version = api.runtimeVersion.specVersion.toNumber();
  const limit = api.consts.utility.batchedCallsLimit.toNumber();
  console.log(`Main Net runtime ${version}, batchedCallsLimit ${limit}`);
  assert.ok(limit >= 20);
  // Any existing account will do for a fee estimate; by default the Treasury.
  const address = process.argv[2];
  const payer = address ? decodeAddress(address).accountId : '0x00b50243647e8bbb0b9a1517b2193748884ed9b15fcbfdb5dc69110f34af3c2d';
  for (const count of [1, 20]) {
    const request = parseDigitalAssetsRequest({ address: address || 'fee estimate only', assets: assets.slice(0, count) });
    const extrinsic = buildDigitalAssetsExtrinsic(api, request);
    const decoded = api.createType('Call', extrinsic.method.toU8a());
    const calls = count === 1 ? [decoded] : [...decoded.args[0]];
    assert.equal(`${decoded.section}.${decoded.method}`, count === 1 ? 'system.remarkWithEvent' : 'utility.batchAll');
    assert.ok(calls.every(({ section, method }) => section === 'system' && method === 'remarkWithEvent'));
    assert.deepEqual(calls.map((call) => u8aToString(call.args[0].toU8a(true))), request.assets.map(digitalAssetRemark));
    const info = await extrinsic.paymentInfo(payer);
    const fee = BigInt(info.partialFee.toString());
    console.log(`${count} asset(s): ${decoded.section}.${decoded.method}, call ${extrinsic.method.toU8a().length} bytes, decoded equal, fee ${fee / 10n ** 12n}.${(fee % 10n ** 12n).toString().padStart(12, '0')} MFC (${fee})`);
  }
} finally {
  await provider.disconnect().catch(() => undefined);
  rmSync(output, { recursive: true, force: true });
}
process.exit(0);
