import { encodeAddress } from '../lib/mfc-address.js';
import type { ProvenAssetView, ProvenBalanceView } from '../shared/chain';
import { ADDRESS_HRP, GENESIS_HASH, WALLET_NETWORK } from '../shared/network';
import { load } from './mfc-light/mfc-light.js';
import { NETWORKS, alarm, provenBalance, provenBalances, sameHash } from './mfc-light/proven.js';

// The nodes the wallet was built with, one or a comma-separated list; the next one is asked when one gives no proven
// answer. They have to be archive nodes: answers start from an older block.
const nodes = (process.env.MFCOIN_RPC_URL || '').split(/[\s,]+/).filter(Boolean);
if (nodes.length) NETWORKS[WALLET_NETWORK].nodes = nodes;

const running = new Map<string, Promise<unknown>>();
let loading: Promise<WebAssembly.Module> | undefined;

// Only for the network whose genesis and checkpoint are pinned in mfc-light/proven.js.
function available(): boolean {
  return sameHash(NETWORKS[WALLET_NETWORK].genesis, GENESIS_HASH);
}

type Failure = Exclude<ProvenBalanceView, { status: 'proven' }>;

async function ask<View>(key: string, question: () => Promise<View>): Promise<View | Failure> {
  if (!available()) return { status: 'unavailable' };
  let pending = running.get(key) as Promise<View | Failure> | undefined;
  if (!pending) {
    pending = prove(question).finally(() => running.delete(key));
    running.set(key, pending);
  }
  return pending;
}

/**
 * What a failed proof means for the wallet. `retry`: the node was only slow (a proof took 22 s once in a day of tests,
 * over the 20 s for one node), so one more try is worth it.
 */
export function failureOf(error: unknown): { failure: Failure; retry: boolean } {
  const { kind, message } = (error ?? {}) as { kind?: string; message?: string };
  if (kind === 'fork') return { failure: { status: 'alarm' }, retry: false };
  const reason = message || 'Unknown error';
  // A forced validator change, or one this release does not know: only a newer wallet can prove again.
  if (kind === 'finality' && /new (trusted )?checkpoint/.test(reason)) return { failure: { status: 'unproven', reason, update: true }, retry: false };
  return { failure: { status: 'unproven', reason }, retry: kind === 'rpc' && /time limit|timed? ?out/i.test(reason) };
}

async function prove<View>(question: () => Promise<View>): Promise<View | Failure> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      // The web version is one classic script, which does not know its own address.
      if (typeof document !== 'undefined') await (loading ??= load(new URL('mfc_light_web.wasm', document.baseURI)));
      return await question();
    } catch (error) {
      loading = undefined;
      const { failure, retry } = failureOf(error);
      if (!retry || attempt >= 1) return failure;
    }
  }
}

/** The balance in the latest final block, checked against the validators' signatures. */
export function getProvenBalance(accountId: string): Promise<ProvenBalanceView> {
  return ask(accountId, async () => {
    const { block, result } = await provenBalance(WALLET_NETWORK, encodeAddress(ADDRESS_HRP, accountId));
    const [balance] = result;
    if (!balance) throw new Error('No balance in the answer');
    const free = BigInt(balance.free) - BigInt(balance.frozen);
    return { status: 'proven', free: (free > 0n ? free : 0n).toString(), block };
  });
}

/**
 * The same for community assets, in the order asked. The Explorer, which lists them, proves nothing.
 * All of them come from one block, which is proven once.
 */
export async function getProvenAssets(accountId: string, assetIds: number[]): Promise<ProvenAssetView[]> {
  const answer = await ask(`${accountId}/${assetIds}`, async () => {
    const { block, result } = await provenBalances(WALLET_NETWORK, encodeAddress(ADDRESS_HRP, accountId), assetIds);
    if (result.tokens.length !== assetIds.length) throw new Error('No balance in the answer');
    return result.tokens.map((asset): ProvenAssetView =>
      ({ status: 'proven', balance: asset.balance, decimals: asset.about?.decimals ?? 0, symbol: asset.about?.symbol ?? '', block }));
  });
  return Array.isArray(answer) ? answer : assetIds.map(() => answer);
}

// After a person pressed "Allow one payment with warning": the next signature goes through once, the alarm stays.
const ONE_PAYMENT_WINDOW_MS = 10 * 60_000;
let onePaymentUntil = 0;

/** Lets exactly one signature through despite the alarm, within ten minutes. The alarm itself is not cleared. */
export async function allowOnePayment(): Promise<{ until: number }> {
  if (!available() || await alarm(WALLET_NETWORK) === undefined) throw new Error('There is no alarm to override');
  onePaymentUntil = Date.now() + ONE_PAYMENT_WINDOW_MS;
  return { until: onePaymentUntil };
}

/** Two proven histories of the network: nothing is signed until a person has looked at it, or allowed one payment. */
export async function assertNoAlarm(): Promise<void> {
  if (available() && await alarm(WALLET_NETWORK) !== undefined) {
    if (onePaymentUntil > Date.now()) {
      onePaymentUntil = 0;
      return;
    }
    onePaymentUntil = 0;
    throw new Error('Two histories of the network were found. Nothing is signed. Contact MFCoin support.');
  }
}
