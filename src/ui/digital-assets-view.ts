import type { DigitalAssetEntry } from '../shared/digital-asset-list';
import { WALLET_NETWORK } from '../shared/network';

/** Digital Assets exist only on the Main Net. */
export function hasDigitalAssetsView(network = WALLET_NETWORK): boolean {
  return network === 'mainnet';
}

/** The Android app cannot create them; in Chrome the page mf.life/tokens does. */
export function createNote(android = Boolean(globalThis.MFCoinAndroid)): string {
  return android
    ? 'New Digital Assets are created on a computer: mf.life/tokens in Chrome. Here you can only view them.'
    : 'New Digital Assets are created at mf.life/tokens. Here you can only view them.';
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const two = (value: number) => String(value).padStart(2, '0');

/** «28 Dec 2026» or «28 Dec 2026, 17:40», in the time zone of the device. */
export function assetDate(timestamp: number | null, time = false): string {
  if (timestamp === null) return '—';
  const date = new Date(timestamp);
  return `${date.getDate()} ${MONTHS[date.getMonth()]} ${date.getFullYear()}${time ? `, ${two(date.getHours())}:${two(date.getMinutes())}` : ''}`;
}

export function quantityText(quantity: number | null): string {
  return quantity === null ? '—' : quantity.toLocaleString('en-US');
}

export function assetTitle(asset: DigitalAssetEntry): string {
  return asset.name || 'Digital asset';
}

export function imageNote(asset: DigitalAssetEntry, failed = false): string {
  if (asset.state === 'hidden') return 'Image is hidden';
  if (asset.state === 'pending') return 'Image is being loaded';
  if (asset.state === 'invalid' || failed) return 'Image is unavailable';
  return 'No image preview';
}

export function assetSummary(asset: DigitalAssetEntry): string {
  if (asset.state !== 'ok') return imageNote(asset);
  return `${asset.quantity === null ? '' : `Quantity ${quantityText(asset.quantity)} · `}${asset.license}`;
}

export function shortId(value: string, head: number, tail: number): string {
  return `${value.slice(0, head)}…${value.slice(-tail)}`;
}
