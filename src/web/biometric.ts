export interface BiometricStatus {
  supported: boolean;
  available: boolean;
  enabled: boolean;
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
  if (!globalThis.MFCoinBiometric) throw new Error('Biometric unlock is available only in the Android wallet');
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
  if (!globalThis.MFCoinBiometric) return { supported: false, available: false, enabled: false };
  try {
    const status = JSON.parse(nativeBridge().getStatus()) as Partial<BiometricStatus>;
    return { supported: true, available: status.available === true, enabled: status.enabled === true };
  } catch {
    return { supported: true, available: false, enabled: false };
  }
}

export async function enableBiometric(password: string): Promise<void> {
  await invoke((callbackId) => nativeBridge().enable(password, callbackId));
}

export async function requestBiometricUnlock(): Promise<string> {
  const password = await invoke((callbackId) => nativeBridge().unlock(callbackId));
  if (!password) throw new Error('Biometric unlock did not return a credential');
  return password;
}

export function disableBiometric(): void {
  nativeBridge().disable();
}
