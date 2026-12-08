// @polkadot/api options for MFChain. Keep in sync with mf-life packages/mfc20/chain-options.js.
//
// Stage 11.3 adds the transaction extension `CheckPqcSignature` (hybrid post-quantum accounts):
// every signed extrinsic carries `Option<PqcSignature>`. Without this registration polkadot.js
// treats the extension as empty and builds extrinsics the runtime cannot decode (RPC 1002).
// On a runtime without the extension it has no effect, so the wallet works before and after the
// upgrade. This wallet's accounts are legacy and always send `None` (one 0x00 byte).
import type { ApiOptions } from '@polkadot/api/types';

export const MFC_API_OPTIONS: Pick<ApiOptions, 'types' | 'signedExtensions'> = {
  types: {
    PqcSignatureEnc: { _enum: { MlDsa65: 'Bytes' } },
  },
  signedExtensions: {
    CheckPqcSignature: {
      extrinsic: { pqcSignature: 'Option<PqcSignatureEnc>' },
      payload: {},
    },
  },
};
