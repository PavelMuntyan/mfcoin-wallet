export { createVault, lockVault, unlockVault } from '../src/background/vault';
export { addWatchOnly, importPrivateKey } from '../src/background/accounts';
export { getPendingDappRequest, handleDappRequest, needsSigningConfirmation, resolveDappRequest } from '../src/background/dapp';
export { accountProofMessage } from '../src/shared/dapp';
export { encodeAddress } from '../src/lib/mfc-address.js';
export { parseSignatureRequest, signatureRemark, signatureRemarkArg, SIGNATURE_CERTIFICATE_FEE } from '../src/shared/dapp';
