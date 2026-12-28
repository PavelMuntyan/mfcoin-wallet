import { cleanText } from './text';
import { DIGITAL_ASSET_NAME_MAX, isContentCid, isMetadataCid } from './digital-assets';

/**
 * Digital Assets recorded by one account, as the Explorer lists them (read only). Everything in the answer is treated
 * as untrusted: a field of another type, length or form refuses the whole page, and nothing is guessed.
 */
export const DIGITAL_ASSET_PAGE = 20;
/** Previews come only from here; the web build allows exactly this path in img-src (scripts/build.mjs). */
export const PREVIEW_BASE = 'https://ipfs.mf.life/da/preview/';

export interface DigitalAssetEntry {
  id: string;
  /** hidden: withheld by moderation; pending: the Explorer has not read the metadata yet; invalid: it could not be used. */
  state: 'ok' | 'hidden' | 'pending' | 'invalid';
  name: string;
  description: string;
  attributes: { name: string; value: string }[];
  quantity: number | null;
  license: string;
  contentCid: string | null;
  metadataCid: string;
  contentSha256: string;
  previewUrl: string | null;
  blockNumber: number;
  /** Milliseconds; null when the block has no time. */
  timestamp: number | null;
}

export interface DigitalAssetPage {
  assets: DigitalAssetEntry[];
  nextCursor: string | null;
}

/** `unavailable`: this Explorer has no such list yet. */
export type DigitalAssetList = { status: 'ok'; page: DigitalAssetPage } | { status: 'unavailable' };

const LICENSE_LABELS: Record<string, string> = { 'CC-BY-4.0': 'CC BY 4.0', 'CC-BY-SA-4.0': 'CC BY-SA 4.0', 'CC0-1.0': 'CC0 1.0' };
const INT_MAX = 2_147_483_647;

function fail(what: string): never {
  throw new Error(`Invalid Digital Assets answer: ${what}`);
}

function record(value: unknown, what: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return fail(what);
  return value as Record<string, unknown>;
}

/** `maximum` counts characters (code points), as the metadata standard does. */
function text(value: unknown, maximum: number, what: string): string {
  if (typeof value !== 'string' || value.length > maximum * 2 || [...value].length > maximum) return fail(what);
  return value;
}

function integer(value: unknown, minimum: number, maximum: number, what: string): number {
  if (!Number.isSafeInteger(value) || (value as number) < minimum || (value as number) > maximum) return fail(what);
  return value as number;
}

function matching(value: unknown, pattern: RegExp, what: string): string {
  if (typeof value !== 'string' || !pattern.test(value)) return fail(what);
  return value;
}

/** Line breaks of a description stay, at most one empty line in a row; everything invisible goes. */
function paragraphs(value: string): string {
  return value.split(/\r\n?|\n/).map(cleanText).join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

function licenseLabel(value: unknown): string {
  const license = record(value, 'license');
  if (license.type === 'commercial') return 'Commercial licence';
  if (license.type === 'all-rights-reserved') return 'All rights reserved';
  if (license.type !== 'spdx') return fail('license');
  const id = matching(license.id, /^[A-Za-z0-9][A-Za-z0-9.+-]{0,63}$/, 'license');
  return Object.prototype.hasOwnProperty.call(LICENSE_LABELS, id) ? LICENSE_LABELS[id]! : id;
}

const CURSOR = /^\d{1,10}-\d{1,10}-\d{1,10}$/;

export function isDigitalAssetCursor(value: unknown): value is string {
  return typeof value === 'string' && CURSOR.test(value) && value.split('-').every((part) => Number(part) <= INT_MAX);
}

/** True when `place` is further back in the chain than `other`. */
function isOlder(place: number[], other: number[]): boolean {
  for (let index = 0; index < place.length; index++) {
    if (place[index] !== other[index]) return place[index]! < other[index]!;
  }
  return false;
}

function parseAsset(value: unknown, address: string): DigitalAssetEntry {
  const asset = record(value, 'asset');
  if (asset.author !== address) fail('author');
  const entry: DigitalAssetEntry = {
    id: matching(asset.id, /^[1-9]\d{0,18}$/, 'id'),
    state: 'hidden',
    name: '',
    description: '',
    attributes: [],
    quantity: null,
    license: '',
    contentCid: null,
    metadataCid: isMetadataCid(asset.metadataCid) ? asset.metadataCid : fail('metadata CID'),
    contentSha256: matching(asset.contentSha256, /^[0-9a-f]{64}$/, 'content hash'),
    previewUrl: null,
    blockNumber: integer(asset.blockNumber, 0, INT_MAX, 'block'),
    timestamp: null
  };
  if (asset.timestamp !== null) {
    entry.timestamp = Date.parse(matching(asset.timestamp, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d{1,6})?Z$/, 'time'));
    if (!Number.isFinite(entry.timestamp)) fail('time');
  }
  const state = asset.state === 'ok' || asset.state === 'pending' || asset.state === 'invalid' ? asset.state : fail('state');
  // Withheld by moderation: whatever else the answer carries is not even read.
  if (integer(asset.ban, 0, 32_767, 'ban') !== 0) return entry;
  entry.state = state;
  if (state !== 'ok') return entry;

  entry.name = cleanText(text(asset.name, DIGITAL_ASSET_NAME_MAX, 'name'));
  entry.description = asset.description === null ? '' : paragraphs(text(asset.description, 5_000, 'description'));
  if (!Array.isArray(asset.attributes) || asset.attributes.length > 64) return fail('attributes');
  entry.attributes = asset.attributes.map((item: unknown) => {
    const { trait_type: name, value: shown } = record(item, 'attribute');
    return { name: cleanText(text(name, 64, 'attribute')), value: cleanText(text(shown, 256, 'attribute')) };
  });
  entry.quantity = asset.quantity === null ? null : integer(asset.quantity, 1, Number.MAX_SAFE_INTEGER, 'quantity');
  entry.license = licenseLabel(asset.license);
  entry.contentCid = isContentCid(asset.contentCid) ? asset.contentCid : fail('content CID');
  if (asset.previewUrl !== null) {
    if (asset.previewUrl !== `${PREVIEW_BASE}${entry.contentCid}.webp`) fail('preview address');
    entry.previewUrl = asset.previewUrl as string;
  }
  return entry;
}

/** One page for `address`, strictly newest first and strictly after `cursor`, so pages cannot repeat or loop. */
export function parseDigitalAssetPage(value: unknown, address: string, cursor?: string): DigitalAssetPage {
  const page = record(value, 'page');
  if (page.address !== address) fail('address');
  if (!Array.isArray(page.digitalAssets) || page.digitalAssets.length > DIGITAL_ASSET_PAGE) return fail('list');
  let previous = cursor ? cursor.split('-').map(Number) : [Infinity, 0, 0];
  const ids = new Set<string>();
  const assets = page.digitalAssets.map((item: unknown) => {
    const entry = parseAsset(item, address);
    const { extrinsicIndex, position } = item as Record<string, unknown>;
    const place = [entry.blockNumber, integer(extrinsicIndex, 0, INT_MAX, 'extrinsic'), integer(position, 0, INT_MAX, 'position')];
    if (!isOlder(place, previous) || ids.has(entry.id)) fail('order');
    previous = place;
    ids.add(entry.id);
    return entry;
  });
  if (page.nextCursor !== null && (!assets.length || page.nextCursor !== previous.join('-'))) fail('cursor');
  return { assets, nextCursor: page.nextCursor as string | null };
}
