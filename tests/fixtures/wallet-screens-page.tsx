// Test page: the whole wallet page with a fake background. tests/wallet-screens.test.mjs runs `steps` in a real browser.
import { createRoot } from 'react-dom/client';
import App from '../../src/App';
import DappRequestPanel from '../../src/ui/DappRequestPanel';
import { encodeAddress } from '../../src/lib/mfc-address.js';

const hex = (byte: string) => `0x${byte.repeat(32)}`;
const account = (name: string, byte: string, kind = 'seed') => ({ id: name, name, kind, accountId: hex(byte), address: encodeAddress('mfcx', hex(byte)), network: 'mainnet', createdAt: 1 });
const [A, B, WATCHED] = [account('A', '11'), account('B', '12'), account('W', '13', 'watchOnly')];
const TO = encodeAddress('mfcx', hex('33'));
const MFC = 1_000_000_000_000;

let state = { initialized: false, unlocked: false, accounts: [] as ReturnType<typeof account>[], currentAccountId: undefined as string | undefined };
let reviews = 0;
let proof: unknown = { status: 'unproven', reason: 'x' };
let history: unknown[] = [];
let site: { origin: string; accountName: string } | null = { origin: 'https://mf.life', accountName: 'A\u202e\n B' };
const seen: { type: string; request: any }[] = [];
const count = (type: string) => seen.filter((message) => message.type === type).length;
/** A held request answers when `release` is called. */
const held = new Map<string, () => void>();
const release = (type: string) => { held.get(type)?.(); held.delete(type); };
const hold = (type: string) => { held.set(type, () => {}); };

const preview = (request: { sender: string; amount: string }) => ({ recipient: hex('33'), amount: String(Number(request.amount) * MFC), fee: '2000000000', total: String(Number(request.amount) * MFC + 2e9), free: String(9 * MFC), remaining: String(9 * MFC - Number(request.amount) * MFC - 2e9), reviewId: `r${++reviews}`, sender: request.sender, genesis: 'g' });
const done = () => ({ ...preview({ sender: A.accountId, amount: '1.5' }), hash: hex('aa'), blockHash: hex('bb'), status: 'finalized' });
const empty = { nextCursor: null, previousCursor: null, hasOlder: false, hasNewer: false };
const answers: Record<string, (request: any) => unknown> = {
  'chain.balance': () => ({ free: String(9 * MFC), existentialDeposit: '1000000000' }),
  'chain.accountBalances': () => ({}),
  'chain.provenBalance': () => proof,
  'chain.history': () => ({ balanceEvents: history, ...empty }),
  'chain.assetHistory': () => ({ assetEvents: [], ...empty }),
  'chain.assets': () => ({ assets: [], supported: true, truncated: false }),
  'chain.checks': () => [],
  'chain.preview': preview,
  'chain.dropReview': () => null,
  'chain.maxTransfer': () => '8997000000001',
  'chain.transfer': done,
  'chain.assetPreview': ({ sender, input }) => ({ operation: input.operation, assetId: Number(input.assetId), amount: String(Number(input.amount) * 1e6), fee: '1510000000', nativeTotal: input.amount === '6' ? '2510000000' : '1510000000', remaining: String(8 * MFC), name: 'Test', symbol: 'TST', decimals: 6, recipient: hex(input.operation === 'burn' ? '00' : '33'), reviewId: `t${++reviews}`, sender, genesis: 'g' }),
  'chain.assetSubmit': () => ({ operation: 'burn', assetId: 1, hash: hex('dd'), blockHash: hex('bb'), status: 'finalized', fee: '1', stage: 'operation' }),
  'dapp.getPending': () => ({ id: 'x', kind: 'sign', origin: 'https://mf.life', account: { ...A, name: 'A\u202e\n B' }, input: { operation: 'transfer' }, preview: { operation: 'transfer', assetId: 1, amount: '5000000', recipient: hex('33'), fee: '1510000000', nativeTotal: '1510000000', remaining: String(8 * MFC), name: 'Test', symbol: 'TST', decimals: 6 } }),
  'chain.multisendPreview': ({ sender }) => ({ assetId: null, symbol: 'MFC', decimals: 12, count: 1, total: String(MFC), fee: '2000000000', nativeTotal: String(MFC + 2e9), free: String(9 * MFC), remaining: String(8 * MFC), encodedLength: 1, weight: '1', rows: [{ address: TO, accountId: hex('33'), amount: String(MFC) }], warnings: [], reviewId: `m${++reviews}`, sender, genesis: 'g' }),
  'chain.multisendSubmit': () => { throw new Error('must not be signed'); },
  'dapp.getSite': () => site,
  'dapp.disconnect': () => { site = null; return true; }
};
const wallet: Record<string, (request: any) => void> = {
  'wallet.getState': () => {},
  'wallet.createPassword': () => { state = { ...state, initialized: true, unlocked: true }; },
  'accounts.importSeed': ({ name }) => { state = { ...state, accounts: [{ ...A, name }, B, WATCHED], currentAccountId: 'A' }; },
  'accounts.create': () => {},
  'accounts.discardBackup': () => {},
  'accounts.confirmBackup': () => {},
  'accounts.select': ({ id }) => { state = { ...state, currentAccountId: id }; }
};
async function sendMessage(message: { type: string; request: any }) {
  seen.push(message);
  if (held.has(message.type)) await new Promise<void>((resolve) => held.set(message.type, resolve));
  try {
    if (wallet[message.type]) { wallet[message.type]!(message.request); return { ok: true, state, ...(message.type === 'accounts.create' ? { backup: { creationId: `c${count('accounts.create')}`, mnemonic: 'a b c d e f g h i j k l', wordIndexes: [0, 1, 2] } } : {}) }; }
    if (answers[message.type]) return { ok: true, data: answers[message.type]!(message.request) };
    return { ok: false, error: `not in the test: ${message.type}` };
  } catch (error) {
    return { ok: false, error: (error as Error).message };
  }
}
Object.assign(globalThis, {
  MFCoinAndroid: { copySensitive() {}, clearSensitive() {}, setTheme() {} },
  chrome: { runtime: { sendMessage, getManifest: () => ({ version: '0' }), onMessage: { addListener() {}, removeListener() {} } }, storage: { local: { get: async () => ({}) }, session: { get: async () => ({}) } } }
});

const wait = (ms = 60) => new Promise((resolve) => setTimeout(resolve, ms));
const $ = <T extends HTMLElement = HTMLElement>(selector: string) => document.querySelector(selector) as T | null;
const text = (selector: string) => $(selector)?.textContent ?? null;
const button = (label: string) => [...document.querySelectorAll('button')].find((item) => item.textContent === label && item.getClientRects().length) as HTMLButtonElement | undefined;
async function press(label: string) {
  const target = button(label);
  if (!target) throw new Error(`no button «${label}»: ${document.body.innerText.slice(0, 400)}`);
  target.focus();
  target.click();
  await wait();
}
async function type(label: string, value: string) {
  const field = [...document.querySelectorAll('label')].find((item) => item.textContent!.startsWith(label) && item.getClientRects().length)?.querySelector('input, textarea') as HTMLInputElement | undefined;
  if (!field) throw new Error(`no field «${label}»`);
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value')!.set!.call(field, value);
  field.dispatchEvent(new Event('input', { bubbles: true }));
  await wait(20);
}
const values = () => [...document.querySelectorAll<HTMLInputElement>('.send-view input')].map((field) => field.value);
const focused = () => document.activeElement?.textContent;
const choose = async (name: string) => { $('.account-card-switch')!.click(); await wait(); ([...document.querySelectorAll('[role=option]')].find((item) => item.textContent!.startsWith(name)) as HTMLElement).click(); await wait(100); };
const review = async () => { await press('Send'); await type('Recipient', TO); await type('Amount', '1.5'); await press('Review payment'); };
const sign = async () => { await type('Password to sign', 'pw'); await press('Sign and send 1.5 MFC'); };

async function steps() {
  const out: Record<string, unknown> = {};
  await wait(150);
  // First run with a seed phrase.
  out.welcome = [text('h1'), Boolean($('input')), Boolean(button('Lock'))];
  await press('I already have a seed phrase');
  out.password = [text('.field-hint'), text('.form-info')];
  await type('Password', 'test-password-1');
  await type('Confirm', 'test-password-1');
  await press('Create password');
  out.importOpen = [text('.view-header h2'), text('[role=tab][aria-selected=true]'), Boolean(button('← Back')), Boolean(button('Lock'))];
  await type('Account name', 'A');
  await type('Seed phrase', 'only a test');
  await press('Import seed phrase');
  await wait(100);
  out.imported = [text('.form-notice'), text('.account-card-title'), Boolean(button('Send')), text('.add-account')];

  // Back drops the review.
  await review();
  out.review = [text('.view-header h2'), focused(), button('Sign and send 1.5 MFC')?.disabled, [...document.querySelectorAll('.preview-card > p:not(.form-info)')].map((row) => row.firstChild!.textContent!.trim())];
  await type('Password to sign', 'pw');
  await press('← Back');
  out.left = [text('.view-header h2'), values(), Boolean($('.confirm-signing')), seen.at(-1)!.type, seen.at(-1)!.request.reviewId];
  await press('← Back');
  out.home = [Boolean($('.wallet-actions')), focused(), text('.payment-note')];
  await press('Send');
  out.reopened = [Boolean($('.confirm-signing')), values()];
  // An answer that comes after the view was closed is dropped as well.
  hold('chain.preview');
  await press('Review payment');
  await press('← Back');
  release('chain.preview');
  await wait();
  await press('Send');
  out.late = [Boolean($('.confirm-signing')), seen.filter((message) => message.type === 'chain.dropReview').map((message) => message.request.reviewId)];
  out.signedByNow = count('chain.transfer');

  // Max.
  await press('Max');
  out.max = [values()[1], Boolean($('.form-error'))];
  await type('Amount', '');
  answers['chain.maxTransfer'] = () => { throw new Error('Insufficient MFC for the fee and the existential deposit'); };
  await press('Max');
  out.maxTooSmall = [values()[1], text('.form-error')];
  answers['chain.maxTransfer'] = () => { throw new Error('MFCoin Main Net RPC did not respond. Try again in a moment.'); };
  await press('Max');
  out.maxOffline = [values()[1], text('.form-error')];

  // A payment on its way, seen from the main screen, after a switch of the account, and its result.
  await type('Amount', '1.5');
  await press('Review payment');
  hold('chain.transfer');
  await sign();
  out.signing = text('.transaction-progress');
  await press('← Back');
  await press('← Back');
  out.pendingOnMain = text('.payment-note');
  await choose('B');
  out.other = [text('.account-card-title'), text('.payment-note')];
  await choose('A');
  out.backOnA = [text('.account-card-title'), text('.payment-note')];
  $('.payment-note')!.click();
  await wait();
  out.resumed = [text('.transaction-progress'), Boolean(button('Review payment'))];
  await press('← Back');
  release('chain.transfer');
  await wait(150);
  out.resultOnMain = text('.payment-note');
  $('.payment-note')!.click();
  await wait();
  out.result = [text('.transaction-result > span'), $('.transaction-link')?.getAttribute('href')];
  await press('Back to the wallet');
  out.after = [text('.payment-note'), count('chain.transfer')];
  // A wrong password, with the review left meanwhile: said on the main screen, and the review is dropped.
  answers['chain.transfer'] = () => { throw new Error('Incorrect password'); };
  await review();
  hold('chain.transfer');
  await sign();
  await press('← Back');
  await press('← Back');
  release('chain.transfer');
  await wait(100);
  out.wrongPassword = [text('.payment-note'), seen.filter((message) => message.type === 'chain.dropReview').at(-1)!.request.reviewId === `r${reviews}`];
  // Any transaction of the account that the history calls pending.
  history = [{ id: 'p', sender: A.accountId, recipient: hex('33'), amount: '1', fee: '1', hash: hex('cc'), blockHash: null, status: 'pending', timestamp: 1 }];
  await choose('B');
  await choose('A');
  out.pendingInHistory = text('.payment-note');
  history = [];

  // A failed payment whose fee the Explorer already lists, a pending one with the fee only, then with its own movement.
  const entry = (change: object) => ({ id: 'f', sender: A.accountId, recipient: null, amount: '2000000000', fee: '2000000000', hash: hex('aa'), blockHash: hex('bb'), kind: 'withdraw', status: 'finalized', timestamp: 1, ...change });
  const movement = entry({ id: 't', kind: 'transfer', recipient: hex('33'), amount: String(1.5 * MFC) });
  const shownResult = () => [text('.transaction-result > span'), $('.transaction-result')?.className.includes('is-failed') ?? null, text('.send-view .form-error'), Boolean($('.transaction-progress'))];
  const fresh = async () => { for (let i = 0; i < 2; i += 1) { await choose('B'); await choose('A'); } };
  await fresh();
  const wrongPassword = answers['chain.transfer']!;
  out.failed = [];
  for (const rows of [[entry({})], [movement, entry({})]]) {
    history = rows;
    answers['chain.transfer'] = () => ({ ...done(), status: 'failed', error: 'balances.LiquidityRestrictions' });
    await review();
    await sign();
    await wait(100);
    (out.failed as unknown[]).push(shownResult());
    await press('Back to the wallet');
  }
  // To the own address: there is no movement, the entry of this device settles it.
  const self = entry({ id: undefined, kind: undefined, recipient: A.accountId, amount: String(1.5 * MFC) });
  history = [self];
  answers['chain.transfer'] = () => ({ ...done(), recipient: A.accountId, status: 'pending', blockHash: null });
  await review();
  await sign();
  await wait(100);
  out.self = shownResult();
  await press('Back to the wallet');
  await fresh();
  out.pendingResult = [];
  for (const rows of [[entry({})], [{ ...movement, recipient: hex('44') }, entry({})], [movement, entry({})], [{ ...movement, kind: undefined, status: 'failed' }, entry({})]]) {
    history = rows;
    answers['chain.transfer'] = () => ({ ...done(), status: 'pending', blockHash: null });
    await review();
    await sign();
    await wait(100);
    (out.pendingResult as unknown[]).push(shownResult());
    await press('Back to the wallet');
    // Seen once after the switch, then forgotten: the next one starts from the form.
    await fresh();
  }
  history = [];
  answers['chain.transfer'] = wrongPassword;

  // The alarm stands above the balance and stays in the other views.
  proof = { status: 'alarm' };
  await choose('B');
  const above = (first: string, second: string) => Boolean($(first)!.compareDocumentPosition($(second)!) & Node.DOCUMENT_POSITION_FOLLOWING);
  out.alarm = [above('.proven-alarm', '.balance-line')];
  await press('Send');
  (out.alarm as boolean[]).push(Boolean($('.proven-alarm')), Boolean($('.balance-line')));
  proof = { status: 'unproven', reason: 'x' };

  // The Back button of Android: one step at a time, and the page history is empty at the end.
  await type('Recipient', TO);
  await type('Amount', '1');
  await press('Review payment');
  const depth = () => (globalThis.history.state as { walletStep?: number } | null)?.walletStep ?? 0;
  out.back = [[text('.view-header h2'), depth()]];
  for (let step = 0; step < 2; step++) {
    globalThis.history.back();
    await wait(150);
    (out.back as unknown[]).push([text('.view-header h2'), depth()]);
  }
  await press('Receive');
  await press('← Back');
  await wait(150);
  (out.back as unknown[]).push([text('.view-header h2'), depth(), focused()]);

  await press('Receive');
  out.receive = [text('.full-address'), text('.receive-content .form-info'), [...document.querySelectorAll('.chain-panel > details .full-address')].map((item) => item.textContent)];
  await press('← Back');
  await choose('W');
  out.watchOnly = [Boolean(button('Send')), Boolean(button('Receive')), text('.account-card-meta'), text('.wallet-actions ~ .watch-note')];
  $('.account-card-switch')!.click();
  await wait();
  $('.add-account-option')!.click();
  await wait();
  out.add = [text('.view-header h2'), focused(), text('[role=tab][aria-selected=true]')];
  await press('← Back');
  out.addClosed = [document.activeElement?.className, Boolean($('.add-account'))];

  // Burning tokens: the word belongs to one review.
  await choose('A');
  const open = async (selector: string) => { ($(selector) as HTMLDetailsElement).open = true; await wait(100); };
  await open('.assets-panel');
  ([...document.querySelectorAll('.asset-operations [role=tab]')].find((item) => item.textContent === 'Burn') as HTMLElement).click();
  await wait();
  await type('Asset ID', '1');
  await type('Amount', '5');
  await press('Review operation');
  const card = () => [...document.querySelectorAll('.assets-panel .preview-card > p')].map((row) => row.textContent);
  const word = () => ($('.assets-panel .confirm-signing input') as HTMLInputElement | null)?.value;
  out.burn = [text('.assets-panel .burn-warning'), text('.assets-panel .confirmation-address'), card()];
  await type('Password to sign', 'pw');
  out.burnLocked = [button('Burn 5 TST')?.disabled, button('Burn 5 TST')?.className];
  await type('Type BURN', 'burn');
  (out.burnLocked as unknown[]).push(button('Burn 5 TST')?.disabled);
  await type('Type BURN', 'BURN');
  (out.burnLocked as unknown[]).push(button('Burn 5 TST')?.disabled);
  await type('Amount', '6');
  await press('Review operation');
  await type('Password to sign', 'pw');
  out.burnAgain = [word(), button('Burn 6 TST')?.disabled, card().map((row) => row!.split('  ')[0])];
  await type('Type BURN', 'BURN');
  await press('Burn 6 TST');
  const { burn } = seen.filter((message) => message.type === 'chain.assetSubmit').at(-1)!.request;
  out.burnSent = [count('chain.assetSubmit'), burn.word, burn.amount, burn.reviewId === `t${reviews}`];
  await press('Send');
  await press('← Back');

  // Settings: no site can connect here, then the same in the browser extension.
  await open('.settings-panel');
  out.noSites = [[...document.querySelectorAll('.settings-panel h3')].map((item) => item.textContent), count('dapp.getSite')];
  Object.assign((globalThis as any).chrome, { sidePanel: { open: async () => {} } });
  await press('Receive');
  await press('← Back');
  await open('.settings-panel');
  out.site = [text('.settings-panel h3'), text('.connected-site h4'), text('.connected-site p'), text('.connected-site + p')];
  await press('Disconnect');
  out.siteGone = [seen.at(-1)!.type, seen.at(-1)!.request.origin, Boolean($('.connected-site')), [...document.querySelectorAll('.settings-panel section:first-child > p')].map((item) => item.textContent), focused()];

  // «Incorrect password» does not stay on the form, and an edit ends the error of the form.
  await review();
  await sign();
  out.stale = [text('.preview-card .form-error')];
  await press('← Back');
  (out.stale as unknown[]).push(text('.view-header h2'), text('.send-view .form-error'));
  await press('Max');
  (out.stale as unknown[]).push(Boolean(text('.send-view .form-error')));
  await type('Amount', '2');
  (out.stale as unknown[]).push(text('.send-view .form-error'));
  await press('← Back');

  // A biometric prompt over a token or batch review, answered after another view covered it.
  const prompts: string[] = [];
  Object.assign(globalThis, { MFCoinBiometric: { getStatus: () => JSON.stringify({ available: true, enabled: true }), unlock: (id: string) => { prompts.push(id); } } });
  const answer = async () => { globalThis.MFCoinBiometricCallback(prompts.at(-1)!, JSON.stringify({ ok: true, password: 'pw' })); await wait(100); };
  const reviewToken = async () => {
    await open('.assets-panel');
    ([...document.querySelectorAll('.asset-operations [role=tab]')].find((item) => item.textContent === 'Send') as HTMLElement).click();
    await wait();
    await type('Asset ID', '1');
    await type('Amount', '5');
    await type('Recipient', TO);
    await press('Review operation');
    await wait();
  };
  const dropped = () => seen.filter((message) => message.type === 'chain.dropReview').at(-1)?.request.reviewId === `${lastKind}${reviews}`;
  let lastKind = 't';
  const signedBefore = count('chain.assetSubmit');
  await reviewToken();
  await press('Sign and send with biometrics');
  await press('Send');
  out.covered = [prompts.length, dropped()];
  await answer();
  (out.covered as unknown[]).push(count('chain.assetSubmit') - signedBefore);
  await press('← Back');
  (out.covered as unknown[]).push(Boolean($('.assets-panel .preview-card')));
  await reviewToken();
  const views = [depth()];
  globalThis.history.back();
  await wait(150);
  out.tokenBack = [...views, depth(), Boolean($('.assets-panel .preview-card')), dropped()];
  // An answer that comes when the panel is covered.
  await type('Amount', '6');
  hold('chain.assetPreview');
  await press('Review operation');
  await press('Receive');
  release('chain.assetPreview');
  await wait();
  await press('← Back');
  out.tokenLate = [Boolean($('.assets-panel .preview-card')), dropped()];
  lastKind = 'm';
  const batch = $('.multisend-panel') as HTMLDetailsElement;
  batch.open = true;
  await wait();
  const fields = batch.querySelectorAll<HTMLInputElement>('form input');
  for (const [index, value] of [TO, '1'].entries()) {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(fields[index]!, value);
    fields[index]!.dispatchEvent(new Event('input', { bubbles: true }));
    await wait(20);
  }
  (batch.querySelector('form [type=submit]') as HTMLElement).click();
  await wait(100);
  out.batchFee = [...batch.querySelectorAll('.preview-card > p')].map((row) => row.textContent).find((row) => /fee/i.test(row!));
  await press('Sign and send to 1 with biometrics');
  await press('Send');
  await answer();
  out.batchCovered = [prompts.length, dropped(), count('chain.multisendSubmit')];
  await press('← Back');

  // The backup of a new account: leaving it forgets the seed; while the account is being created Back does nothing.
  const addAccount = async () => { $('.account-card-switch')!.click(); await wait(); $('.add-account-option')!.click(); await wait(); await press('Create account'); };
  await addAccount();
  await press('← Back');
  out.backupLeft = [seen.filter((message) => message.type === 'accounts.discardBackup').map((message) => message.request.creationId), text('.add-account .form-info')];
  await press('Create account');
  await press('I wrote down the seed phrase');
  for (const [index, value] of ['a', 'b', 'c'].entries()) await type(`Word #${index + 1}`, value);
  hold('accounts.confirmBackup');
  await press('Verify backup and create account');
  const creating = () => [text('.view-header h2'), depth(), /was not created/.test(document.body.innerText)];
  out.creating = [creating()];
  for (let step = 0; step < 2; step++) {
    globalThis.history.back();
    await wait(150);
    (out.creating as unknown[]).push(creating());
  }
  release('accounts.confirmBackup');
  await wait(150);
  out.created = [text('.form-notice'), depth(), count('accounts.discardBackup')];

  // The token request of a site.
  createRoot(document.getElementById('root')!.appendChild(document.createElement('div'))).render(<DappRequestPanel id="x" state={state as never} />);
  await wait(200);
  out.request = [[...document.querySelectorAll('.token-request > .confirmation-address')].map((box) => [box.firstChild!.textContent, box.lastChild!.textContent]), [...document.querySelectorAll('.token-request .preview-card > p')].map((row) => row.textContent)];
  out.requestWarning = [text('.token-request .burn-warning')];
  const asked = answers['dapp.getPending']!({}) as any;
  for (const operation of ['burn', 'transfer']) {
    answers['dapp.getPending'] = () => ({ ...asked, preview: { ...asked.preview, operation, recipient: hex('00') } });
    const place = document.getElementById('root')!.appendChild(document.createElement('div'));
    createRoot(place).render(<DappRequestPanel id={operation} state={state as never} />);
    await wait(200);
    (out.requestWarning as unknown[]).push([place.querySelector('.burn-warning')?.textContent, /Type BURN/.test(place.textContent!)]);
  }
  return out;
}

createRoot(document.getElementById('root')!).render(<App />);
void steps().catch((error) => ({ failure: String(error?.stack || error) })).then((out) => {
  document.body.innerHTML = '<pre id="result"></pre>';
  document.getElementById('result')!.textContent = btoa(unescape(encodeURIComponent(JSON.stringify(out))));
});
