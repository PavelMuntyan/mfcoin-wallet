import { useEffect, useRef } from 'react';
import { createSystemBack } from '../web/system-back';

let back: ReturnType<typeof createSystemBack> | undefined;

/** Only the Android app has a system Back button; elsewhere the history of the page is left alone. */
export function startSystemBack() {
  return back ??= globalThis.MFCoinAndroid ? createSystemBack(window) : undefined;
}

export function useSystemBack(open: boolean, onBack: () => boolean | void): void {
  const latest = useRef(onBack);
  latest.current = onBack;
  useEffect(() => open ? startSystemBack()?.opened(() => latest.current()) : undefined, [open]);
}
