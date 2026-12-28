import { encodeAddress } from '../lib/mfc-address.js';
import { DIGITAL_ASSET_PAGE, isDigitalAssetCursor, parseDigitalAssetPage, type DigitalAssetList } from '../shared/digital-asset-list';
import { ADDRESS_HRP, EXPLORER_API_URL } from '../shared/network';

const MAX_ANSWER_CHARS = 2_000_000;
const TIMEOUT_MS = 10_000;

export const LIST_OFFLINE = 'Cannot reach the MFCoin Explorer. Check your internet connection and try again.';
export const LIST_BUSY = 'The MFCoin Explorer does not answer right now. Try again in a minute.';
export const LIST_UNUSABLE = 'The MFCoin Explorer sent an answer that the wallet cannot check, so it is not shown. Try again later.';

/** Digital Assets recorded by this account, newest first. Read only: a public list for a public address. */
export async function listDigitalAssets(accountId: string, cursor?: string): Promise<DigitalAssetList> {
  if (cursor !== undefined && !isDigitalAssetCursor(cursor)) throw new Error('Invalid cursor');
  const address = encodeAddress(ADDRESS_HRP, accountId);
  const params = new URLSearchParams({ limit: String(DIGITAL_ASSET_PAGE), ...(cursor ? { cursor } : {}) });
  let status: number;
  let body: string;
  try {
    const response = await fetch(`${EXPLORER_API_URL}/accounts/${address}/digital-assets?${params}`, {
      headers: { Accept: 'application/json' },
      credentials: 'omit',
      redirect: 'error',
      signal: (AbortSignal as unknown as { timeout(milliseconds: number): AbortSignal }).timeout(TIMEOUT_MS)
    });
    status = response.status;
    body = status === 200 ? await response.text() : '';
  } catch {
    throw new Error(LIST_OFFLINE);
  }
  // An Explorer without this list answers 404; an account without assets gets an empty list.
  if (status === 404) return { status: 'unavailable' };
  if (status !== 200) throw new Error(LIST_BUSY);
  try {
    if (body.length > MAX_ANSWER_CHARS) throw new Error('Answer too large');
    return { status: 'ok', page: parseDigitalAssetPage(JSON.parse(body), address, cursor) };
  } catch {
    throw new Error(LIST_UNUSABLE);
  }
}
