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
