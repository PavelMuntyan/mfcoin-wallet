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
}

interface NativeResult {
  ok: boolean;
  password?: string;
  error?: string;
}

interface PendingRequest {
  resolve: (password: string) => void;
  reject: (error: Error) => void;
}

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
  try {
    const result = JSON.parse(payload) as NativeResult;
    if (!result.ok) throw new Error(result.error || 'Biometric authentication failed');
    request.resolve(result.password || '');
  } catch (error) {
    request.reject(error instanceof Error ? error : new Error('Biometric authentication failed'));
  }
};

function nativeBridge(): NativeBiometricBridge {
  if (!globalThis.MFCoinBiometric) throw new Error('Биометрическая разблокировка доступна только в Android-кошельке');
  return globalThis.MFCoinBiometric;
}

function invoke(start: (callbackId: string) => void): Promise<string> {
  return new Promise((resolve, reject) => {
    nextRequestId += 1;
    const callbackId = `bio-${Date.now().toString(36)}-${nextRequestId.toString(36)}`;
    pending.set(callbackId, { resolve, reject });
    try {
      start(callbackId);
    } catch (error) {
      pending.delete(callbackId);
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

export async function enableBiometric(password: string): Promise<void> {
  if (globalThis.MFCoinBiometric) {
    await invoke((callbackId) => nativeBridge().enable(password, callbackId));
    return;
  }
  await enableWebAuthn(password);
}

export async function requestBiometricUnlock(): Promise<string> {
  if (globalThis.MFCoinBiometric) {
    const password = await invoke((callbackId) => nativeBridge().unlock(callbackId));
    if (!password) throw new Error('Биометрическая разблокировка не вернула данные');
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
