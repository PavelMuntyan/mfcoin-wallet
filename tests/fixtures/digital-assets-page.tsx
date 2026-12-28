// Test page: the real section with a fake background. tests/digital-assets-view.test.mjs runs `steps`; with ?shot=… the
// page only shows one state (list, detail, empty, error, offline, unavailable, hidden) for a screenshot.
import { createRoot } from 'react-dom/client';
import DigitalAssetsPanel from '../../src/ui/DigitalAssetsPanel';
import { LIST_OFFLINE, LIST_UNUSABLE } from '../../src/background/digital-asset-list';
import type { DigitalAssetEntry } from '../../src/shared/digital-asset-list';

const query = new URLSearchParams(location.search);
const shot = query.get('shot');
const theme = query.get('theme') || 'dark';
const picture = (sky: string, sun: string, hill: string, x: number, peak: number) => `data:image/svg+xml;utf8,${encodeURIComponent(`<svg xmlns='http://www.w3.org/2000/svg' width='300' height='300' viewBox='0 0 300 300'><rect width='300' height='300' fill='${sky}'/><circle cx='${x}' cy='120' r='80' fill='${sun}'/><path d='M0 230 L110 ${peak} L190 210 L300 ${peak} V300 H0Z' fill='${hill}'/></svg>`)}`;
const entry = (id: number, change: Partial<DigitalAssetEntry> = {}): DigitalAssetEntry => ({
  id: String(id), state: 'ok', name: `Asset ${id}`, description: '', attributes: [], quantity: 1, license: 'CC0 1.0',
  contentCid: `bafkrei${'a'.repeat(47)}q4x7a`, metadataCid: `bafkrei${'b'.repeat(52)}`, contentSha256: `9f31c0${'0'.repeat(54)}77be`,
  previewUrl: null, blockNumber: 412_000 + id, timestamp: new Date(2026, 11, 28, 17, 40).getTime(), ...change
});
const HARBOUR = entry(3, { name: 'Evening harbour', description: 'The old harbour just before the lights go on.', quantity: 5, license: 'CC BY 4.0', attributes: [{ name: 'Colour', value: 'Blue' }, { name: 'Place', value: 'Limassol' }], previewUrl: picture('#24344d', '#f2b950', '#0f1b2d', 90, 150) });
const LIST = [HARBOUR,
  entry(2, { name: 'Morning over the pines', previewUrl: picture('#c9dfd4', '#fff3c4', '#3c6b55', 150, 130) }),
  entry(1, { name: 'Signal No. 7', quantity: 20, license: 'All rights reserved', timestamp: new Date(2026, 11, 27, 12).getTime(), previewUrl: picture('#3b1f3f', '#e2574c', '#170d1b', 180, 120) })];
const HIDDEN = [entry(9, { state: 'hidden', name: '', quantity: null, license: '', contentCid: null }), entry(8, { state: 'pending', name: '', quantity: null, license: '', contentCid: null }), HARBOUR];

const requests: { accountId: string; cursor?: string }[] = [];
let answer: (request: { accountId: string; cursor?: string }) => Promise<unknown> = async () => {
  if (shot === 'offline') return { ok: false, error: LIST_OFFLINE };
  if (shot === 'error') return { ok: false, error: LIST_UNUSABLE };
  if (shot === 'unavailable') return { ok: true, data: { status: 'unavailable' } };
  return page(shot === 'empty' ? [] : shot === 'hidden' ? HIDDEN : LIST);
};
const page = (assets: DigitalAssetEntry[], nextCursor: string | null = null) => ({ ok: true, data: { status: 'ok', page: { assets, nextCursor } } });
Object.assign(globalThis, {
  chrome: { runtime: { sendMessage: (message: { type: string; request: { accountId: string; cursor?: string } }) => { if (message.type !== 'chain.digitalAssets') throw new Error(message.type); requests.push(message.request); return answer(message.request); } } }
});
if (!query.has('chrome')) Object.assign(globalThis, { MFCoinAndroid: { copySensitive() {}, clearSensitive() {}, setTheme() {} } });

document.documentElement.classList.add('web-wallet');
document.documentElement.dataset.theme = theme;
const root = createRoot(document.getElementById('root')!);
const show = (accountId: string) => root.render(
  <main className="wallet-shell" data-theme={theme}><section className="chain-panel">
    <details><summary>Send MFC</summary></details><details><summary>Community assets</summary></details>
    <DigitalAssetsPanel account={{ id: accountId, accountId } as never} />
    <details><summary>History</summary></details><details><summary>Settings</summary></details>
  </section></main>
);
const wait = (ms = 40) => new Promise((resolve) => setTimeout(resolve, ms));
const section = () => [...document.querySelectorAll('details')].find((item) => item.firstElementChild?.textContent === 'Digital Assets');
const text = () => section()?.querySelector('.da-content')?.textContent ?? '';
const rows = () => [...document.querySelectorAll('.da-row strong')].map((item) => item.textContent);
const button = (label: string) => [...document.querySelectorAll('button')].find((item) => item.textContent === label) as HTMLButtonElement;

async function steps() {
  const seen: Record<string, unknown> = {};
  show('A');
  await wait();
  seen.section = Boolean(section());
  seen.order = [...document.querySelectorAll('.chain-panel > details > summary')].map((item) => item.textContent);
  if (!section()) return seen;
  seen.requestsWhileClosed = requests.length;

  // Account A answers only after the switch to B.
  let late: (value: unknown) => void = () => {};
  answer = ({ accountId }) => accountId === 'A' ? new Promise((resolve) => { late = resolve; }) : Promise.resolve(page([entry(20, { name: 'Of B' })]));
  section()!.open = true;
  await wait();
  seen.loading = text().startsWith('Loading…');
  show('B');
  await wait();
  late(page([entry(10, { name: 'Of A' })]));
  await wait();
  seen.afterSwitch = rows();
  seen.asked = requests.map(({ accountId }) => accountId);

  // Older page: first a lost connection, then the answer.
  let online = false;
  answer = async ({ cursor }) => !cursor ? page([entry(5), entry(4)], '412004-0-0') : online ? page([entry(3)]) : { ok: false, error: LIST_OFFLINE };
  show('C');
  await wait();
  button('Show older').click();
  await wait();
  seen.offline = [rows(), document.querySelector('[role=alert]')?.textContent];
  online = true;
  button('Try again').click();
  await wait();
  seen.paged = [rows(), Boolean(document.querySelector('[role=alert]')), requests.at(-1)?.cursor, Boolean(button('Show older'))];

  // A name with markup stays text; a preview that fails becomes a note.
  answer = async () => page([entry(7, { name: '<img src=x onerror=alert(1)>', description: '<b>one</b>\ntwo', previewUrl: 'data:image/webp;base64,AAAA' })]);
  show('D');
  await wait();
  (document.querySelector('.da-row') as HTMLButtonElement).click();
  await wait(150);
  const link = document.querySelector('.da-content a') as HTMLAnchorElement;
  seen.detail = [document.querySelector('.da-content h3')?.textContent, document.querySelector('.da-text')?.textContent, document.querySelectorAll('.da-content img, .da-content b').length, document.querySelector('.da-full')?.textContent];
  seen.link = [link.getAttribute('href'), link.target, link.rel];
  button('← All assets').click();
  await wait();
  seen.back = [rows().length, document.activeElement?.className];

  answer = async () => ({ ok: true, data: { status: 'unavailable' } });
  show('E');
  await wait();
  seen.unavailable = [text(), Boolean(document.querySelector('[role=alert]'))];
  answer = async () => page([]);
  show('F');
  await wait();
  seen.empty = text();
  return seen;
}

void (async () => {
  if (!shot) {
    const seen = await steps().catch((error) => ({ failure: String(error?.stack || error) }));
    document.body.innerHTML = '<pre id="result"></pre>';
    document.getElementById('result')!.textContent = btoa(unescape(encodeURIComponent(JSON.stringify(seen))));
    return;
  }
  show('A');
  await wait();
  section()!.open = true;
  await wait();
  if (shot === 'detail') { (document.querySelector('.da-row') as HTMLButtonElement).click(); await wait(); (document.activeElement as HTMLElement).blur(); }
})();
