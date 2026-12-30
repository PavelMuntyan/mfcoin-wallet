import { useEffect, useRef, useState } from 'react';
import { sendChainRequest } from './api';
import type { PublicAccount } from '../shared/accounts';
import type { DigitalAssetEntry, DigitalAssetList } from '../shared/digital-asset-list';
import { EXPLORER_WEB_URL } from '../shared/network';
import { assetDate, assetSummary, assetTitle, hasDigitalAssetsView, imageNote, quantityText, shortId } from './digital-assets-view';

/** Android app only: the Digital Assets this address recorded. Nothing can be created or signed here. */
export default function DigitalAssetsPanel({ account }: { account: PublicAccount }) {
  const [open, setOpen] = useState(false);
  if (!hasDigitalAssetsView()) return null;
  return (
    <details onToggle={(event) => { if (event.target === event.currentTarget) setOpen(event.currentTarget.open); }}>
      <summary>Digital Assets</summary>
      {/* Mounted only while open, and anew for every account: no request before, no list of another account after. */}
      {open && <AssetList key={account.accountId} accountId={account.accountId} />}
    </details>
  );
}

function Preview({ asset, className }: { asset: DigitalAssetEntry; className: string }) {
  const [failed, setFailed] = useState(false);
  if (asset.previewUrl && !failed) {
    return <img className={className} src={asset.previewUrl} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer" onError={() => setFailed(true)} />;
  }
  return <span className={`${className} da-no-image`} aria-hidden={className === 'da-thumb' || undefined}>{className === 'da-thumb' ? '' : imageNote(asset, failed)}</span>;
}

function AssetList({ accountId }: { accountId: string }) {
  const [assets, setAssets] = useState<DigitalAssetEntry[]>();
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [selected, setSelected] = useState<DigitalAssetEntry>();
  const active = useRef(true);
  const returnTo = useRef<string>();

  useEffect(() => {
    active.current = true;
    void load();
    return () => { active.current = false; };
  }, []);

  async function load(cursor?: string) {
    setBusy(true);
    setError('');
    try {
      const { data } = await sendChainRequest<DigitalAssetList>({ type: 'chain.digitalAssets', request: { accountId, cursor } });
      if (!active.current) return;
      setUnavailable(data.status === 'unavailable');
      if (data.status === 'ok') {
        setAssets((shown) => [...(cursor && shown ? shown : []), ...data.page.assets]);
        setNextCursor(data.page.nextCursor);
      }
    } catch (caught) {
      if (active.current) setError(caught instanceof Error ? caught.message : 'Unable to load Digital Assets');
    } finally {
      if (active.current) setBusy(false);
    }
  }

  if (selected) return <AssetDetail asset={selected} onBack={() => { returnTo.current = selected.id; setSelected(undefined); }} />;
  return (
    <div className="da-content">
      {assets?.map((asset) => (
        <button className="da-row" type="button" key={asset.id} onClick={() => setSelected(asset)} ref={(row) => { if (row && returnTo.current === asset.id) { returnTo.current = undefined; row.focus(); } }}>
          <Preview asset={asset} className="da-thumb" />
          <span><strong>{assetTitle(asset)}</strong><small>{assetSummary(asset)}</small><small>{assetDate(asset.timestamp)}</small></span>
          <i aria-hidden="true" />
        </button>
      ))}
      {busy && !assets && <p className="watch-note da-note" role="status">Loading…</p>}
      {error && <p className="form-error" role="alert">{error}</p>}
      {error && <button className="text-button da-back" type="button" disabled={busy} onClick={() => void load(assets ? nextCursor ?? undefined : undefined)}>Try again</button>}
      {!error && nextCursor && <div className="pagination-controls"><button className="load-more" type="button" disabled={busy} onClick={() => void load(nextCursor)}>{busy ? 'Loading…' : 'Show older'}</button></div>}
      {unavailable && <p className="watch-note da-note">The list of Digital Assets is not available here yet. Assets already recorded on the network are not affected.</p>}
      {assets && !assets.length && <p className="watch-note da-note">No Digital Assets from this address yet.</p>}
      <p className="watch-note da-note">New Digital Assets are created on a computer: mf.life/tokens in Chrome. Here you can only view them.</p>
    </div>
  );
}

function AssetDetail({ asset, onBack }: { asset: DigitalAssetEntry; onBack(): void }) {
  const back = useRef<HTMLButtonElement>(null);
  useEffect(() => { back.current?.focus(); }, []);
  const facts: [string, string, string?][] = [];
  if (asset.state === 'ok') facts.push(['Quantity', quantityText(asset.quantity)], ['Licence', asset.license], ...asset.attributes.map(({ name, value }): [string, string] => [name || '—', value || '—']));
  facts.push(['Recorded', assetDate(asset.timestamp, true)]);
  facts.push(asset.contentCid ? ['CID', shortId(asset.contentCid, 7, 5), asset.contentCid] : ['Metadata CID', shortId(asset.metadataCid, 7, 5), asset.metadataCid]);
  facts.push(['SHA-256', shortId(asset.contentSha256, 6, 4), asset.contentSha256]);
  return (
    <div className="da-content">
      <button className="text-button da-back" type="button" ref={back} onClick={onBack}>← All assets</button>
      <Preview asset={asset} className="da-full" />
      <h3>{assetTitle(asset)}</h3>
      {asset.description && <p className="da-text">{asset.description}</p>}
      <dl className="da-facts">{facts.map(([label, value, full], index) => <div key={index}><dt>{label}</dt><dd title={full}>{value}</dd></div>)}</dl>
      <a className="secondary-button" href={`${EXPLORER_WEB_URL}/#/block/${asset.blockNumber}`} target="_blank" rel="noreferrer">Open in Explorer</a>
    </div>
  );
}
