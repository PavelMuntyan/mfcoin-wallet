// Opt-in live check of the multi-chain balance endpoints (never part of `npm test`).
// Run: MFC_LIVE=1 npm run test:multichain-live
// It asks every endpoint in src/background/multichain/endpoints.json (primary and fallbacks) about
// public test-vector addresses only, checks the CORS answer for an extension origin and the parser.
import { build } from 'esbuild';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';

if (process.env.MFC_LIVE !== '1') {
  console.log('Live endpoint check skipped: set MFC_LIVE=1 to contact the public endpoints.');
  process.exit(0);
}

const ADDRESSES = {
  bitcoin: 'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu',
  litecoin: 'ltc1qhd8fxxp2dx3vsmpac43z6ev0kllm4n53t5sk0u',
  dogecoin: 'DJRFZNg8jkUtjcpo2zJd92FUAzwRjitw6f',
  ethereum: '0x8f348F300873Fd5DA36950B2aC75a26584584feE',
  bsc: '0x8f348F300873Fd5DA36950B2aC75a26584584feE',
  polygon: '0x8f348F300873Fd5DA36950B2aC75a26584584feE',
  arbitrum: '0x8f348F300873Fd5DA36950B2aC75a26584584feE',
  base: '0x8f348F300873Fd5DA36950B2aC75a26584584feE',
  avalanche: '0x8f348F300873Fd5DA36950B2aC75a26584584feE',
  solana: 'CgWJeEWkiYqosy1ba7a3wn9HAQuHyK48xs3LM4SSDc1C',
  cosmos: 'cosmos142j9u5eaduzd7faumygud6ruhdwme98qsy2ekn',
  tron: 'TQ5NMqJjhpQGK7YJbESKtNCo86PJ89ujio',
  ton: 'UQDgEMqToTacHic7SnvnPFmvceG5auFkCcAw0mSCvzvKUaT4',
  near: '0c91f6106ff835c0195d5388565a2d69e25038a7e23d26198f85caf6594117ec',
  aptos: '0x07968dab936c1bad187c60ce4082f307d030d780e91e694ae03aef16aba73f30',
  sui: '0xada112cfb90b44ba889cc5d39ac2bf46281e4a91f7919c693bcd9b8323e81ed2',
  hedera: '2d047ff02a2091f860633f849ea2024b23e7803cfd628c9bdd635010cbd782d3',
  polkadot: '1bobYxBPjZWRPbVo35aSwci1u5Zmq8P6J2jpa4kkudBZMqE'
};

const output = mkdtempSync(join(tmpdir(), 'mfcoin-multichain-live-'));
let failures = 0;
try {
  await build({ entryPoints: ['src/background/multichain/balances.ts'], outfile: join(output, 'balances.cjs'), bundle: true, platform: 'node', format: 'cjs', logLevel: 'error' });
  const balances = createRequire(import.meta.url)(join(output, 'balances.cjs'));
  for (const [chain, endpoints] of Object.entries(balances.ENDPOINTS)) {
    for (const endpoint of endpoints) {
      const started = Date.now();
      let line;
      try {
        const { url, body } = balances.buildRequest(endpoint, ADDRESSES[chain]);
        const response = await fetch(url, {
          method: body === undefined ? 'GET' : 'POST',
          headers: { origin: 'chrome-extension://mfcoinwalletlivecheck', ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
          body: body === undefined ? undefined : JSON.stringify(body),
          signal: AbortSignal.timeout(10_000)
        });
        const cors = response.headers.get('access-control-allow-origin');
        const text = await response.text();
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        if (cors !== '*' && cors !== 'chrome-extension://mfcoinwalletlivecheck') throw new Error(`CORS ${cors}`);
        line = `ok   ${chain.padEnd(10)} ${endpoint.url}  amount=${balances.parsers[endpoint.kind](text, endpoint).amount}`;
      } catch (error) {
        failures++;
        line = `FAIL ${chain.padEnd(10)} ${endpoint.url}  ${error.message}`;
      }
      console.log(`${line}  (${Date.now() - started} ms)`);
      await new Promise((resolve) => setTimeout(resolve, 300));
    }
  }
} finally {
  rmSync(output, { recursive: true, force: true });
}
console.log(failures ? `${failures} endpoint(s) failed` : 'all endpoints answered');
process.exitCode = failures ? 1 : 0;
