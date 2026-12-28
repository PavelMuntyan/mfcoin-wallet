import { build } from 'esbuild';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

const output = mkdtempSync(join(tmpdir(), 'mfcoin-wallet-tests-'));
try {
  await build({
    entryPoints: [
      'src/shared/network.ts',
      'src/shared/text.ts',
      'src/background/reconcile.ts',
      'src/background/transaction-lock.ts',
      'src/background/explorer-validation.ts',
      'src/background/asset-history.ts',
      'src/background/asset-confirmation.ts',
      'src/background/chain.ts',
      'src/background/proven.ts',
      'src/background/vault.ts',
      'src/content/routing.ts',
      'src/ui/format.ts',
      'src/ui/balance-view.ts',
      'src/ui/clipboard.ts',
      'src/ui/messages.ts',
      'src/ui/multichain-view.ts',
      'src/web/chrome-shim.ts',
      'src/web/biometric.ts',
      'src/web/background-lock.ts',
      'src/web/webauthn.ts',
      'src/web/service-worker.ts',
      'src/web/android-shell.ts',
      'src/background/multichain/derive.ts',
      'src/background/multichain/balances.ts',
      'src/shared/digital-asset-list.ts',
      'tests/dapp-test-api.ts',
      'tests/multisend-test-api.ts',
      'tests/multichain-test-api.ts',
      'tests/screens-test-api.tsx'
    ],
    outdir: output,
    entryNames: '[name]',
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outExtension: { '.js': '.cjs' },
    target: ['node20'],
    logLevel: 'error'
  });
  const tests = readdirSync('tests').filter((file) => file.endsWith('.test.mjs')).map((file) => join('tests', file));
  const result = spawnSync(process.execPath, ['--test', '--test-force-exit', ...tests], {
    env: { ...process.env, MFC_TEST_BUILD: output, MFCOIN_LOCK_TIMEOUT_MS: '1000' },
    stdio: 'inherit'
  });
  process.exitCode = result.status ?? 1;
} finally {
  rmSync(output, { recursive: true, force: true });
}
