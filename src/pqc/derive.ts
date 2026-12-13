// PQC phrase handling, mfcoin-2 docs/PQC-KEYS-11.4.md (draft for external review):
//   E = BIP-39 entropy of a separate 24-word phrase.
// HKDF to ξ_i and KeyGen run inside the Wasm module (mldsa.ts), so ξ never exists in JavaScript.
import { entropyToMnemonic, mnemonicToEntropy } from '@polkadot/util-crypto/mnemonic/bip39';
export { PQC_GAP_LIMIT } from '../shared/pqc';

export const PQC_PHRASE_WORDS = 24;

export function normalizePhrase(phrase: string): string {
  return phrase.trim().toLowerCase().replace(/\s+/g, ' ');
}

/** A new PQC phrase from 32 fresh random bytes, never from the account phrase. */
export function generatePqcPhrase(): string {
  const entropy = crypto.getRandomValues(new Uint8Array(32));
  try {
    return entropyToMnemonic(entropy);
  } finally {
    entropy.fill(0);
  }
}

/** The 32-byte entropy; throws unless the phrase is exactly 24 valid words. */
export function pqcEntropy(phrase: string): Uint8Array {
  const normalized = normalizePhrase(phrase);
  if (normalized.split(' ').length !== PQC_PHRASE_WORDS) throw new Error('The post-quantum phrase must be exactly 24 words');
  let entropy: Uint8Array;
  try {
    entropy = mnemonicToEntropy(normalized);
  } catch {
    throw new Error('Invalid post-quantum phrase');
  }
  if (entropy.length !== 32) throw new Error('Invalid post-quantum phrase');
  return entropy;
}

/** The entropies of the published test vectors (11.4 section 8): anyone can derive their keys. */
export function isPublishedTestEntropy(entropy: Uint8Array): boolean {
  return entropy.length === 32 && (
    entropy.every((byte) => byte === 0x00)
    || entropy.every((byte) => byte === 0xff)
    || entropy.every((byte, index) => byte === index)
  );
}

/** Refuses a phrase that must never protect real funds. Derivation itself (pqcEntropy) still accepts the vectors. */
export function assertUsableEntropy(entropy: Uint8Array): void {
  if (isPublishedTestEntropy(entropy)) throw new Error('This is a published test phrase; anyone can derive its keys. Use a new phrase.');
}
