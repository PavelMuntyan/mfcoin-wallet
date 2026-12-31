import { readFileSync } from 'node:fs';

const MAX_AGE_DAYS = 45;

/** The times of KNOWN_BLOCKS in src/background/start-block.ts. */
export function knownBlockTimes(source = readFileSync('src/background/start-block.ts', 'utf8')) {
  return [...source.matchAll(/'(0x[0-9a-f]{64})': \{ number: [\d_]+, time: Date\.UTC\(([\d, ]+)\) \}/g)]
    .map(([, genesis, time]) => ({ genesis, time: Date.UTC(...time.split(',').map(Number)) }));
}

/**
 * What a release build says about old known blocks: the limit for a start block gets wider with their age. Only a warning,
 * so an old tag still builds, and to the same files.
 */
export function knownBlockWarning(genesis, now, blocks = knownBlockTimes()) {
  const known = blocks.find((block) => block.genesis === genesis.toLowerCase());
  if (!known) return undefined;
  const days = Math.floor((now - known.time) / 86_400_000);
  return days > MAX_AGE_DAYS
    ? `The known block in src/background/start-block.ts is ${days} days old. Before a new release, take a newer final block and its time.`
    : undefined;
}
