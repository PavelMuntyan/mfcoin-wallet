/**
 * Address derivation for the multi-chain view. Pure functions: the caller reads the phrase from the
 * vault and passes it in; nothing here stores, logs or returns private keys. Seeds and private keys
 * are overwritten after use (strings cannot be wiped in JavaScript, so the phrase itself can't be).
 */
import { mnemonicToSeed, validateMnemonic } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english';
import { HDKey } from '@scure/bip32';
import { secp256k1 } from '@noble/curves/secp256k1';
import { ed25519 } from '@noble/curves/ed25519';
import { hmac } from '@noble/hashes/hmac';
import { sha256, sha512 } from '@noble/hashes/sha2';
import { keccak_256, sha3_256 } from '@noble/hashes/sha3';
import { ripemd160 } from '@noble/hashes/legacy';
import { blake2b } from '@noble/hashes/blake2';
import { base58, base64urlnopad, bech32, createBase58check } from '@scure/base';
import { encodeAddress as encodeSs58 } from '@polkadot/util-crypto';
import type { ChainAddress, ExternalChain } from '../../shared/multichain';

/** Bumped whenever a path or an encoding changes, so cached addresses are derived again. */
export const DERIVATION_VERSION = 1;

export const PATHS = {
  bitcoin: "m/84'/0'/0'/0/0",
  bitcoinLegacy: "m/44'/0'/0'/0/0",
  litecoin: "m/84'/2'/0'/0/0",
  dogecoin: "m/44'/3'/0'/0/0",
  evm: "m/44'/60'/0'/0/0",
  solana: "m/44'/501'/0'/0'",
  solanaTrust: "m/44'/501'/0'",
  cosmos: "m/44'/118'/0'/0/0",
  tron: "m/44'/195'/0'/0/0",
  ton: "m/44'/607'/0'",
  near: "m/44'/397'/0'",
  aptos: "m/44'/637'/0'/0'/0'",
  sui: "m/44'/784'/0'/0'/0'",
  hedera: "m/44'/3030'/0'/0'/0'"
} as const;

const EVM_CHAINS: ExternalChain[] = ['ethereum', 'bsc', 'polygon', 'arbitrum', 'base', 'avalanche'];
const base58check = createBase58check(sha256);

function hex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

const hash160 = (bytes: Uint8Array): Uint8Array => ripemd160(sha256(bytes));

/** Only a plain English BIP-39 phrase is accepted: no `//` or `/` suffixes, no passphrase. */
export function isPlainBip39Phrase(phrase: string): boolean {
  return /^[a-z]+( [a-z]+){11,23}$/.test(phrase) && validateMnemonic(phrase, wordlist);
}

// ---------- secp256k1 (BIP-32) ----------

function secp256k1PublicKey(root: HDKey, path: string): Uint8Array {
  const child = root.derive(path);
  const publicKey = child.publicKey;
  child.wipePrivateData();
  if (!publicKey) throw new Error('Derivation failed');
  return publicKey;
}

function uncompressed(publicKey: Uint8Array): Uint8Array {
  return secp256k1.ProjectivePoint.fromHex(publicKey).toRawBytes(false);
}

export function segwitAddress(hrp: 'bc' | 'ltc', compressedPublicKey: Uint8Array): string {
  return bech32.encode(hrp, [0, ...bech32.toWords(hash160(compressedPublicKey))]);
}

export function p2pkhAddress(version: number, compressedPublicKey: Uint8Array): string {
  return base58check.encode(concat(Uint8Array.of(version), hash160(compressedPublicKey)));
}

/** EIP-55 mixed-case checksum address. */
export function evmAddress(publicKey: Uint8Array): string {
  const body = hex(keccak_256(uncompressed(publicKey).subarray(1)).subarray(12));
  const checksum = hex(keccak_256(new TextEncoder().encode(body)));
  return `0x${[...body].map((character, index) => (parseInt(checksum[index]!, 16) >= 8 ? character.toUpperCase() : character)).join('')}`;
}

export function tronAddress(publicKey: Uint8Array): string {
  const body = keccak_256(uncompressed(publicKey).subarray(1)).subarray(12);
  return base58check.encode(concat(Uint8Array.of(0x41), body));
}

export function cosmosAddress(compressedPublicKey: Uint8Array): string {
  return bech32.encode('cosmos', bech32.toWords(hash160(compressedPublicKey)));
}

// ---------- ed25519 (SLIP-0010, hardened only) ----------

const HARDENED = 0x80000000;

function parseHardenedPath(path: string): number[] {
  if (!/^m(\/\d+')+$/.test(path)) throw new Error(`SLIP-0010 ed25519 needs a fully hardened path: ${path}`);
  return path.split('/').slice(1).map((segment) => {
    const index = Number(segment.slice(0, -1));
    if (!Number.isSafeInteger(index) || index >= HARDENED) throw new Error(`Bad path segment: ${segment}`);
    return index + HARDENED;
  });
}

/** SLIP-0010 private key for ed25519. The caller must wipe the result. */
export function slip10Ed25519(seed: Uint8Array, path: string): { privateKey: Uint8Array; chainCode: Uint8Array } {
  let node = hmac(sha512, new TextEncoder().encode('ed25519 seed'), seed);
  for (const index of parseHardenedPath(path)) {
    const data = new Uint8Array(37);
    data.set(node.subarray(0, 32), 1);
    new DataView(data.buffer).setUint32(33, index, false);
    const next = hmac(sha512, node.subarray(32), data);
    data.fill(0);
    node.fill(0);
    node = next;
  }
  const result = { privateKey: node.slice(0, 32), chainCode: node.slice(32) };
  node.fill(0);
  return result;
}

function ed25519PublicKey(seed: Uint8Array, path: string): Uint8Array {
  const { privateKey, chainCode } = slip10Ed25519(seed, path);
  try {
    return ed25519.getPublicKey(privateKey);
  } finally {
    privateKey.fill(0);
    chainCode.fill(0);
  }
}

export const solanaAddress = (publicKey: Uint8Array): string => base58.encode(publicKey);
export const nearImplicitAccount = (publicKey: Uint8Array): string => hex(publicKey);
/** Single-key ed25519 authentication key (scheme 0x00); equal to the address unless the key was rotated. */
export const aptosAddress = (publicKey: Uint8Array): string => `0x${hex(sha3_256(concat(publicKey, Uint8Array.of(0x00))))}`;
export const suiAddress = (publicKey: Uint8Array): string => `0x${hex(blake2b(concat(Uint8Array.of(0x00), publicKey), { dkLen: 32 }))}`;
/** Hedera has no address derived from the key: it is the key; `0.0.<DER>` is the alias form. */
export const hederaAlias = (publicKey: Uint8Array): string => `0.0.302a300506032b6570032100${hex(publicKey)}`;

// ---------- TON wallet v4R2 ----------

// Code cell of wallet v4R2: representation hash and depth (computed from the official BOC with
// @ton/core 0.62.0; the address tests below would fail with any other value).
const TON_V4R2_CODE_HASH = 'feb5ff6820e2ff0d9483e7e0d62c817d846789fb4ae580c878866d959dabd5c0';
const TON_V4R2_CODE_DEPTH = 7;
const TON_SUBWALLET_ID = 698983191;

function fromHex(value: string): Uint8Array {
  return Uint8Array.from(value.match(/../g)!, (pair) => parseInt(pair, 16));
}

function crc16xmodem(bytes: Uint8Array): number {
  let crc = 0;
  for (const byte of bytes) {
    crc ^= byte << 8;
    for (let bit = 0; bit < 8; bit++) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
  }
  return crc;
}

/** Workchain 0 address of wallet v4R2 for the key: `raw` 0:hex and the non-bounceable `UQ…` form wallets show. */
export function tonV4R2Address(publicKey: Uint8Array): { raw: string; nonBounceable: string; bounceable: string } {
  // Data cell: seqno:uint32 = 0, subwallet_id:uint32, public_key:bits256, plugins:(HashmapE) = 0 → 321 bits.
  const data = new Uint8Array(41);
  new DataView(data.buffer).setUint32(4, TON_SUBWALLET_ID, false);
  data.set(publicKey, 8);
  data[40] = 0b0100_0000; // the empty-dict bit 0, then the completion tag 1
  const dataHash = sha256(concat(Uint8Array.of(0x00, 81), data)); // d1: no refs; d2: ⌈321/8⌉ + ⌊321/8⌋
  // StateInit: split_depth 0, special 0, code 1, data 1, library 0 (5 bits) + tag → 0x34; two refs.
  const stateInit = concat(
    Uint8Array.of(0x02, 0x01, 0x34),
    Uint8Array.of(0, TON_V4R2_CODE_DEPTH, 0, 0),
    fromHex(TON_V4R2_CODE_HASH),
    dataHash
  );
  const accountHash = sha256(stateInit);
  const friendly = (tag: number): string => {
    const body = concat(Uint8Array.of(tag, 0x00), accountHash);
    const crc = crc16xmodem(body);
    return base64urlnopad.encode(concat(body, Uint8Array.of(crc >> 8, crc & 0xff)));
  };
  return { raw: `0:${hex(accountHash)}`, nonBounceable: friendly(0x51), bounceable: friendly(0x11) };
}

// ---------- Polkadot ----------

/** The MFC account key itself (sr25519 from the phrase, no derivation path) in Polkadot SS58 format 0. */
export function polkadotAddress(mfcAccountId: string): string {
  if (!/^0x[0-9a-f]{64}$/i.test(mfcAccountId)) throw new Error('Bad account id');
  return encodeSs58(fromHex(mfcAccountId.slice(2)), 0);
}

// ---------- everything ----------

/** All addresses for one plain BIP-39 phrase (empty BIP-39 passphrase, as in the MFC wallet). */
export async function deriveAddresses(phrase: string, mfcAccountId: string): Promise<ChainAddress[]> {
  if (!isPlainBip39Phrase(phrase)) throw new Error('Not a plain BIP-39 phrase');
  const seed = await mnemonicToSeed(phrase);
  const root = HDKey.fromMasterSeed(seed);
  try {
    const btc = secp256k1PublicKey(root, PATHS.bitcoin);
    const btcLegacy = secp256k1PublicKey(root, PATHS.bitcoinLegacy);
    const ltc = secp256k1PublicKey(root, PATHS.litecoin);
    const doge = secp256k1PublicKey(root, PATHS.dogecoin);
    const evm = evmAddress(secp256k1PublicKey(root, PATHS.evm));
    const cosmos = secp256k1PublicKey(root, PATHS.cosmos);
    const tron = secp256k1PublicKey(root, PATHS.tron);
    const solana = ed25519PublicKey(seed, PATHS.solana);
    const solanaTrust = ed25519PublicKey(seed, PATHS.solanaTrust);
    const ton = tonV4R2Address(ed25519PublicKey(seed, PATHS.ton));
    const near = ed25519PublicKey(seed, PATHS.near);
    const aptos = ed25519PublicKey(seed, PATHS.aptos);
    const sui = ed25519PublicKey(seed, PATHS.sui);
    const hedera = ed25519PublicKey(seed, PATHS.hedera);
    return [
      {
        chain: 'bitcoin', address: segwitAddress('bc', btc), path: PATHS.bitcoin, curve: 'secp256k1',
        alternates: [{ label: 'Legacy (BIP44)', path: PATHS.bitcoinLegacy, address: p2pkhAddress(0x00, btcLegacy) }]
      },
      { chain: 'litecoin', address: segwitAddress('ltc', ltc), path: PATHS.litecoin, curve: 'secp256k1' },
      { chain: 'dogecoin', address: p2pkhAddress(0x1e, doge), path: PATHS.dogecoin, curve: 'secp256k1' },
      ...EVM_CHAINS.map((chain): ChainAddress => ({ chain, address: evm, path: PATHS.evm, curve: 'secp256k1' })),
      {
        chain: 'solana', address: solanaAddress(solana), path: PATHS.solana, curve: 'ed25519',
        alternates: [{ label: 'Trust Wallet / Ledger Live', path: PATHS.solanaTrust, address: solanaAddress(solanaTrust) }]
      },
      { chain: 'cosmos', address: cosmosAddress(cosmos), path: PATHS.cosmos, curve: 'secp256k1' },
      { chain: 'tron', address: tronAddress(tron), path: PATHS.tron, curve: 'secp256k1' },
      { chain: 'ton', address: ton.nonBounceable, path: PATHS.ton, curve: 'ed25519', forms: { raw: ton.raw, bounceable: ton.bounceable, wallet: 'v4R2' } },
      { chain: 'near', address: nearImplicitAccount(near), path: PATHS.near, curve: 'ed25519' },
      { chain: 'aptos', address: aptosAddress(aptos), path: PATHS.aptos, curve: 'ed25519' },
      { chain: 'sui', address: suiAddress(sui), path: PATHS.sui, curve: 'ed25519' },
      { chain: 'hedera', address: hex(hedera), path: PATHS.hedera, curve: 'ed25519', forms: { alias: hederaAlias(hedera) } },
      { chain: 'polkadot', address: polkadotAddress(mfcAccountId), path: 'sr25519 (no path), same key as the MFC account', curve: 'sr25519' }
    ];
  } finally {
    root.wipePrivateData();
    seed.fill(0);
  }
}
