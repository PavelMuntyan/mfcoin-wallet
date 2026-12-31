import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { knownBlockWarning } from './known-blocks.mjs';

const production = process.env.NODE_ENV === 'production';
const network = process.env.MFCOIN_NETWORK || 'testnet';
if (!['testnet', 'mainnet'].includes(network)) throw new Error('MFCOIN_NETWORK must be testnet or mainnet');
const rpcUrl = process.env.MFCOIN_RPC_URL || 'wss://mf.life/ws';
// Roadmap 27: MFCOIN_RPC_URL may list several endpoints, comma-separated; all of them go into connect-src.
const rpcUrls = [...new Set(rpcUrl.split(/[\s,]+/).filter(Boolean))];
for (const url of rpcUrls) {
  if (!/^wss?:\/\//.test(url)) throw new Error(`MFCOIN_RPC_URL entry is not a WebSocket URL: ${url}`);
  if (network === 'mainnet' && !url.startsWith('wss://')) throw new Error(`Main Net RPC endpoints must use wss://: ${url}`);
}
const explorerUrl = process.env.MFCOIN_EXPLORER_URL || '';
const explorerWebUrl = process.env.MFCOIN_EXPLORER_WEB_URL || '';
if (network === 'mainnet') {
  for (const [name, value] of Object.entries({ MFCOIN_RPC_URL: rpcUrl, MFCOIN_EXPLORER_URL: explorerUrl, MFCOIN_EXPLORER_WEB_URL: explorerWebUrl })) {
    if (!value) throw new Error(`${name} is required for a Main Net build`);
  }
  if (!/^0x[0-9a-fA-F]{64}$/.test(process.env.MFCOIN_GENESIS_HASH || '')) throw new Error('MFCOIN_GENESIS_HASH is required for a Main Net build');
}
if (production) {
  const warning = knownBlockWarning(process.env.MFCOIN_GENESIS_HASH || '', Date.now());
  if (warning) console.warn(`${process.env.GITHUB_ACTIONS ? '::warning::' : 'WARNING: '}${warning}`);
}
const packageVersion = JSON.parse(readFileSync('package.json', 'utf8')).version;
const define = {
  'process.env.MFCOIN_WALLET_VERSION': JSON.stringify(packageVersion),
  'process.env.MFCOIN_NETWORK': JSON.stringify(network),
  'process.env.MFCOIN_RPC_URL': JSON.stringify(rpcUrl),
  'process.env.MFCOIN_GENESIS_HASH': JSON.stringify(process.env.MFCOIN_GENESIS_HASH || ''),
  'process.env.MFCOIN_FINALITY_TIMEOUT_MS': JSON.stringify(process.env.MFCOIN_FINALITY_TIMEOUT_MS || ''),
  'process.env.MFCOIN_LOCK_TIMEOUT_MS': JSON.stringify(process.env.MFCOIN_LOCK_TIMEOUT_MS || ''),
  'process.env.MFCOIN_EXPLORER_URL': JSON.stringify(explorerUrl),
  'process.env.MFCOIN_EXPLORER_WEB_URL': JSON.stringify(explorerWebUrl),
  'process.env.MFCOIN_TREASURY_ACCOUNT': JSON.stringify(process.env.MFCOIN_TREASURY_ACCOUNT || '')
};

// mfc-light 0.4.5. Its README tells how to build the same file from source.
const LIGHT_CLIENT_SHA256 = '864358f5a81ea46ff4e675c56adf8fc8b5ceff5625b341630c9be4b6787bd5bb';
if (createHash('sha256').update(readFileSync('public/mfc_light_web.wasm')).digest('hex') !== LIGHT_CLIENT_SHA256) {
  throw new Error('public/mfc_light_web.wasm is not the pinned light client');
}

rmSync('build', { force: true, recursive: true });
mkdirSync('build', { recursive: true });
cpSync('public', 'build', { recursive: true });

const localOrigins = [...rpcUrls, explorerUrl]
  .filter((url) => /^(?:wss?|https?):\/\/(?:127\.0\.0\.1|localhost)(?::|\/|$)/.test(url))
  .map((url) => new URL(url).origin);
// Multi-chain view (read-only native balances): the public endpoints listed in one file. They answer with
// CORS headers, so no host_permissions are needed; connect-src is the only place that names them.
const multichainEndpoints = JSON.parse(readFileSync('src/background/multichain/endpoints.json', 'utf8'));
const multichainOrigins = Object.values(multichainEndpoints.chains).flat().map((endpoint) => {
  if (!endpoint.url.startsWith('https://')) throw new Error(`Multi-chain endpoint must use https://: ${endpoint.url}`);
  return new URL(endpoint.url).origin;
});
const connectOrigins = [...new Set([...rpcUrls, explorerUrl || 'https://mf.life/api/explorer'].map((url) => new URL(url).origin).concat(multichainOrigins))];
const manifestPath = 'build/manifest.json';
const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
if (network === 'mainnet') manifest.name = 'MFCoin Wallet Main Net';
if (localOrigins.length) manifest.host_permissions = [...new Set(localOrigins.map((origin) => `${origin}/*`))];
manifest.content_security_policy.extension_pages = manifest.content_security_policy.extension_pages.replace(/connect-src [^;]+/, `connect-src 'self' ${connectOrigins.join(' ')}`);
writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);

await Promise.all([
  build({
    entryPoints: ['src/index.tsx'],
    outfile: 'build/index.js',
    bundle: true,
    format: 'esm',
    platform: 'browser',
    target: ['chrome111'],
    define,
    minify: production,
    sourcemap: !production,
    logLevel: 'info'
  }),
  build({
    entryPoints: ['src/background.ts'],
    outfile: 'build/background.js',
    bundle: true,
    format: 'esm',
    platform: 'browser',
    target: ['chrome111'],
    define,
    minify: production,
    sourcemap: !production,
    logLevel: 'info'
  }),
  build({
    entryPoints: ['src/content/inject.ts'],
    outfile: 'build/content-inject.js',
    bundle: true,
    format: 'iife',
    platform: 'browser',
    target: ['chrome111'],
    define,
    minify: production,
    sourcemap: !production,
    logLevel: 'info'
  }),
  build({
    entryPoints: ['src/content/bridge.ts'],
    outfile: 'build/content-bridge.js',
    bundle: true,
    format: 'iife',
    platform: 'browser',
    target: ['chrome111'],
    define,
    minify: production,
    sourcemap: !production,
    logLevel: 'info'
  })
]);


rmSync('dist-web', { force: true, recursive: true });
mkdirSync('dist-web', { recursive: true });
cpSync('public', 'dist-web', { recursive: true });
rmSync('dist-web/manifest.json', { force: true });
// The web shell cache is named after the release, so an update never serves the old files.
for (const workerPath of ['build/service-worker.js', 'dist-web/service-worker.js']) {
  const worker = readFileSync(workerPath, 'utf8');
  if (!worker.includes('__MFCOIN_WALLET_VERSION__')) throw new Error(`${workerPath} has no version placeholder`);
  writeFileSync(workerPath, worker.replaceAll('__MFCOIN_WALLET_VERSION__', packageVersion));
}

for (const documentPath of ['build/index.html', 'build/sidepanel.html', 'dist-web/index.html']) {
  const document = readFileSync(documentPath, 'utf8').replace(/connect-src [^;]+/, `connect-src 'self' ${connectOrigins.join(' ')}`);
  writeFileSync(documentPath, document);
}

// Main Net: the Digital Assets section shows previews of the project's own IPFS service, and only that path of it is
// allowed, in the extension and in the Android app.
if (network === 'mainnet') {
  const [, previewBase] = readFileSync('src/shared/digital-asset-list.ts', 'utf8').match(/PREVIEW_BASE = '(https:\/\/[a-z0-9./-]+\/)'/) || [];
  for (const documentPath of ['build/index.html', 'build/sidepanel.html', 'dist-web/index.html']) {
    const document = readFileSync(documentPath, 'utf8');
    if (!previewBase || !document.includes("img-src 'self' data:;")) throw new Error(`The image policy of ${documentPath} cannot be set`);
    writeFileSync(documentPath, document.replace("img-src 'self' data:;", `img-src 'self' data: ${previewBase};`));
  }
}

await build({
  entryPoints: ['src/web.ts'],
  outfile: 'dist-web/index.js',
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: ['chrome111'],
  define,
  minify: production,
  sourcemap: !production,
  logOverride: { 'empty-import-meta': 'silent' }, // src/background/proven.ts gives the address there
  logLevel: 'info'
});
