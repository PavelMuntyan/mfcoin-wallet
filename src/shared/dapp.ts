import type { AssetOperationInput, AssetPreview } from './chain';
import type { PublicAccount } from './accounts';

export type DappMethod = 'mfc_getNetwork' | 'mfc_requestAccounts' | 'mfc_getAccounts' | 'mfc_disconnect' | 'mfc_previewTokenOperation' | 'mfc_submitTokenOperation' | 'mfc_submitTokenMetadata' | 'mfc_proveAccounts';

/** What `mfc_proveAccounts` takes from the site: only identifiers; the wallet writes the signed text itself. */
export interface AccountProofRequest {
  profile: string;
  challenge: string;
}

export interface AccountProof {
  address: string;
  accountId: string;
  signature: string;
}

export const PROOF_PROFILE_PATTERN = /^[A-Za-z0-9-]{1,64}$/;
export const PROOF_CHALLENGE_PATTERN = /^[A-Za-z0-9_.-]{16,256}$/;

/**
 * The exact text a wallet signs (wrapped in <Bytes>…</Bytes>, so it can never be a transaction) to show that
 * it holds the key of `address`. mf-life rebuilds the same text to verify it; keep both in step.
 */
export function accountProofMessage(origin: string, network: string, request: AccountProofRequest, address: string): string {
  return ['MFCoin account proof', `Site: ${origin}`, `Network: ${network}`, `Profile: ${request.profile}`, `Address: ${address}`, `Challenge: ${request.challenge}`].join('\n');
}

export interface DappRequest {
  origin: string;
  method: DappMethod;
  params?: unknown;
}

export interface DappPermission {
  origin: string;
  accountId: string;
  network: string;
  createdAt: number;
}

export interface PendingDappRequest {
  id: string;
  kind: 'connect' | 'sign' | 'prove';
  proof?: AccountProofRequest;
  accounts?: PublicAccount[];
  origin: string;
  account: PublicAccount;
  input?: AssetOperationInput;
  metadataId?: string;
  preview?: AssetPreview;
  resolve?: (value: unknown) => void;
  reject?: (error: Error) => void;
}

export type DappUiRequest =
  | { type: 'dapp.getPending'; request: { id: string } }
  | { type: 'dapp.resolve'; request: { id: string; approved: boolean; accountId?: string } };

export type DappResponse<T> = { ok: true; data: T } | { ok: false; error: string };
