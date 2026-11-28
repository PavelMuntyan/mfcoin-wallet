import type { DappResponse, DappUiRequest } from '../shared/dapp';

export async function sendDappRequest<T>(type: DappUiRequest['type'], request: DappUiRequest['request']): Promise<T> {
  const response = await chrome.runtime.sendMessage({ type, request }) as DappResponse<T>;
  if (!response.ok) throw new Error(response.error);
  return response.data;
}
