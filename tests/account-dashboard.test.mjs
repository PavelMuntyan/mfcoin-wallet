import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const dashboard = readFileSync('src/ui/AccountDashboard.tsx', 'utf8');
const panel = readFileSync('src/ui/ChainPanel.tsx', 'utf8');

test('account dashboard copies the public AccountId hex for mining without exposing secrets', () => {
  assert.ok(panel.includes('<summary>For miners: AccountId (Hex)</summary>'));
  assert.ok(panel.includes('value={account.accountId} label="Copy AccountId (Hex)"'));
  // On the main screen only the address can be copied.
  assert.deepEqual((dashboard + panel).match(/<CopyButton [^>]*value=\{[^}]+\}/g).map((part) => part.match(/value=\{([^}]+)\}/)[1]), ['current.address', 'account.address', 'account.accountId']);
});
