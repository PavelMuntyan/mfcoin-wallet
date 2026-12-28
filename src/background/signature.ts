import Keyring from '@polkadot/keyring';
import type { ApiPromise } from '@polkadot/api';
import type { RuntimeDispatchInfo } from '@polkadot/types/interfaces';
import { u8aToHex } from '@polkadot/util';
import { waitReady } from '@polkadot/wasm-crypto';
import type { HistoryEntry, RefusedCheck } from '../shared/chain';
import { SIGNATURE_CERTIFICATE_FEE, signatureRemark, signatureRemarkArg, type SignaturePreview, type SignatureRequest, type SignatureResult } from '../shared/dapp';
import { assertWalletNetwork, TREASURY_ACCOUNT } from '../shared/network';
import { getAccountById, getState } from './accounts';
import { endpointOf, getApi, getBalance, openFreshApi, signingOptions, upsertHistory } from './chain';
import { assertNoAlarm } from './proven';
import { readSecret } from './vault';
import { acquireAccountLock, hasPendingTransaction } from './transaction-lock';
import { submissionFailure, submissionGivenUp } from './submission';
import { lifetime } from './lookup';
import { readFinalBlock, submissionOutcome, type FinalOutcome } from './settlement';

// MF Life digital signature (MFSIG-1). The wallet builds the remark from validated identifiers; nothing else
// can be signed through these requests.
const FINALITY_TIMEOUT_MS = Number(process.env.MFCOIN_FINALITY_TIMEOUT_MS || 90_000);

/** The signing account of this wallet with the given address; watch-only accounts never qualify. */
export async function signatureAccount(address: string) {
  const account = (await getState()).accounts.find(candidate => candidate.address === address);
  if (!account) throw new Error('This wallet has no account with that address');
  if (account.kind === 'watchOnly') throw new Error('A watch-only account cannot sign');
  assertWalletNetwork(account.network);
  return account;
}

async function treasuryAccount(api: ApiPromise): Promise<string> {
  const query = (api.query as any).mfcRewards?.treasuryAccount;
  if (!query) throw new Error('The Treasury account is not available on this network');
  const value = await query();
  const hex = (value?.isSome ? value.unwrap() : value).toHex();
  return assertPinnedTreasury(hex);
}

async function buildExtrinsic(api: ApiPromise, request: SignatureRequest) {
  const remark = signatureRemark(request);
  const remarkCall = (api.tx.system as any).remarkWithEvent?.(signatureRemarkArg(remark));
  if (!remarkCall) throw new Error('This runtime has no system.remarkWithEvent');
  if (request.kind === 'document') return { remark, extrinsic: remarkCall, certificateFee: 0n, treasury: undefined };
  const batchAll = (api.tx as any).utility?.batchAll;
  if (!batchAll) throw new Error('Certificate requests need runtime 125 or later (pallet Utility)');
  const treasury = await treasuryAccount(api);
  const transfer = (api.tx.balances as any).transferKeepAlive(treasury, SIGNATURE_CERTIFICATE_FEE);
  return { remark, extrinsic: batchAll([remarkCall, transfer]), certificateFee: SIGNATURE_CERTIFICATE_FEE, treasury };
}

export async function previewSignature(request: SignatureRequest): Promise<SignaturePreview> {
  const account = await signatureAccount(request.address);
  const api = await getApi();
  const { remark, extrinsic, certificateFee, treasury } = await buildExtrinsic(api, request);
  const info = await extrinsic.paymentInfo(account.accountId) as RuntimeDispatchInfo;
  const fee = BigInt(info.partialFee.toString());
  const balance = await getBalance(account.accountId);
  const nativeTotal = fee + certificateFee;
  const remaining = BigInt(balance.free) - nativeTotal;
  if (remaining < BigInt(balance.existentialDeposit)) throw new Error('Insufficient MFC for the fee, the certificate fee and the existential deposit');
  return { remark, fee: fee.toString(), certificateFee: certificateFee.toString(), treasury, nativeTotal: nativeTotal.toString(), remaining: remaining.toString() };
}

type Outcome = Pick<SignatureResult, 'status' | 'blockHash' | 'error'>;

function outcomeIn(blockHash: string, { status, error }: FinalOutcome): Outcome {
  return { status, blockHash, ...(error ? { error } : {}) };
}

/** How the transaction is listed in the history, which holds the account until it is settled. */
type HistoryView = Pick<HistoryEntry, 'recipient' | 'amount' | 'fee' | 'kind' | 'request'>;

/** Signs one reviewed transaction with the account's key and waits until it is final. Every check comes before this. */
export async function signAndFinalize(api: ApiPromise, account: { id: string; accountId: string }, extrinsic: any, view: HistoryView): Promise<Outcome & { extrinsicHash: string }> {
  await assertNoAlarm();
  const secret = await readSecret(account.id, account.accountId);
  await waitReady();
  const pair = new Keyring({ ss58Format: 42, type: 'sr25519' }).addFromUri(secret);
  if (u8aToHex(pair.publicKey) !== account.accountId) throw new Error('Decrypted key does not match the selected account');
  const signingHash = await api.rpc.chain.getBlockHash();
  const signingNumber = (await api.rpc.chain.getHeader(signingHash)).number.toNumber();
  const signed = await extrinsic.signAsync(pair, signingOptions(api, signingHash));
  const extrinsicHash = signed.hash.toHex() as string;
  const entry: HistoryEntry = { ...view, sender: account.accountId, hash: extrinsicHash, blockHash: null, status: 'pending', timestamp: Date.now(), ...lifetime(signed, signingNumber) };
  await upsertHistory(entry);
  let unreadBlock: string | undefined;
  let refused: RefusedCheck | undefined;
  let outcome = await new Promise<Outcome>(resolve => {
    let unsubscribe: (() => void) | undefined;
    let settled = false;
    const finish = (value: Outcome) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      unsubscribe?.();
      resolve(value);
    };
    const timeout = setTimeout(() => finish({ status: 'pending', blockHash: null }), FINALITY_TIMEOUT_MS);
    void signed.send((submission: any) => {
      if (submission.isError) {
        refused = submissionGivenUp(submission.status.type, endpointOf(api)).refused;
        return finish({ status: 'pending', blockHash: null });
      }
      if (!submission.isFinalized) return;
      const blockHash = submission.status.asFinalized.toHex();
      const result = submissionOutcome(api, submission);
      if (!result) {
        unreadBlock = blockHash;
        return finish({ status: 'pending', blockHash: null });
      }
      finish(outcomeIn(blockHash, result));
    }).then((stop: () => void) => {
      unsubscribe = stop;
      if (settled) stop();
    }).catch((failure: unknown) => {
      const { status, error, refused: refusal } = submissionFailure(failure, endpointOf(api));
      refused = refusal;
      finish({ status, blockHash: null, ...(error ? { error } : {}) });
    });
  });
  if (unreadBlock) {
    const read = await readFinalBlock(openFreshApi, unreadBlock, extrinsicHash).catch(() => undefined);
    if (read) outcome = outcomeIn(read.blockHash, read);
  }
  // Still pending: the entry holds the account and is looked up in the blocks by reconcilePending.
  await upsertHistory({ ...entry, ...outcome, blockHash: outcome.blockHash ?? unreadBlock ?? null, ...(refused && outcome.status === 'pending' ? { refused } : {}) });
  return { ...outcome, extrinsicHash };
}

async function signAndWait(request: SignatureRequest, maxFee: string, reviewedTreasury?: string): Promise<SignatureResult> {
  const account = await signatureAccount(request.address);
  const preview = await previewSignature(request);
  if (BigInt(preview.fee) > BigInt(maxFee)) throw new Error('Fee increased after preview; review the new fee before signing');
  const api = await getApi();
  const { remark, extrinsic, treasury } = await buildExtrinsic(api, request);
  if (remark !== preview.remark) throw new Error('The signed text changed after preview');
  if ((treasury ?? null) !== (reviewedTreasury ?? preview.treasury ?? null)) throw new Error('The Treasury account changed after review; review the request again');
  const outcome = await signAndFinalize(api, account, extrinsic, treasury
    ? { recipient: treasury, amount: preview.certificateFee, fee: preview.fee, request: 'certificate' }
    : { recipient: null, amount: preview.fee, fee: preview.fee, kind: 'withdraw', request: 'document' });
  const blockNumber = outcome.blockHash ? (await api.rpc.chain.getHeader(outcome.blockHash)).number.toNumber() : undefined;
  return { kind: request.kind, certificate: request.certificate, remark, fee: preview.fee, ...outcome, blockNumber };
}

export async function submitSignature(request: SignatureRequest, maxFee: string, reviewedTreasury?: string): Promise<SignatureResult> {
  if (!/^\d+$/.test(maxFee)) throw new Error('A valid maximum fee is required');
  const account = await signatureAccount(request.address);
  const release = acquireAccountLock(account.id);
  try {
    if (!(await getAccountById(account.id))) throw new Error('Account not found');
    if (await hasPendingTransaction(account.id, account.accountId)) throw new Error('A transaction is already pending for this account');
    return await signAndWait(request, maxFee, reviewedTreasury);
  } finally {
    release();
  }
}

export function assertPinnedTreasury(hex: string, pinned: string = TREASURY_ACCOUNT): string {
  const value = hex.toLowerCase();
  if (!/^0x[0-9a-f]{64}$/.test(value) || /^0x0+$/.test(value)) throw new Error('The Treasury account is not set on this network');
  if (pinned && value !== pinned) throw new Error('The node reports a different Treasury account than this wallet release; update the wallet');
  return value;
}
