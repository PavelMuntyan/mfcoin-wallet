import type { ApiPromise } from '@polkadot/api';
import { reconciliationExpired, reconciliationScanUntil } from './reconcile';
import { findInBlock, readFinalBlock, type FinalBlockRead } from './settlement';

export const MORTALITY_BLOCKS = 64;

/**
 * The blocks that can include a signed transaction, from its own era: polkadot.js takes the last final block as its
 * start, not the best one the wallet asked for. The era has only the start modulo 64; it is the one near `signingNumber`.
 */
export function lifetime(signed: { era?: any }, signingNumber: number): { firstBlock: number; expiresAfter: number; lastCheckedNumber: number } {
  const era = signed.era?.isMortalEra ? signed.era.asMortalEra : undefined;
  const firstBlock: number = era ? era.birth(signingNumber + MORTALITY_BLOCKS / 2) : signingNumber;
  const expiresAfter = firstBlock + (era ? era.period.toNumber() : MORTALITY_BLOCKS) - 1;
  return { firstBlock, expiresAfter, lastCheckedNumber: firstBlock - 1 };
}

export interface Connections {
  /** A new connection, for reading a result. */
  fresh(): Promise<ApiPromise>;
  /** A new connection to another node than the one that refused and, when there is a third, than the one just read. */
  second(refusedBy?: string, read?: ApiPromise): Promise<ApiPromise>;
}

interface Entry {
  hash: string;
  status: string;
  blockHash: string | null;
  firstBlock?: number;
  expiresAfter?: number;
  lastCheckedNumber?: number;
  refused?: { endpoint?: string };
}

export type Lookup =
  | { state: 'open'; checked: number }
  | { state: 'read'; read: FinalBlockRead }
  /** No block that could include the transaction has it. */
  | { state: 'missing' };

/**
 * The result in a final block. A failure lets the account pay again, so one node is not enough for it: another one must
 * have the transaction in the same block, and its answer counts. Throws when it does not: the caller tries later.
 */
export async function readResult(connect: () => Promise<ApiPromise>, second: Connections['second'], blockHash: string, hash: string): Promise<FinalBlockRead> {
  const read = await readFinalBlock(connect, blockHash, hash);
  return read.status === 'failed' ? readFinalBlock(() => second(undefined, read.node), blockHash, hash) : read;
}

async function finalizedNumber(api: ApiPromise): Promise<number> {
  return (await api.rpc.chain.getHeader(await api.rpc.chain.getFinalizedHead())).number.toNumber();
}

async function scan(api: ApiPromise, hash: string, from: number, to: number, progress?: (checked: number) => Promise<void>): Promise<string | undefined> {
  for (let number = from; number <= to; number += 1) {
    const blockHash = (await api.rpc.chain.getBlockHash(number)).toHex();
    if ((await findInBlock(api, blockHash, hash)).index >= 0) return blockHash;
    if (number % 8 === 0) await progress?.(number);
  }
  return undefined;
}

/**
 * Looks for a signed transaction in the final blocks. It is missing only when every block that could include it is final
 * and has been read twice, the second time through another node. Throws when blocks cannot be read: the caller tries later.
 */
export async function lookUp(api: ApiPromise, entry: Entry, { fresh, second }: Connections, progress: (checked: number) => Promise<void>): Promise<Lookup> {
  const read = async (connect: () => Promise<ApiPromise>, blockHash: string): Promise<Lookup> => ({ state: 'read', read: await readResult(connect, second, blockHash, entry.hash) });
  // Known to be in this final block; only its result is still to be read.
  if (entry.status === 'pending' && entry.blockHash) return read(fresh, entry.blockHash);
  const { expiresAfter } = entry;
  const finalized = await finalizedNumber(api);
  const from = (entry.lastCheckedNumber ?? 0) + 1;
  const until = reconciliationScanUntil(finalized, expiresAfter);
  const found = await scan(api, entry.hash, from, until, progress);
  if (found) return read(fresh, found);
  await progress(Math.max(from - 1, until));
  if (expiresAfter === undefined || !reconciliationExpired(finalized, expiresAfter)) return { state: 'open', checked: until };
  // An entry of an earlier release that was already shown as dropped only needed its blocks looked through.
  if (entry.status === 'dropped') return { state: 'missing' };
  const connect = () => second(entry.refused?.endpoint, api);
  const other = await connect();
  let there: string | undefined;
  try {
    if (!reconciliationExpired(await finalizedNumber(other), expiresAfter)) return { state: 'open', checked: until };
    there = await scan(other, entry.hash, entry.firstBlock ?? expiresAfter - MORTALITY_BLOCKS, expiresAfter);
  } finally {
    await other.disconnect().catch(() => undefined);
  }
  return there ? read(connect, there) : { state: 'missing' };
}
