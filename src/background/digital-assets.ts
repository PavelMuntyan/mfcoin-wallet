import type { ApiPromise } from '@polkadot/api';
import type { RuntimeDispatchInfo } from '@polkadot/types/interfaces';
import { signatureRemarkArg } from '../shared/dapp';
import { digitalAssetRemark, type DigitalAssetsPreview, type DigitalAssetsRequest, type DigitalAssetsResult } from '../shared/digital-assets';
import { WALLET_NETWORK } from '../shared/network';
import { getAccountById } from './accounts';
import { getApi, getBalance } from './chain';
import { signAndFinalize, signatureAccount } from './signature';
import { acquireAccountLock, hasPendingTransaction } from './transaction-lock';

// Digital Assets records (MFC-CONTENT-1). The wallet builds every remark from a validated CID and hash; nothing
// else can be signed through this request.

export function assertDigitalAssetsNetwork(): void {
  if (WALLET_NETWORK !== 'mainnet') throw new Error('Digital Assets are recorded on the Main Net only; use the Main Net wallet');
}

/** One remark for one asset, one all-or-nothing batch for several. */
export function buildDigitalAssetsExtrinsic(api: Pick<ApiPromise, 'tx'>, request: DigitalAssetsRequest) {
  const remarkWithEvent = (api.tx.system as any)?.remarkWithEvent;
  if (!remarkWithEvent) throw new Error('This runtime has no system.remarkWithEvent');
  const calls = request.assets.map((asset) => remarkWithEvent(signatureRemarkArg(digitalAssetRemark(asset))));
  if (!calls.length) throw new Error('There is nothing to record');
  if (calls.length === 1) return calls[0];
  const batchAll = (api.tx as any).utility?.batchAll;
  if (!batchAll) throw new Error('Several assets in one transaction need runtime 125 or later (pallet Utility)');
  return batchAll(calls);
}

export async function previewDigitalAssets(request: DigitalAssetsRequest): Promise<DigitalAssetsPreview> {
  assertDigitalAssetsNetwork();
  const account = await signatureAccount(request.address);
  const extrinsic = buildDigitalAssetsExtrinsic(await getApi(), request);
  const info = await extrinsic.paymentInfo(account.accountId) as RuntimeDispatchInfo;
  const fee = BigInt(info.partialFee.toString());
  const balance = await getBalance(account.accountId);
  const remaining = BigInt(balance.free) - fee;
  if (remaining < BigInt(balance.existentialDeposit)) throw new Error('Insufficient MFC for the fee and the existential deposit');
  return { fee: fee.toString(), remaining: remaining.toString(), count: request.assets.length };
}

export async function submitDigitalAssets(request: DigitalAssetsRequest, maxFee: string): Promise<DigitalAssetsResult> {
  if (!/^\d+$/.test(maxFee)) throw new Error('A valid maximum fee is required');
  const account = await signatureAccount(request.address);
  const release = acquireAccountLock(account.id);
  try {
    if (!(await getAccountById(account.id))) throw new Error('Account not found');
    if (await hasPendingTransaction(account.id, account.accountId)) throw new Error('A transaction is already pending for this account');
    const { fee } = await previewDigitalAssets(request);
    if (BigInt(fee) > BigInt(maxFee)) throw new Error('Fee increased after preview; review the new fee before signing');
    const api = await getApi();
    const outcome = await signAndFinalize(api, account, buildDigitalAssetsExtrinsic(api, request), { recipient: null, amount: fee, fee, kind: 'withdraw', request: 'digital' });
    // The result is already known here: a failed lookup of the block number must not hide it from the site.
    const blockNumber = outcome.blockHash
      ? await api.rpc.chain.getHeader(outcome.blockHash).then((header) => header.number.toNumber()).catch(() => undefined)
      : undefined;
    return { ...outcome, blockNumber, fee };
  } finally {
    release();
  }
}
