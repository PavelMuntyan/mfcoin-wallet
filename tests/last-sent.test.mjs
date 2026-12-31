import test, { before } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { build } from 'esbuild';

let lastSent;
before(async () => {
  const outfile = join(process.env.MFC_TEST_BUILD, 'last-sent.cjs');
  await build({ entryPoints: ['src/ui/last-sent.ts'], outfile, bundle: true, platform: 'node', format: 'cjs', logLevel: 'error' });
  ({ lastSent } = createRequire(import.meta.url)(outfile));
});

test('a signed transaction is still there for its account after another one was shown', async () => {
  const sent = lastSent();
  let done;
  const run = sent.start('A', new Promise((resolve) => { done = resolve; }));
  assert.equal(sent.of('B'), undefined, 'nothing of A on B');
  assert.equal(sent.of('A'), run, 'still running');
  done({ hash: '0x01' });
  assert.deepEqual(await sent.of('A'), { data: { hash: '0x01' } }, 'and its result');
  sent.forget('A');
  assert.equal(sent.of('A'), undefined);
  const failure = new Error('refused');
  assert.deepEqual(await sent.start('B', Promise.reject(failure)), { failure }, 'a failure is an answer too');
});

test('another account starts with empty fields and with the transaction it has on its way', () => {
  for (const [file, fields] of [
    ['ChainPanel', ["setRecipient('')", "setAmount('')"]],
    ['AssetPanel', ["setAssetId('')", "setAmount('')", "setRecipient('')", "setName('')", "setSymbol('')"]],
    ['MultisendPanel', ["setRows([{ key: nextKey.current++, address: '', amount: '' }])", "setCsv('')"]]
  ]) {
    const source = readFileSync(`src/ui/${file}.tsx`, 'utf8');
    const start = source.indexOf('  useEffect(() => {\n    ', source.indexOf('export default function'));
    const effect = source.slice(start, source.indexOf('}, [account.id]);', start));
    for (const part of [...fields, 'formRevision.current += 1;', "returned.current = '';", 'sent.of(account.id)', 'void follow(run, ']) assert.ok(effect.includes(part), `${file}: ${part}`);
    const follow = source.slice(source.indexOf('async function follow('), source.indexOf('const errorMessage'));
    // An error may mean that another transaction is on its way: the history is read again.
    assert.match(follow.slice(follow.indexOf('} catch (caught) {')), /await (loadHistory\(undefined, generation\)|onSent\(\)|refresh\(generation\));/, file);
    assert.match(source, /type="submit" disabled=\{busy \|\| (submitting|signing) \|\| hasPending/, file);
  }
});
