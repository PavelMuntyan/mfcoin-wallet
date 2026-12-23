import { encodeAddress } from '../lib/mfc-address.js';
import type { ProvenAssetView, ProvenBalanceView } from '../shared/chain';
import { ADDRESS_HRP, GENESIS_HASH, WALLET_NETWORK } from '../shared/network';
import { load } from './mfc-light/mfc-light.js';
import { NETWORKS, alarm, clearAlarm, provenBalance, provenToken } from './mfc-light/proven.js';

const running = new Map<string, Promise<unknown>>();
let loading: Promise<WebAssembly.Module> | undefined;

// Only for the network whose genesis and checkpoint are pinned in mfc-light/proven.js.
function available(): boolean {
  return NETWORKS[WALLET_NETWORK].genesis === GENESIS_HASH;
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

async function prove<View>(question: () => Promise<View>): Promise<View | Failure> {
  try {
    // The web version is one classic script, which does not know its own address.
    if (typeof document !== 'undefined') await (loading ??= load(new URL('mfc_light_web.wasm', document.baseURI)));
    return await question();
  } catch (error) {
    loading = undefined;
    const { kind, message } = error as { kind?: string; message?: string };
    return kind === 'fork' ? { status: 'alarm' } : { status: 'unproven', reason: message || 'Unknown error' };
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

/** The same for one community asset. The Explorer, which lists them, proves nothing. */
export function getProvenAsset(accountId: string, assetId: number): Promise<ProvenAssetView> {
  return ask(`${accountId}/${assetId}`, async () => {
    const { block, result } = await provenToken(WALLET_NETWORK, encodeAddress(ADDRESS_HRP, accountId), assetId);
    const [asset] = result;
    if (!asset) throw new Error('No balance in the answer');
    return { status: 'proven', balance: asset.balance, decimals: asset.about?.decimals ?? 0, symbol: asset.about?.symbol ?? '', block };
  });
}

/** Two proven histories of the network: nothing is signed until a person has looked at it. */
export async function assertNoAlarm(): Promise<void> {
  if (available() && await alarm(WALLET_NETWORK) !== undefined) {
    throw new Error('Two histories of the network were found. Nothing is signed. Contact MFCoin support.');
  }
}

/**
 * Owner decision 2026-12-24: the person clears the alarm with the wallet password, only after
 * MFCoin support has confirmed the right history. It also drops the stored checkpoint, so the next
 * proof starts again from the one pinned in this release.
 */
export async function clearProvenAlarm(): Promise<void> {
  if (!available()) return;
  await clearAlarm(WALLET_NETWORK);
}
