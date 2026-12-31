import { useEffect, useRef, useState } from 'react';
import type { ConnectedSite as Site } from '../shared/dapp';
import { cleanText } from '../shared/text';
import { sendDappRequest } from './dapp-api';
import { friendlyError } from './messages';

/** A site can connect only to the browser extension: the Android app and the web build have no provider. */
export const sitesCanConnect = (): boolean => typeof chrome !== 'undefined' && typeof chrome.sidePanel?.open === 'function';

const host = (origin: string) => origin.replace(/^https:\/\//, '');

/** `open`: Settings are open; the connection can change in another window, so it is read each time. */
export default function ConnectedSite({ open }: { open: boolean }) {
  /** undefined: not known yet; null: nothing is connected. */
  const [site, setSite] = useState<Site | null>();
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    if (!open) return;
    let active = true;
    setError('');
    setNotice('');
    sendDappRequest<Site | null>('dapp.getSite', {})
      .then((value) => { if (active) setSite(value); })
      .catch((caught) => { if (active) { setSite(undefined); setError(caught instanceof Error ? caught.message : 'Unable to read the connected site'); } });
    return () => { active = false; };
  }, [open]);

  async function disconnect() {
    if (!site) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await sendDappRequest('dapp.disconnect', { origin: site.origin });
      setSite(null);
      setNotice(`${host(site.origin)} is disconnected.`);
      // The button is gone.
      heading.current?.focus();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Unable to disconnect the site');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section>
      <h3 ref={heading} tabIndex={-1}>Connected site</h3>
      {site && (
        <>
          <div className="biometric-setting connected-site">
            <div>
              <h4>{host(site.origin)}</h4>
              <p>Account “{cleanText(site.accountName)}”</p>
            </div>
            <button className="secondary-button" type="button" disabled={busy} onClick={disconnect}>Disconnect</button>
          </div>
          <p>The site sees the address, name and type of this account and the date you added it. It sees other accounts only if you choose them in its account request. Every transaction still needs your password or biometrics. No other site can connect.</p>
        </>
      )}
      {site === null && <p>No site is connected. Only mf.life can ask to connect, and you approve it here in the wallet.</p>}
      {error && <p className="form-error" role="alert">{friendlyError(error)}</p>}
      {notice && <p className="form-notice" role="status">{notice}</p>}
    </section>
  );
}
