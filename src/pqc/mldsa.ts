// ML-DSA-65 for the wallet, roadmap stage 11.4. The primitive is fips204 0.5.0, the same crate the
// runtime verifies with, compiled to public/pqc/mldsa65-wallet.wasm (mfcoin-2 pqc-lab/wasm-wallet).
// The secret key never leaves the module: every call passes the 32-byte seed ξ, the module rebuilds
// the key, and `wipe()` zeroes its buffers afterwards. Each operation uses a fresh instance.

export const ML_DSA_65_PUBLIC_KEY_BYTES = 1952;
export const ML_DSA_65_SIGNATURE_BYTES = 3309;
export const WASM_PATH = 'pqc/mldsa65-wallet.wasm';
/** SHA-256 of the module the wallet ships; a different file is refused. */
export const WASM_SHA256 = '70a7129f695e162de7a26fb996bc29501c105e3669506d6ebadd6103de5a7818';

const MSG_MAX = 4096;
const CTX_MAX = 255;

interface Exports {
  memory: WebAssembly.Memory;
  seed_ptr(): number;
  rnd_ptr(): number;
  msg_ptr(): number;
  ctx_ptr(): number;
  pk_ptr(): number;
  sig_ptr(): number;
  keygen(): void;
  sign(msgLen: number, ctxLen: number): number;
  verify(msgLen: number, ctxLen: number): number;
  wipe(): void;
}

type Loader = () => Promise<ArrayBuffer | Uint8Array>;

let loader: Loader = async () => {
  const response = await fetch(chrome.runtime.getURL(WASM_PATH));
  if (!response.ok) throw new Error('Post-quantum module is missing');
  return response.arrayBuffer();
};
let modulePromise: Promise<WebAssembly.Module> | undefined;

/** Tests and the Node devnet harness read the file from disk instead of fetching it. */
export function setWasmLoader(next: Loader): void {
  loader = next;
  modulePromise = undefined;
}

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

async function compiled(): Promise<WebAssembly.Module> {
  if (!modulePromise) {
    modulePromise = (async () => {
      const raw = await loader();
      const bytes = raw instanceof Uint8Array ? raw : new Uint8Array(raw);
      const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
      if (toHex(digest) !== WASM_SHA256) throw new Error('Post-quantum module checksum mismatch');
      return WebAssembly.compile(bytes);
    })().catch((error) => {
      modulePromise = undefined;
      throw error;
    });
  }
  return modulePromise;
}

async function withModule<T>(run: (m: Exports, mem: () => Uint8Array) => T): Promise<T> {
  const instance = await WebAssembly.instantiate(await compiled(), {});
  const m = instance.exports as unknown as Exports;
  const mem = () => new Uint8Array(m.memory.buffer);
  try {
    return run(m, mem);
  } finally {
    m.wipe();
  }
}

function checkSeed(seed: Uint8Array): void {
  if (seed.length !== 32) throw new Error('ML-DSA seed must be 32 bytes');
}

/** ML-DSA-65.KeyGen_internal(ξ): the public key only. */
export async function publicKeyFromSeed(seed: Uint8Array): Promise<Uint8Array> {
  checkSeed(seed);
  return withModule((m, mem) => {
    mem().set(seed, m.seed_ptr());
    m.keygen();
    return mem().slice(m.pk_ptr(), m.pk_ptr() + ML_DSA_65_PUBLIC_KEY_BYTES);
  });
}

/** Hedged ML-DSA-65 signature with context; returns the public key it was made with as well. */
export async function signWithSeed(seed: Uint8Array, message: Uint8Array, context: string): Promise<{ publicKey: Uint8Array; signature: Uint8Array }> {
  checkSeed(seed);
  const ctx = new TextEncoder().encode(context);
  if (message.length > MSG_MAX) throw new Error('Message too long for ML-DSA signing');
  if (ctx.length > CTX_MAX) throw new Error('ML-DSA context too long');
  const rnd = crypto.getRandomValues(new Uint8Array(32));
  return withModule((m, mem) => {
    mem().set(seed, m.seed_ptr());
    mem().set(rnd, m.rnd_ptr());
    mem().set(message, m.msg_ptr());
    mem().set(ctx, m.ctx_ptr());
    if (m.sign(message.length, ctx.length) !== 1) throw new Error('ML-DSA signing failed');
    // Self-check before anything leaves the wallet.
    if (m.verify(message.length, ctx.length) !== 1) throw new Error('ML-DSA signature failed self-check');
    return {
      publicKey: mem().slice(m.pk_ptr(), m.pk_ptr() + ML_DSA_65_PUBLIC_KEY_BYTES),
      signature: mem().slice(m.sig_ptr(), m.sig_ptr() + ML_DSA_65_SIGNATURE_BYTES)
    };
  });
}

export async function verify(publicKey: Uint8Array, message: Uint8Array, signature: Uint8Array, context: string): Promise<boolean> {
  const ctx = new TextEncoder().encode(context);
  if (publicKey.length !== ML_DSA_65_PUBLIC_KEY_BYTES || signature.length !== ML_DSA_65_SIGNATURE_BYTES) return false;
  if (message.length > MSG_MAX || ctx.length > CTX_MAX) return false;
  return withModule((m, mem) => {
    mem().set(publicKey, m.pk_ptr());
    mem().set(signature, m.sig_ptr());
    mem().set(message, m.msg_ptr());
    mem().set(ctx, m.ctx_ptr());
    return m.verify(message.length, ctx.length) === 1;
  });
}
