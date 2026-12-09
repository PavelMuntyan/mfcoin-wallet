// Bundled by scripts/pqc-devnet.mjs: the wallet's background modules, driven directly against a devnet.
export { createVault } from '../src/background/vault';
export { importSeed, getState, removeAccount } from '../src/background/accounts';
export { previewTransfer, transfer, getApi } from '../src/background/chain';
export * from '../src/background/pqc';
export { setWasmLoader } from '../src/pqc/mldsa';
export { encodeAddress } from '../src/lib/mfc-address.js';
