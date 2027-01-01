import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';

const { version } = JSON.parse(readFileSync('package.json', 'utf8'));
const network = process.env.MFCOIN_NETWORK || 'testnet';
const archiveName = `mfcoin-wallet-chrome${network === 'mainnet' ? '-mainnet' : ''}-${version}.zip`;
const archive = path.resolve(`dist/${archiveName}`);
if (!existsSync('build/manifest.json')) throw new Error('build/ is missing: run npm run build first');
mkdirSync('dist', { recursive: true });
rmSync(archive, { force: true });
// The same files give the same ZIP: names in one order, one time, one mode, and nothing about this computer. So anybody can build it again and compare.
const TIME = new Date('2026-01-01T00:00:00Z');
const files = readdirSync('build', { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile())
  .map((entry) => path.relative('build', path.join(entry.parentPath ?? entry.path, entry.name))).sort();
for (const file of files) {
  chmodSync(path.join('build', file), 0o644);
  utimesSync(path.join('build', file), TIME, TIME);
}
const result = spawnSync('zip', ['-q', '-X', archive, '-@'], { cwd: 'build', input: `${files.join('\n')}\n`, stdio: ['pipe', 'inherit', 'inherit'], env: { ...process.env, TZ: 'UTC' } });
if (result.status !== 0) throw new Error(`ZIP packaging failed with status ${result.status}`);
const hash = createHash('sha256').update(readFileSync(archive)).digest('hex');
writeFileSync(`${archive}.sha256`, `${hash}  ${archiveName}\n`);
console.log(`${archive}\nSHA-256: ${hash}`);
