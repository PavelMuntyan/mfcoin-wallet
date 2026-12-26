export { createVault, lockVault, unlockVault } from '../src/background/vault';
export { addWatchOnly, getState, importPrivateKey, importSeed } from '../src/background/accounts';
export { forgetMultichainAddresses, getMultichainAddresses, getMultichainSettings, getNativeBalance, setBalancesOptIn } from '../src/background/multichain';
export { encodeAddress } from '../src/lib/mfc-address.js';
