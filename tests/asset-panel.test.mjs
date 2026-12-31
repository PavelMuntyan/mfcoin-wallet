import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const panel = readFileSync('src/ui/AssetPanel.tsx', 'utf8');
const styles = readFileSync('public/styles.css', 'utf8');

test('mobile asset history renders only five compact rows with Explorer copy feedback', () => {
  assert.ok(panel.includes('history.slice(0, 5).map'));
  assert.ok(panel.includes('className="history-row"'));
  assert.ok(panel.includes('className="history-amount"'));
  assert.ok(panel.includes('`${EXPLORER_WEB_URL}/#/tx/${entry.hash}`'));
  assert.ok(panel.includes('navigator.clipboard.writeText(url)'));
  assert.ok(panel.includes("document.execCommand('copy')"));
  assert.ok(panel.includes('Link copied'));
  assert.ok(styles.includes('.history-copy-feedback'));
  assert.ok(styles.includes('bottom: calc(100% + 7px)'));
});

test('asset signing shows immediate progress and a finalized result', () => {
  assert.ok(panel.includes('setSigning(true)'));
  assert.ok(panel.includes('setSigning(false)'));
  assert.ok(panel.includes('className="transaction-state" role="status"'));
  assert.ok(panel.includes('className="transaction-spinner"'));
  assert.ok(panel.includes('Signing and sending. Awaiting finalization'));
  assert.ok(panel.includes("setNotice(metadataId ? 'Asset metadata finalized'"));
  assert.ok(panel.includes('{result.status}:'));
});

test('a fee answer for a token form that was edited meanwhile is not shown', () => {
  assert.ok(/function editForm[^}]*formRevision\.current \+= 1;\n\s+update\(\);\n\s+setPreview\(undefined\);/.test(panel));
  assert.ok(/function changeOperation\([^)]*\) \{\n\s+formRevision\.current \+= 1;/.test(panel));
  const calculate = panel.slice(panel.indexOf('async function calculate('), panel.indexOf('async function reviewMetadata('));
  assert.ok(calculate.includes('revision === formRevision.current'));
  assert.ok(calculate.includes('if (current()) setPreview(response.data);'));
  assert.ok(/catch \(caught\) \{\n\s+if \(current\(\)\) \{/.test(calculate));
  // The button comes back even when the answer is dropped.
  assert.ok(calculate.includes('if (generation === requestGeneration.current) setBusy(false);'));
  for (const field of ['setName', 'setSymbol', 'setDecimals', 'setAssetId', 'setAmount', 'setRecipient']) assert.ok(panel.includes(`editForm(() => ${field}(`), field);
});

test('another account never inherits the disabled buttons of a calculation or a signature', () => {
  for (const [file, second] of [['AssetPanel', 'setSigning(false);'], ['ChainPanel', 'setSubmitting(false);'], ['MultisendPanel', 'setSubmitting(false);']]) {
    const source = readFileSync(`src/ui/${file}.tsx`, 'utf8');
    const end = source.indexOf('}, [account.id]);');
    const effect = source.slice(source.lastIndexOf('useEffect(() => {', end), end);
    assert.ok(effect.includes('setBusy(false);') && effect.includes(second) && effect.includes('setPreview(undefined);'), file);
  }
});
