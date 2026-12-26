import type { NativeClipboard } from '../ui/clipboard';

// window.MFCoinAndroid exists only in the Android app (AndroidShell.java).
export interface AndroidShellBridge extends NativeClipboard { setTheme(theme: string): void }

declare global {
  var MFCoinAndroid: AndroidShellBridge | undefined;
}

// The status and navigation bars follow the wallet theme (light or dark), not the system one.
export function syncSystemBars(theme: 'light' | 'dark', shell: Partial<AndroidShellBridge> | undefined = globalThis.MFCoinAndroid): void {
  if (shell && typeof shell.setTheme === 'function') shell.setTheme(theme);
}
