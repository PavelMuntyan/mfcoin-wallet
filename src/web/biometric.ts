import { disableWebAuthn, enableWebAuthn, getWebAuthnStatus, unlockWebAuthn } from './webauthn';

export interface BiometricStatus {
  supported: boolean;
  available: boolean;
  enabled: boolean;
  sessionReady?: boolean;
  mode?: 'prf' | 'assertion' | 'none';
}

interface NativeBiometricBridge {
  getStatus(): string;
  enable(password: string, callbackId: string): void;
  unlock(callbackId: string): void;
  disable(): void;
  cancel?(): void;
}

interface NativeResult {
  ok: boolean;
  password?: string;
  error?: string;
}

interface PendingRequest {
  resolve: (password: string) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

// If the system prompt goes away without an answer (the app was backgrounded, the activity
// was replaced), the request must not wait forever: the buttons would stay disabled.
export const BIOMETRIC_PROMPT_TIMEOUT_MS = 120_000;

declare global {
  var MFCoinBiometric: NativeBiometricBridge | undefined;
  var MFCoinBiometricCallback: (callbackId: string, payload: string) => void;
}

const pending = new Map<string, PendingRequest>();
let nextRequestId = 0;

globalThis.MFCoinBiometricCallback = (callbackId, payload) => {
  const request = pending.get(callbackId);
  if (!request) return;
  pending.delete(callbackId);
  clearTimeout(request.timer);
  try {
    const result = JSON.parse(payload) as NativeResult;
    if (!result.ok) throw new Error(result.error || 'Biometric authentication failed');
    request.resolve(result.password || '');
  } catch (error) {
    request.reject(error instanceof Error ? error : new Error('Biometric authentication failed'));
  }
};

function nativeBridge(): NativeBiometricBridge {
  if (!globalThis.MFCoinBiometric) throw new Error('Biometric unlock is available only in the Android wallet');
  return globalThis.MFCoinBiometric;
}

function invoke(start: (callbackId: string) => void, timeoutMs = BIOMETRIC_PROMPT_TIMEOUT_MS): Promise<string> {
  return new Promise((resolve, reject) => {
    nextRequestId += 1;
    const callbackId = `bio-${Date.now().toString(36)}-${nextRequestId.toString(36)}`;
    const timer = setTimeout(() => {
      if (!pending.delete(callbackId)) return;
      try { globalThis.MFCoinBiometric?.cancel?.(); } catch { /* the prompt is already gone */ }
      reject(new Error('Biometric authentication timed out. Use your wallet password'));
    }, timeoutMs);
    pending.set(callbackId, { resolve, reject, timer });
    try {
      start(callbackId);
    } catch (error) {
      pending.delete(callbackId);
      clearTimeout(timer);
      reject(error instanceof Error ? error : new Error('Biometric authentication failed'));
    }
  });
}

export async function getBiometricStatus(): Promise<BiometricStatus> {
  if (!globalThis.MFCoinBiometric) return getWebAuthnStatus();
  try {
    const status = JSON.parse(nativeBridge().getStatus()) as Partial<BiometricStatus>;
    return { supported: true, available: status.available === true, enabled: status.enabled === true };
  } catch {
    return { supported: true, available: false, enabled: false };
  }
}

export async function enableBiometric(password: string, timeoutMs = BIOMETRIC_PROMPT_TIMEOUT_MS): Promise<void> {
  if (globalThis.MFCoinBiometric) {
    await invoke((callbackId) => nativeBridge().enable(password, callbackId), timeoutMs);
    return;
  }
  await enableWebAuthn(password);
}

export async function requestBiometricUnlock(timeoutMs = BIOMETRIC_PROMPT_TIMEOUT_MS): Promise<string> {
  if (globalThis.MFCoinBiometric) {
    const password = await invoke((callbackId) => nativeBridge().unlock(callbackId), timeoutMs);
    if (!password) throw new Error('Biometric unlock did not return a credential');
    return password;
  }
  return unlockWebAuthn();
}

export function disableBiometric(): void {
  if (globalThis.MFCoinBiometric) {
    nativeBridge().disable();
    return;
  }
  void disableWebAuthn();
}
