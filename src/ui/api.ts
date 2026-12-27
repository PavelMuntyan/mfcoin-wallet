import type { AccountRequest, AccountResponse } from '../shared/accounts';
import type { ChainRequest, ChainResponse } from '../shared/chain';
import type { MultichainRequest, MultichainResponse } from '../shared/multichain';

export async function sendWalletRequest(request: AccountRequest): Promise<Extract<AccountResponse, { ok: true }>> {
  const response = await chrome.runtime.sendMessage(request) as AccountResponse;
  if (!response.ok) throw new Error(response.error);
  return response;
}

export async function sendChainRequest<T>(request: ChainRequest): Promise<Extract<ChainResponse<T>, { ok: true }>> {
  const response = await chrome.runtime.sendMessage(request) as ChainResponse<T>;
  if (!response.ok) throw new Error(response.error);
  return response;
}

export async function sendMultichainRequest<T>(request: MultichainRequest): Promise<T> {
  const response = await chrome.runtime.sendMessage(request) as MultichainResponse<T>;
  if (!response.ok) throw new Error(response.error);
  return response.data;
}
