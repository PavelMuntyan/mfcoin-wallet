import { GENESIS_HASH } from '../shared/network';

/**
 * A block each public network had at a known time. A signature is held as pending until its last block is final, so a node
 * that names a far too high start block would hold the account for as long. Part of the release, with no memory of its own:
 * the limit is the same for a new wallet, after months without use and while finality stands still.
 */
const KNOWN_BLOCKS: Record<string, { number: number; time: number }> = {
  '0x1a468127d7396489006914e0b82cbf7638f0447b044b41e0b64a456e1be2be7e': { number: 470_469, time: Date.UTC(2026, 11, 31, 1, 53) },
  '0xfb9eb1e056d815df2090d33f049d1e823430eb7d700cc12eb6949acac470382a': { number: 306_453, time: Date.UTC(2026, 11, 31, 1, 53) }
};
/** Blocks come every 6 s on average. */
const FASTEST_BLOCK_MS = 5_000;
/** Three days of blocks, for a time in which they come faster and for a clock that is behind. */
const SPARE_BLOCKS = 43_200;

/** The highest block the network can have by now; undefined for a network of a private build. */
export function highestBlock(now: number, genesis = GENESIS_HASH): number | undefined {
  const known = KNOWN_BLOCKS[genesis.toLowerCase()];
  return known && known.number + Math.floor(Math.max(0, now - known.time) / FASTEST_BLOCK_MS) + SPARE_BLOCKS;
}

/**
 * `best` was asked after `start`, so one node has no lower one. An address with several nodes behind it can: the second answer
 * may come from a node that is a little behind. The next try is then fine.
 */
export function assertStartBlock(start: number, best: number, now = Date.now(), genesis = GENESIS_HASH): void {
  if (start > best || start > (highestBlock(now, genesis) ?? Infinity)) {
    throw new Error('Nothing was signed: the start block is one the network should not have yet. Check the date of this device, then try again. If this stays, the RPC node may be wrong.');
  }
}
