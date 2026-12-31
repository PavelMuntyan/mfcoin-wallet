import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { knownBlockTimes, knownBlockWarning } from '../scripts/known-blocks.mjs';

const MAINNET = '0x1a468127d7396489006914e0b82cbf7638f0447b044b41e0b64a456e1be2be7e';
const DAY = 86_400_000;

test('a release build warns when its known block is older than 45 days, and never fails for it', () => {
  // Every entry of the source is read, or an old one would go unnoticed.
  const source = readFileSync('src/background/start-block.ts', 'utf8');
  assert.equal(knownBlockTimes().length, source.match(/\{ number: \d/g).length);
  const time = Date.UTC(2027, 0, 1);
  const blocks = [{ genesis: MAINNET, time }];
  assert.equal(knownBlockWarning(MAINNET, time - DAY, blocks), undefined, 'a clock that is behind');
  assert.equal(knownBlockWarning(MAINNET, time + 45 * DAY, blocks), undefined);
  assert.match(knownBlockWarning(MAINNET.toUpperCase().replace('0X', '0x'), time + 46 * DAY, blocks), /is 46 days old\. Before a new release/);
  assert.equal(knownBlockWarning(`0x${'ee'.repeat(32)}`, time + 400 * DAY, blocks), undefined, 'a private network has none');
  const build = readFileSync('scripts/build.mjs', 'utf8');
  assert.match(build, /if \(production\) \{\n  const warning = knownBlockWarning\([^\n]+\n  if \(warning\) console\.warn\(/);
});
