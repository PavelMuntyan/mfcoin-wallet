import type { ApiPromise } from '@polkadot/api';
import { blake2AsHex } from '@polkadot/util-crypto';
import type { MultisendRowStatus } from '../shared/chain';

// What a final block says about one transaction. When a runtime upgrade is in the same block, polkadot.js may replace the
// metadata of the open connection before it decodes that block: the events are then missing (with internalError set).
// Missing events prove nothing, so only ExtrinsicSuccess or ExtrinsicFailed settles a transaction; otherwise it stays
// pending and the block is read again over a new connection, which has the metadata of that block.

/** `api` or the same decoration at a block (`await api.at(hash)`). */
export type EventsApi = Pick<ApiPromise, 'events' | 'registry'>;

export interface FinalOutcome {
  status: 'finalized' | 'failed';
  /** The fee that was charged, if the block has its event. */
  fee?: string;
  error?: string;
}

export function dispatchErrorText(api: Pick<ApiPromise, 'registry'>, error: { isModule: boolean; asModule: unknown; toString(): string }): string {
  if (error.isModule) {
    try {
      const meta = api.registry.findMetaError(error.asModule as Parameters<ApiPromise['registry']['findMetaError']>[0]);
      return `${meta.section}.${meta.name}`;
    } catch {
      // An error this metadata does not name is still a failure.
    }
  }
  return error.toString();
}

/** The outcome in the events of one transaction; undefined when there is neither a success nor a failure. */
function outcomeOf(api: EventsApi, events: Array<{ event: any }>, dispatchError?: any): FinalOutcome | undefined {
  const { system, transactionPayment } = api.events as any;
  const failure = dispatchError ?? events.find(({ event }) => system.ExtrinsicFailed?.is(event))?.event.data[0];
  const paid = events.find(({ event }) => transactionPayment?.TransactionFeePaid?.is(event))?.event.data[1]?.toString();
  const fee = paid ? { fee: paid as string } : {};
  if (failure) return { status: 'failed', ...fee, error: dispatchErrorText(api, failure) };
  return events.some(({ event }) => system.ExtrinsicSuccess.is(event)) ? { status: 'finalized', ...fee } : undefined;
}

/** The outcome of a finalized submission; undefined when polkadot.js could not read the block. */
export function submissionOutcome(api: EventsApi, submission: any): FinalOutcome | undefined {
  return submission.internalError ? undefined : outcomeOf(api, submission.events, submission.dispatchError);
}

/**
 * The block as the node sends it. A transaction is found by the hash of its bytes: decoding the block with other metadata
 * could give another hash, and a transaction that is there would count as missing.
 */
export async function findInBlock(api: ApiPromise, blockHash: string, hash: string): Promise<{ index: number; blockNumber: number }> {
  const signed = await api.rpc.chain.getBlock.raw(blockHash) as { block: { header: { number: string }; extrinsics: string[] } } | null;
  if (!signed?.block) throw new Error('The block is not available');
  return { index: signed.block.extrinsics.findIndex((bytes) => blake2AsHex(bytes) === hash), blockNumber: Number(signed.block.header.number) };
}

export interface FinalBlockRead extends FinalOutcome {
  blockHash: string;
  blockNumber: number;
  /** The events of the transaction and the decoration that reads them. */
  events: Array<{ event: any }>;
  at: EventsApi;
  /** The connection that answered (closed by now). */
  node: ApiPromise;
}

/** Reads the outcome from the final block over a new connection. Throws when it cannot be read: the caller tries again later. */
export async function readFinalBlock(connect: () => Promise<ApiPromise>, blockHash: string, hash: string): Promise<FinalBlockRead> {
  const api = await connect();
  try {
    const { index, blockNumber } = await findInBlock(api, blockHash, hash);
    if (index < 0) throw new Error('The transaction is not in the block');
    const at = await api.at(blockHash);
    const records = await at.query.system!.events!() as unknown as Array<{ phase: any; event: any }>;
    const events = records.filter(({ phase }) => phase.isApplyExtrinsic && Number(phase.asApplyExtrinsic.toString()) === index);
    const outcome = outcomeOf(at as unknown as EventsApi, events);
    if (!outcome) throw new Error('Pending reconciliation is temporarily unavailable');
    return { ...outcome, blockHash, blockNumber, events, at: at as unknown as EventsApi, node: api };
  } finally {
    await api.disconnect().catch(() => undefined);
  }
}

/** Each row is marked paid only when its own Transfer event (same sender, recipient and amount) is in the block. */
export function rowStatusFromEvents(api: Pick<ApiPromise, 'events'>, events: Array<{ event: any }>, sender: string, assetId: number | null, transfers: Array<{ accountId: string; amount: bigint }>): { itemsCompleted: number; rowStatus: MultisendRowStatus[] } {
  const itemsCompleted = events.filter(({ event }) => (api.events as any).utility?.ItemCompleted?.is(event)).length;
  const paid: string[] = [];
  for (const { event } of events) {
    if (assetId === null && (api.events as any).balances?.Transfer?.is(event)) {
      const [from, to, amount] = event.data;
      if (from.toHex() === sender) paid.push(`${to.toHex()}:${amount.toString()}`);
    } else if (assetId !== null && (api.events as any).assets?.Transferred?.is(event)) {
      const [id, from, to, amount] = event.data;
      if (Number(id.toString()) === assetId && from.toHex() === sender) paid.push(`${to.toHex()}:${amount.toString()}`);
    }
  }
  const rowStatus = transfers.map(({ accountId, amount }): MultisendRowStatus => {
    const index = paid.indexOf(`${accountId}:${amount.toString()}`);
    if (index < 0) return 'unknown';
    paid.splice(index, 1);
    return 'paid';
  });
  return { itemsCompleted, rowStatus };
}
