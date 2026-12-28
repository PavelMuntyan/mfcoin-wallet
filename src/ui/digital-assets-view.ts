import type { DigitalAssetEntry } from '../shared/digital-asset-list';
import { WALLET_NETWORK } from '../shared/network';
import type { AndroidShellBridge } from '../web/android-shell';

/** The section exists only in the Android app, and Digital Assets only on the Main Net. */
export function hasDigitalAssetsView(shell: AndroidShellBridge | undefined = globalThis.MFCoinAndroid, network = WALLET_NETWORK): boolean {
  return Boolean(shell) && network === 'mainnet';
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const two = (value: number) => String(value).padStart(2, '0');

/** «28 Dec 2026» or «28 Dec 2026, 17:40», in the time zone of the phone. */
export function assetDate(timestamp: number | null, time = false): string {
  if (timestamp === null) return '—';
  const date = new Date(timestamp);
  return `${date.getDate()} ${MONTHS[date.getMonth()]} ${date.getFullYear()}${time ? `, ${two(date.getHours())}:${two(date.getMinutes())}` : ''}`;
}

export function tokenCount(quantity: number | null): string {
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
  return `${asset.quantity === null ? '' : `${tokenCount(asset.quantity)} ${asset.quantity === 1 ? 'token' : 'tokens'} · `}${asset.license}`;
}

export function shortId(value: string, head: number, tail: number): string {
  return `${value.slice(0, head)}…${value.slice(-tail)}`;
}
