// The web build caches its shell in a service worker. The Android app loads the same files
// from the APK through WebViewAssetLoader: a worker there could only serve an older copy after
// an update, so on Android none is registered and any earlier registration is removed.
export const ANDROID_WALLET_HOST = 'appassets.androidplatform.net';

interface LocationLike { protocol: string; hostname: string }
interface RegistrationLike { unregister(): Promise<boolean> }
interface ServiceWorkerContainerLike {
  register(url: string): Promise<unknown>;
  getRegistrations(): Promise<readonly RegistrationLike[]>;
}
interface CacheStorageLike { keys(): Promise<string[]>; delete(name: string): Promise<boolean> }

export function isAndroidWallet(location: LocationLike): boolean {
  return location.hostname === ANDROID_WALLET_HOST;
}

export async function manageServiceWorker(
  location: LocationLike,
  container: ServiceWorkerContainerLike | undefined,
  caches?: CacheStorageLike
): Promise<'registered' | 'removed' | 'skipped'> {
  if (!container || !/^https?:$/.test(location.protocol)) return 'skipped';
  if (!isAndroidWallet(location)) {
    await container.register('./service-worker.js').catch(() => undefined);
    return 'registered';
  }
  const registrations = await container.getRegistrations().catch(() => [] as readonly RegistrationLike[]);
  await Promise.all(registrations.map(registration => registration.unregister().catch(() => false)));
  if (caches) {
    const names = await caches.keys().catch(() => [] as string[]);
    await Promise.all(names.filter(name => name.startsWith('mfcoin-wallet-')).map(name => caches.delete(name).catch(() => false)));
  }
  return 'removed';
}
