// Test bundle for the PQC background logic: vault, accounts, pqc.ts and the alarm watch share one module graph.
export { createVault, lockVault, storeSecret, unlockVault, verifyPassword } from '../src/background/vault';
export { getState, importPrivateKey } from '../src/background/accounts';
export { accountIdBytes, PRE_BIND_SCAN_LIMIT, assertNotPqcPhrase, allowPqcLegacyDowngrade, assertNotPqcPrivateKey, eraAt, finishPqcUnbind, pqcAlerts, pqcPreBindRights, rotatePqcKey, setPqcApiSource, setPqcRecoveryAllowed, signForAccount, signingBlockHash, unbindPqcKey } from '../src/background/pqc';
export { installPqcWatch, PQC_WATCH_ALARM, PQC_WATCH_PERIOD_MINUTES, reportPqcAlerts, runPqcWatch } from '../src/background/pqc-watch';
export { setWasmLoader } from '../src/pqc/mldsa';
export { encodeAddress as encodeSs58 } from '@polkadot/util-crypto';
