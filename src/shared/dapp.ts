import type { AssetOperationInput, AssetPreview } from './chain';
import type { PublicAccount } from './accounts';

export type DappMethod = 'mfc_getNetwork' | 'mfc_requestAccounts' | 'mfc_getAccounts' | 'mfc_disconnect' | 'mfc_previewTokenOperation' | 'mfc_submitTokenOperation' | 'mfc_submitTokenMetadata';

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
  kind: 'connect' | 'sign';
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
