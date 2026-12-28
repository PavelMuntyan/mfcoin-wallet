import { base32nopad } from '@scure/base';
import { cleanText } from './text';

/**
 * Digital Assets (MFC-CONTENT-1 in the mf-life repository, docs/CONTENT-STANDARD.md). The site passes only the CID of
 * each metadata document, the SHA-256 of its content file and a name to show; the wallet writes the on-chain remarks
 * itself, so a site can never make it sign other data. One asset: system.remarkWithEvent("MFCONT1:REC:<metadata
 * CID>:<content SHA-256>"); several: utility.batchAll of one such remark per asset, in the order given.
 */
export const DIGITAL_ASSETS_MAX = 20;
/** As in the metadata schema: `name` has at most 200 characters (Unicode code points). */
export const DIGITAL_ASSET_NAME_MAX = 200;

export interface DigitalAsset {
  /** CIDv1, base32, raw codec, sha2-256: the CID of the metadata document. */
  metadataCid: string;
  /** Lowercase hex SHA-256 of the content file. */
  contentSha256: string;
  /** What the site calls the asset; shown in the confirmation only, never written on chain. */
  name: string;
}

export interface DigitalAssetsRequest {
  /** The account connected to the site; it signs and pays the network fee. */
  address: string;
  assets: DigitalAsset[];
}

export interface DigitalAssetsPreview {
  /** Base units (12 decimals). */
  fee: string;
  remaining: string;
  count: number;
}

export interface DigitalAssetsResult {
  status: 'finalized' | 'pending' | 'failed' | 'dropped';
  extrinsicHash: string;
  blockHash: string | null;
  blockNumber?: number;
  fee: string;
  error?: string;
}

const SHA256_PATTERN = /^[0-9a-f]{64}$/;
/** CIDv1 (0x01), raw (0x55), sha2-256 (0x12), 32 bytes (0x20). */
const CID_HEADER = [0x01, 0x55, 0x12, 0x20];
/** The same with dag-pb (0x70): how IPFS names a file stored in several blocks. */
const CID_HEADER_DAG = [0x01, 0x70, 0x12, 0x20];

function isCid(value: unknown, headers: number[][]): value is string {
  if (typeof value !== 'string' || !/^b[a-z2-7]{58}$/.test(value)) return false;
  const text = value.slice(1).toUpperCase();
  try {
    const bytes = base32nopad.decode(text);
    return bytes.length === 36 && headers.some((header) => header.every((byte, index) => bytes[index] === byte)) && base32nopad.encode(bytes) === text;
  } catch {
    return false;
  }
}

/** True only for the one canonical text of a raw sha2-256 CIDv1. */
export function isMetadataCid(value: unknown): value is string {
  return isCid(value, [CID_HEADER]);
}

/** A content file: raw, or dag-pb when it is large. */
export function isContentCid(value: unknown): value is string {
  return isCid(value, [CID_HEADER, CID_HEADER_DAG]);
}

export function digitalAssetRemark(asset: Pick<DigitalAsset, 'metadataCid' | 'contentSha256'>): string {
  if (!isMetadataCid(asset.metadataCid)) throw new Error('Invalid metadata CID');
  if (typeof asset.contentSha256 !== 'string' || !SHA256_PATTERN.test(asset.contentSha256)) throw new Error('Invalid content hash');
  return `MFCONT1:REC:${asset.metadataCid}:${asset.contentSha256}`;
}

function onlyFields(value: unknown, fields: string[], what: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`Invalid ${what}`);
  if (Object.keys(value).some((key) => !fields.includes(key))) throw new Error(`Unknown field in ${what}`);
  return value as Record<string, unknown>;
}

/** Checks what a site sent. Anything unexpected refuses the whole request; nothing is guessed or left out. */
export function parseDigitalAssetsRequest(params: unknown): DigitalAssetsRequest {
  const { address, assets } = onlyFields(params, ['address', 'assets'], 'Digital Assets request');
  if (typeof address !== 'string' || !address || address.length > 128) throw new Error('Invalid account address');
  if (!Array.isArray(assets) || assets.length < 1 || assets.length > DIGITAL_ASSETS_MAX) throw new Error(`A request must have 1 to ${DIGITAL_ASSETS_MAX} assets`);
  const seen = new Set<string>();
  const checked = Array.from(assets, (item: unknown, index): DigitalAsset => {
    const where = `Asset ${index + 1}: `;
    const { metadataCid, contentSha256, name } = onlyFields(item, ['metadataCid', 'contentSha256', 'name'], `asset ${index + 1}`);
    if (!isMetadataCid(metadataCid)) throw new Error(`${where}Invalid metadata CID`);
    if (typeof contentSha256 !== 'string' || !SHA256_PATTERN.test(contentSha256)) throw new Error(`${where}Invalid content hash`);
    if (typeof name !== 'string' || name.length > DIGITAL_ASSET_NAME_MAX * 2 || [...name].length > DIGITAL_ASSET_NAME_MAX) throw new Error(`${where}Invalid name`);
    const shown = cleanText(name);
    if (!shown) throw new Error(`${where}Invalid name`);
    const pair = `${metadataCid}:${contentSha256}`;
    if (seen.has(pair)) throw new Error(`${where}The same asset is listed twice`);
    seen.add(pair);
    return { metadataCid, contentSha256, name: shown };
  });
  return { address, assets: checked };
}
