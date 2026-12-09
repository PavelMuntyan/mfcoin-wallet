// PQC phrase and key derivation, mfcoin-2 docs/PQC-KEYS-11.4.md (draft for external review):
//   E   = BIP-39 entropy of a separate 24-word phrase
//   ξ_i = HKDF-SHA-256(E, salt "mfcoin/pqc-keygen/v1", info "ML-DSA-65" || u32_le(i), 32)
//   pk_i = ML-DSA-65.KeyGen_internal(ξ_i)
import { entropyToMnemonic, mnemonicToEntropy } from '@polkadot/util-crypto/mnemonic/bip39';

export const PQC_PHRASE_WORDS = 24;
/** Restore searches indexes 0..GAP_LIMIT for the bound key (section 6). */
export const PQC_GAP_LIMIT = 20;
const SALT = new TextEncoder().encode('mfcoin/pqc-keygen/v1');
const LABEL = new TextEncoder().encode('ML-DSA-65');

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

export async function deriveXi(entropy: Uint8Array, index: number): Promise<Uint8Array> {
  if (entropy.length !== 32) throw new Error('Entropy must be 32 bytes');
  if (!Number.isInteger(index) || index < 0 || index > 0xffffffff) throw new Error('Key index must be a u32');
  const info = new Uint8Array(LABEL.length + 4);
  info.set(LABEL);
  new DataView(info.buffer).setUint32(LABEL.length, index, true);
  const key = await crypto.subtle.importKey('raw', entropy, 'HKDF', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt: SALT, info }, key, 256);
  return new Uint8Array(bits);
}
