/**
 * Read-only native balances over public, key-free endpoints (endpoints.json). Amounts stay exact:
 * every JSON number is read as text and turned into a BigInt, never into a float.
 * This module does no scheduling: it fetches only when getNativeBalance (index.ts) is called.
 */
import { blake2AsU8a, decodeAddress, encodeAddress, xxhashAsU8a } from '@polkadot/util-crypto';
import * as config from './endpoints.json';
import { CHAIN_INFO, type ExternalChain, type NativeBalance } from '../../shared/multichain';

export interface Endpoint {
  kind: string;
  url: string;
  chainId?: string;
  genesis?: string;
  denom?: string;
  chainIdentifier?: string;
}

export interface ParsedBalance {
  amount: bigint;
  pending?: bigint;
  accountIds?: string[];
  details?: Record<string, bigint>;
}

export interface FetchDeps {
  fetch: typeof fetch;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
}

const MAX_RESPONSE_CHARS = 2_000_000;
const RESULT_TTL_MS = 30_000;

export const ENDPOINTS = config.chains as Record<ExternalChain, Endpoint[]>;

/** Every origin the engine may contact (scripts/build.mjs puts the same list into connect-src). */
export function endpointOrigins(): string[] {
  return [...new Set(Object.values(ENDPOINTS).flat().map((endpoint) => new URL(endpoint.url).origin))];
}

// ---------- exact numbers ----------

/** JSON.parse with every number kept as its source text, so 2^53+ amounts are not rounded. */
export function parseJsonLossless(text: string): any {
  return JSON.parse(text.replace(/"(?:[^"\\]|\\.)*"|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g, (token) => (token[0] === '"' ? token : `"${token}"`)));
}

function unsigned(value: unknown, what: string): bigint {
  if (typeof value === 'string' && /^\d{1,60}$/.test(value)) return BigInt(value);
  throw new Error(`Unexpected ${what}`);
}

function signed(value: unknown, what: string): bigint {
  if (typeof value === 'string' && /^-?\d{1,60}$/.test(value)) return BigInt(value);
  throw new Error(`Unexpected ${what}`);
}

function hexQuantity(value: unknown, what: string): bigint {
  if (typeof value === 'string' && /^0x[0-9a-fA-F]{1,64}$/.test(value)) return BigInt(value);
  throw new Error(`Unexpected ${what}`);
}

function u128le(bytes: Uint8Array, offset: number): bigint {
  let value = 0n;
  for (let index = offset + 15; index >= offset; index--) value = (value << 8n) | BigInt(bytes[index]!);
  return value;
}

function rpcResult(batch: unknown, id: number): unknown {
  if (!Array.isArray(batch)) throw new Error('Batch response expected');
  const entry = batch.find((item) => item && String(item.id) === String(id));
  if (!entry || entry.error || !('result' in entry)) throw new Error(`RPC call ${id} failed`);
  return entry.result;
}

// ---------- parsers (pure; tested with recorded responses) ----------

type Parser = (text: string, endpoint: Endpoint, address: string) => ParsedBalance;

export const parsers: Record<string, Parser> = {
  esplora(text) {
    const body = parseJsonLossless(text);
    const chain = unsigned(body.chain_stats?.funded_txo_sum, 'funded sum') - unsigned(body.chain_stats?.spent_txo_sum, 'spent sum');
    const pending = unsigned(body.mempool_stats?.funded_txo_sum, 'funded sum') - unsigned(body.mempool_stats?.spent_txo_sum, 'spent sum');
    if (chain < 0n) throw new Error('Negative balance');
    return { amount: chain, pending };
  },
  blockcypher(text) {
    const body = parseJsonLossless(text);
    if (body.error) throw new Error('Endpoint error');
    return { amount: unsigned(body.balance, 'balance'), pending: signed(body.unconfirmed_balance, 'unconfirmed balance') };
  },
  bitcore(text) {
    const body = parseJsonLossless(text);
    return { amount: unsigned(body.confirmed, 'confirmed balance'), pending: signed(body.unconfirmed, 'unconfirmed balance') };
  },
  evm(text, endpoint) {
    const batch = parseJsonLossless(text);
    const chainId = rpcResult(batch, 1);
    if (typeof chainId !== 'string' || chainId.toLowerCase() !== endpoint.chainId) throw new Error('Endpoint serves another chain');
    return { amount: hexQuantity(rpcResult(batch, 2), 'balance') };
  },
  solana(text, endpoint) {
    const batch = parseJsonLossless(text);
    if (rpcResult(batch, 1) !== endpoint.genesis) throw new Error('Endpoint serves another chain');
    const result = rpcResult(batch, 2) as { value?: unknown };
    return { amount: unsigned(result?.value, 'balance') };
  },
  cosmos(text, endpoint) {
    const body = parseJsonLossless(text);
    if (body.balance?.denom !== endpoint.denom) throw new Error('Unexpected denom');
    return { amount: unsigned(body.balance.amount, 'balance') };
  },
  tron(text) {
    const body = parseJsonLossless(text);
    if (!body || typeof body !== 'object' || Array.isArray(body) || body.Error) throw new Error('Endpoint error');
    // A never-activated address comes back as {}; an activated one without TRX has no `balance`.
    return { amount: body.balance === undefined ? 0n : unsigned(body.balance, 'balance') };
  },
  toncenter(text) {
    const body = parseJsonLossless(text);
    if (body.ok !== true) throw new Error('Endpoint error');
    return { amount: unsigned(body.result, 'balance') };
  },
  tonapi(text) {
    const body = parseJsonLossless(text);
    return { amount: unsigned(body.balance, 'balance') };
  },
  near(text) {
    const body = parseJsonLossless(text);
    // An implicit account exists only after its first deposit.
    if (body.error?.cause?.name === 'UNKNOWN_ACCOUNT') return { amount: 0n, details: { locked: 0n } };
    if (body.error || !body.result) throw new Error('Endpoint error');
    return { amount: unsigned(body.result.amount, 'balance'), details: { locked: unsigned(body.result.locked, 'locked balance') } };
  },
  aptos(text) {
    // GET /accounts/{address}/balance/0x1::aptos_coin::AptosCoin answers a bare number (coin + fungible asset store).
    return { amount: unsigned(parseJsonLossless(text), 'balance') };
  },
  suiGraphql(text, endpoint) {
    const body = parseJsonLossless(text);
    if (body.errors || body.data?.chainIdentifier !== endpoint.chainIdentifier) throw new Error('Endpoint serves another chain');
    const total = body.data.address?.balance?.totalBalance;
    return { amount: total === undefined || total === null ? 0n : unsigned(total, 'balance') };
  },
  hederaMirror(text, _endpoint, address) {
    const body = parseJsonLossless(text);
    if (!Array.isArray(body.accounts)) throw new Error('Endpoint error');
    const live = body.accounts.filter((account: any) => account.deleted !== true);
    const accountIds = live.map((account: any) => {
      // The account must be held by the key we asked for; anything else is a wrong answer, not our account.
      if (account.key?._type !== 'ED25519' || typeof account.key.key !== 'string' || account.key.key.toLowerCase() !== address.toLowerCase()) throw new Error('Account of another key');
      if (typeof account.account !== 'string' || !/^\d+\.\d+\.\d+$/.test(account.account)) throw new Error('Unexpected account id');
      return account.account as string;
    });
    const amount = live.reduce((sum: bigint, account: any) => sum + unsigned(account.balance?.balance, 'balance'), 0n);
    return { amount, accountIds };
  },
  substrate(text, endpoint) {
    const batch = parseJsonLossless(text);
    if (rpcResult(batch, 1) !== endpoint.genesis) throw new Error('Endpoint serves another chain');
    const storage = rpcResult(batch, 2);
    if (storage === null) return { amount: 0n, details: { reserved: 0n, frozen: 0n } };
    // AccountInfo { nonce, consumers, providers, sufficients: u32; data: { free, reserved, frozen, flags: u128 } }
    if (typeof storage !== 'string' || !/^0x[0-9a-f]{160}$/i.test(storage)) throw new Error('Unexpected AccountInfo layout');
    const bytes = Uint8Array.from(storage.slice(2).match(/../g)!, (pair) => parseInt(pair, 16));
    return { amount: u128le(bytes, 16), details: { reserved: u128le(bytes, 32), frozen: u128le(bytes, 48) } };
  }
};

// ---------- addresses accepted per chain (defence in depth; index.ts also allows only derived ones) ----------

const BASE58 = '[1-9A-HJ-NP-Za-km-z]';
const BECH32 = '[02-9ac-hj-np-z]';
const ADDRESS_PATTERNS: Record<ExternalChain, RegExp> = {
  bitcoin: new RegExp(`^(bc1${BECH32}{11,71}|[13]${BASE58}{25,34})$`),
  litecoin: new RegExp(`^(ltc1${BECH32}{11,71}|[LM3]${BASE58}{25,34})$`),
  dogecoin: new RegExp(`^D${BASE58}{25,34}$`),
  ethereum: /^0x[0-9a-fA-F]{40}$/,
  bsc: /^0x[0-9a-fA-F]{40}$/,
  polygon: /^0x[0-9a-fA-F]{40}$/,
  arbitrum: /^0x[0-9a-fA-F]{40}$/,
  base: /^0x[0-9a-fA-F]{40}$/,
  avalanche: /^0x[0-9a-fA-F]{40}$/,
  solana: new RegExp(`^${BASE58}{32,44}$`),
  cosmos: new RegExp(`^cosmos1${BECH32}{38}$`),
  tron: new RegExp(`^T${BASE58}{33}$`),
  ton: /^[A-Za-z0-9_-]{48}$/,
  near: /^[0-9a-f]{64}$/,
  aptos: /^0x[0-9a-f]{64}$/,
  sui: /^0x[0-9a-f]{64}$/,
  hedera: /^[0-9a-f]{64}$/,
  polkadot: new RegExp(`^1${BASE58}{46,47}$`)
};

export function assertAddressFormat(chain: ExternalChain, address: string): void {
  const pattern = ADDRESS_PATTERNS[chain];
  if (!pattern || typeof address !== 'string' || !pattern.test(address)) throw new Error('Unsupported address');
  if (chain === 'polkadot' && encodeAddress(decodeAddress(address), 0) !== address) throw new Error('Unsupported address');
}

/** Storage key of System.Account for an SS58 address: twox128("System") ++ twox128("Account") ++ blake2_128concat(id). */
export function systemAccountKey(address: string): string {
  const id = decodeAddress(address);
  const parts = [xxhashAsU8a('System', 128), xxhashAsU8a('Account', 128), blake2AsU8a(id, 128), id];
  return `0x${parts.map((part) => Array.from(part, (byte) => byte.toString(16).padStart(2, '0')).join('')).join('')}`;
}

// ---------- requests ----------

interface Request {
  url: string;
  body?: unknown;
}

function rpc(id: number, method: string, params: unknown): unknown {
  return { jsonrpc: '2.0', id, method, params };
}

export function buildRequest(endpoint: Endpoint, address: string): Request {
  const path = encodeURIComponent(address);
  switch (endpoint.kind) {
    case 'esplora': return { url: `${endpoint.url}/address/${path}` };
    case 'blockcypher': return { url: `${endpoint.url}/addrs/${path}/balance` };
    case 'bitcore': return { url: `${endpoint.url}/address/${path}/balance` };
    case 'evm': return { url: endpoint.url, body: [rpc(1, 'eth_chainId', []), rpc(2, 'eth_getBalance', [address, 'latest'])] };
    case 'solana': return { url: endpoint.url, body: [rpc(1, 'getGenesisHash', []), rpc(2, 'getBalance', [address, { commitment: 'confirmed' }])] };
    case 'cosmos': return { url: `${endpoint.url}/cosmos/bank/v1beta1/balances/${path}/by_denom?denom=${encodeURIComponent(endpoint.denom!)}` };
    case 'tron': return { url: `${endpoint.url}/wallet/getaccount`, body: { address, visible: true } };
    case 'toncenter': return { url: `${endpoint.url}/getAddressBalance?address=${path}` };
    case 'tonapi': return { url: `${endpoint.url}/accounts/${path}` };
    case 'near': return { url: endpoint.url, body: { jsonrpc: '2.0', id: 1, method: 'query', params: { request_type: 'view_account', finality: 'final', account_id: address } } };
    case 'aptos': return { url: `${endpoint.url}/accounts/${path}/balance/0x1::aptos_coin::AptosCoin` };
    case 'suiGraphql': return {
      url: endpoint.url,
      body: { query: 'query($a: SuiAddress!) { chainIdentifier address(address: $a) { balance(coinType: "0x2::sui::SUI") { totalBalance } } }', variables: { a: address } }
    };
    case 'hederaMirror': return { url: `${endpoint.url}/accounts?account.publickey=${path}&balance=true&limit=25&order=asc` };
    case 'substrate': return { url: endpoint.url, body: [rpc(1, 'chain_getBlockHash', [0]), rpc(2, 'state_getStorage', [systemAccountKey(address)])] };
    default: throw new Error(`Unknown endpoint kind ${endpoint.kind}`);
  }
}

// ---------- fetching: timeouts, per-host spacing, fallbacks ----------

const lastRequestAt = new Map<string, number>();
const results = new Map<string, NativeBalance>();

const defaultDeps: FetchDeps = {
  fetch: (...args) => fetch(...args),
  now: () => Date.now(),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms))
};

function minInterval(host: string): number {
  const intervals = config.minIntervalMs as Record<string, number>;
  return intervals[host] ?? intervals.default ?? 250;
}

async function waitForTurn(host: string, deps: FetchDeps): Promise<void> {
  // Reserve the next slot synchronously so parallel calls to one host queue up instead of bursting.
  const now = deps.now();
  const slot = Math.max(now, (lastRequestAt.get(host) ?? 0) + minInterval(host));
  lastRequestAt.set(host, slot);
  if (slot > now) await deps.sleep(slot - now);
}

async function request(endpoint: Endpoint, address: string, deps: FetchDeps): Promise<string> {
  const { url, body } = buildRequest(endpoint, address);
  await waitForTurn(new URL(url).host, deps);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), config.timeoutMs);
  try {
    const response = await deps.fetch(url, {
      method: body === undefined ? 'GET' : 'POST',
      headers: body === undefined ? { accept: 'application/json' } : { accept: 'application/json', 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      cache: 'no-store',
      redirect: 'error',
      signal: controller.signal
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const text = await response.text();
    if (text.length > MAX_RESPONSE_CHARS) throw new Error('Response too large');
    return text;
  } finally {
    clearTimeout(timer);
  }
}

/** Tries the chain's endpoints in order; the first valid answer wins. Answers are reused for 30 s. */
export async function fetchNativeBalance(chain: ExternalChain, address: string, deps: FetchDeps = defaultDeps): Promise<NativeBalance> {
  assertAddressFormat(chain, address);
  const cacheKey = `${chain}:${address}`;
  const cached = results.get(cacheKey);
  if (cached && deps.now() - cached.fetchedAt < RESULT_TTL_MS) return cached;

  const endpoints = ENDPOINTS[chain];
  if (!endpoints?.length) throw new Error('Unsupported chain');
  const info = CHAIN_INFO[chain];
  for (const endpoint of endpoints) {
    try {
      const text = await request(endpoint, address, deps);
      const parse = parsers[endpoint.kind];
      if (!parse) throw new Error('No parser');
      const parsed = parse(text, endpoint, address);
      const balance: NativeBalance = {
        chain,
        address,
        amount: parsed.amount.toString(),
        decimals: info.decimals,
        symbol: info.symbol,
        source: new URL(endpoint.url).origin,
        fetchedAt: deps.now(),
        ...(parsed.pending === undefined ? {} : { pending: parsed.pending.toString() }),
        ...(parsed.accountIds === undefined ? {} : { accountIds: parsed.accountIds }),
        ...(parsed.details === undefined ? {} : { details: Object.fromEntries(Object.entries(parsed.details).map(([key, value]) => [key, value.toString()])) })
      };
      results.set(cacheKey, balance);
      return balance;
    } catch {
      // Next endpoint. Errors are not logged: they would name the address.
    }
  }
  throw new Error(`${info.name}: no endpoint answered`);
}

/** Tests only. */
export function resetBalanceState(): void {
  lastRequestAt.clear();
  results.clear();
}
