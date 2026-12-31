export { createVault, lockVault, unlockVault } from '../src/background/vault';
export { addWatchOnly, importPrivateKey, selectAccount } from '../src/background/accounts';
export { approvalTimeoutMs, disconnectSite, getConnectedSite, getPendingDappRequest, handleDappRequest, needsSigningConfirmation, resolveDappRequest } from '../src/background/dapp';
export { accountProofMessage } from '../src/shared/dapp';
export { digitalAssetRemark, isMetadataCid, parseDigitalAssetsRequest } from '../src/shared/digital-assets';
export { buildDigitalAssetsExtrinsic } from '../src/background/digital-assets';
export { encodeAddress } from '../src/lib/mfc-address.js';
export { parseSignatureRequest, signatureRemark, signatureRemarkArg, SIGNATURE_CERTIFICATE_FEE } from '../src/shared/dapp';
