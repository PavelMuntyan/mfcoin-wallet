import type { AssetOperationInput, AssetPreview } from './chain';
import type { PublicAccount } from './accounts';
import type { DigitalAssetsPreview, DigitalAssetsRequest } from './digital-assets';
import { cleanText } from './text';

export type DappMethod = 'mfc_getNetwork' | 'mfc_requestAccounts' | 'mfc_getAccounts' | 'mfc_disconnect' | 'mfc_previewTokenOperation' | 'mfc_submitTokenOperation' | 'mfc_submitTokenMetadata' | 'mfc_proveAccounts' | 'mfc_requestSignatureCertificate' | 'mfc_signDocument' | 'mfc_previewDigitalAssets' | 'mfc_submitDigitalAssets';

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

/**
 * MF Life digital signature (MFSIG-1, mf-life docs/DIGITAL-SIGNATURE.md). The site passes only identifiers and a
 * document hash; the wallet writes the on-chain remark itself, so a site can never make it sign other data.
 * Certificate request: utility.batchAll([system.remarkWithEvent("MFSIG1:CERT:<uuid>"), transferKeepAlive(treasury,
 * 0.01 MFC)]). Document signature: system.remarkWithEvent("MFSIG1:DOC:<uuid>:<sha256 of the original file>").
 */
export type SignatureKind = 'certificate' | 'document';

export interface SignatureRequest {
  kind: SignatureKind;
  /** The account that requests the certificate or holds it; must be a signing account of this wallet. */
  address: string;
  /** Certificate UUID (v4, lowercase), created by MF Life. */
  certificate: string;
  /** Only for documents: lowercase hex SHA-256 of the original file, computed in the browser. */
  sha256?: string;
  /** Only for documents: file name shown in the confirmation; never written on chain. */
  fileName?: string;
}

export interface SignaturePreview {
  remark: string;
  fee: string;
  certificateFee: string;
  treasury?: string;
  nativeTotal: string;
  remaining: string;
}

export interface SignatureResult {
  kind: SignatureKind;
  certificate: string;
  remark: string;
  extrinsicHash: string;
  blockHash: string | null;
  blockNumber?: number;
  status: 'finalized' | 'failed' | 'pending' | 'dropped';
  fee: string;
  error?: string;
}

export const SIGNATURE_UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export const SIGNATURE_SHA256_PATTERN = /^[0-9a-f]{64}$/;
/** 0.01 MFC (12 decimals) to the Treasury with every certificate request (owner decision 2026-12-16). */
export const SIGNATURE_CERTIFICATE_FEE = 10_000_000_000n;

export function signatureRemark(request: Pick<SignatureRequest, 'kind' | 'certificate' | 'sha256'>): string {
  if (!SIGNATURE_UUID_PATTERN.test(request.certificate)) throw new Error('Invalid certificate identifier');
  if (request.kind === 'certificate') return `MFSIG1:CERT:${request.certificate}`;
  if (request.kind !== 'document' || !SIGNATURE_SHA256_PATTERN.test(request.sha256 || '')) throw new Error('Invalid document hash');
  return `MFSIG1:DOC:${request.certificate}:${request.sha256}`;
}

/**
 * The remark as the `Bytes` argument of system.remarkWithEvent: 0x-hex of its UTF-8 bytes. A bare Uint8Array must
 * not be passed: polkadot.js reads it as SCALE-encoded Bytes with a length prefix ("MF" became a length of 4500).
 */
export function signatureRemarkArg(remark: string): string {
  return `0x${Array.from(new TextEncoder().encode(remark), (byte) => byte.toString(16).padStart(2, '0')).join('')}`;
}

/** Checks what a site sent; keeps a short, printable file name for display only. */
export function parseSignatureRequest(kind: SignatureKind, params: unknown): SignatureRequest {
  const value = (params || {}) as Partial<SignatureRequest>;
  if (typeof value.address !== 'string' || value.address.length > 128) throw new Error('Invalid account address');
  if (typeof value.certificate !== 'string' || !SIGNATURE_UUID_PATTERN.test(value.certificate)) throw new Error('Invalid certificate identifier');
  if (kind === 'certificate') return { kind, address: value.address, certificate: value.certificate };
  if (typeof value.sha256 !== 'string' || !SIGNATURE_SHA256_PATTERN.test(value.sha256)) throw new Error('Invalid document hash');
  const fileName = typeof value.fileName === 'string' ? cleanText(value.fileName).slice(0, 160).trim() : '';
  return { kind, address: value.address, certificate: value.certificate, sha256: value.sha256, fileName: fileName || 'Unnamed file' };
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
  kind: 'connect' | 'sign' | 'prove' | 'signature' | 'digital';
  signature?: SignatureRequest;
  signaturePreview?: SignaturePreview;
  digitalAssets?: DigitalAssetsRequest;
  digitalAssetsPreview?: DigitalAssetsPreview;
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

/** The site the user connected, for the wallet's own Settings. */
export interface ConnectedSite {
  origin: string;
  accountName: string;
}

export type DappUiRequest =
  | { type: 'dapp.getSite'; request: Record<string, never> }
  | { type: 'dapp.disconnect'; request: { origin: string } }
  | { type: 'dapp.getPending'; request: { id: string } }
  | { type: 'dapp.resolve'; request: { id: string; approved: boolean; accountId?: string; accountIds?: string[]; password?: string } };

export type DappResponse<T> = { ok: true; data: T } | { ok: false; error: string };
