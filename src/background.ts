import type { AccountRequest, AccountResponse, WalletState } from './shared/accounts';
import type { AssetPreview, ChainRequest, ChainResponse } from './shared/chain';
import { assertTokenBurnConfirmed, dropReview, issueReview, openReview } from './background/reviews';
import type { DappRequest, DappResponse, DappUiRequest } from './shared/dapp';
import type { MultichainRequest, MultichainResponse } from './shared/multichain';
import { addWatchOnly, confirmBackup, createAccount, discardBackup, discardPendingCreation, exportSecret, getAccountById, getState, importPrivateKey, importSeed, removeAccount, selectAccount } from './background/accounts';
import { deleteHistoryForAccount, getBalance, getBalances, getHistory, maxTransfer, previewTransfer, transfer } from './background/chain';
import { WALLET_NETWORK } from './shared/network';
import { deleteAssetHistoryForAccount, getAssetHistory, getAssets, previewAssetOperation, previewPendingMetadata, submitAssetOperation, submitPendingMetadata } from './background/assets';
import { closeCheck, getChecks } from './background/checks';
import { nodeErrorText } from './shared/node-error';
import { multisend, previewMultisend } from './background/multisend';
import { allowOnePayment, getProvenAssets, getProvenBalance } from './background/proven';
import { confirmPassword, createVault, lockVault, unlockVault } from './background/vault';
import { disconnectSite, getConnectedSite, getPendingDappRequest, handleDappRequest, resolveDappRequest } from './background/dapp';
import { listDigitalAssets } from './background/digital-asset-list';
import { forgetMultichainAddresses, getMultichainAddresses, getMultichainSettings, getNativeBalance, setBalancesOptIn } from './background/multichain';

async function handle(request: AccountRequest): Promise<AccountResponse> {
  try {
    let state: WalletState;
    switch (request.type) {
      case 'wallet.getState':
        state = await getState();
        break;
      case 'wallet.createPassword':
        await createVault(request.request.password);
        state = await getState();
        break;
      case 'wallet.unlock':
        await unlockVault(request.request.password);
        state = await getState();
        break;
      case 'wallet.lock':
        discardPendingCreation();
        lockVault();
        state = await getState();
        break;
      case 'accounts.create': {
        const created = await createAccount(request.request.name);
        return { ok: true, state: created.state, backup: created.backup };
      }
      case 'accounts.confirmBackup':
        state = await confirmBackup(request.request.creationId, request.request.words);
        break;
      case 'accounts.discardBackup':
        discardBackup(request.request.creationId);
        state = await getState();
        break;
      case 'accounts.importSeed':
        state = await importSeed(request.request.name, request.request.mnemonic);
        break;
      case 'accounts.importPrivateKey':
        state = await importPrivateKey(request.request.name, request.request.privateKey);
        break;
      case 'accounts.watchOnly':
        state = await addWatchOnly(request.request.name, request.request.address, request.request.network);
        break;
      case 'accounts.select':
        state = await selectAccount(request.request.id);
        break;
      case 'accounts.exportSecret': {
        const secret = await exportSecret(request.request.id, request.request.password, request.request.format);
        state = await getState();
        return { ok: true, state, secret };
      }
      case 'accounts.remove': {
        const account = await getAccountById(request.request.id);
        if (!account) throw new Error('Account not found');
        state = await removeAccount(request.request.id, request.request.password);
        await deleteHistoryForAccount(account.accountId);
        await deleteAssetHistoryForAccount(account.accountId);
        await forgetMultichainAddresses(request.request.id);
        break;
      }
      default:
        throw new Error('Unsupported wallet request');
    }
    return { ok: true, state };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : 'Wallet request failed' };
  }
}

async function handleChain(request: ChainRequest): Promise<ChainResponse<unknown>> {
  try {
    let data: unknown;
    switch (request.type) {
      case 'chain.balance':
        data = await getBalance(request.request.accountId);
        break;
      case 'chain.accountBalances': {
        const state = await getState();
        data = await getBalances(state.accounts.filter((account) => account.network === WALLET_NETWORK).map((account) => account.accountId));
        break;
      }
      case 'chain.provenBalance':
        data = await getProvenBalance(request.request.accountId);
        break;
      case 'chain.provenAssets':
        data = await getProvenAssets(request.request.accountId, request.request.assetIds);
        break;
      case 'chain.allowOnePayment':
        data = await allowOnePayment();
        break;
      case 'chain.preview':
        data = await previewTransfer(request.request.sender, request.request.recipient, request.request.amount);
        break;
      case 'chain.dropReview':
        data = dropReview(request.request.reviewId);
        break;
      case 'chain.maxTransfer':
        data = await maxTransfer(request.request.sender);
        break;
      case 'chain.transfer':
        await confirmPassword(request.request.password);
        data = await transfer(request.request.accountId, request.request.recipient, request.request.amount, request.request.maxFee, request.request.confirmedPreview, request.request.burn);
        break;
      case 'chain.history':
        data = await getHistory(request.request.accountId, request.request.direction, request.request.cursor);
        break;
      case 'chain.checks':
        data = await getChecks(request.request.accountId);
        break;
      case 'chain.closeCheck':
        data = await closeCheck(request.request.accountId, request.request.hash);
        break;
      case 'chain.assets':
        data = await getAssets(request.request.accountId);
        break;
      case 'chain.digitalAssets':
        data = await listDigitalAssets(request.request.accountId, request.request.cursor);
        break;
      case 'chain.assetPreview':
        data = issueReview('asset', request.request.sender, await previewAssetOperation(request.request.sender, request.request.input));
        break;
      case 'chain.assetSubmit':
        await confirmPassword(request.request.password);
        {
          const review = openReview<AssetPreview>('asset', request.request.confirmedPreview, request.request.maxFee);
          assertTokenBurnConfirmed(review.preview, request.request.burn);
          data = await submitAssetOperation(request.request.accountId, request.request.input, request.request.maxFee, review.preview, review);
        }
        break;
      case 'chain.multisendPreview':
        data = await previewMultisend(request.request.sender, request.request.input);
        break;
      case 'chain.multisendSubmit':
        await confirmPassword(request.request.password);
        data = await multisend(request.request.accountId, request.request.input, request.request.maxFee, request.request.confirmedPreview);
        break;
      case 'chain.assetMetadataPreview':
        {
          const account = await getAccountById(request.request.accountId);
          if (!account) throw new Error('Account not found');
          data = issueReview('metadata', account.accountId, await previewPendingMetadata(request.request.accountId, request.request.historyId), request.request.historyId);
        }
        break;
      case 'chain.assetMetadataSubmit':
        await confirmPassword(request.request.password);
        data = await submitPendingMetadata(request.request.accountId, request.request.historyId, request.request.maxFee, openReview<AssetPreview>('metadata', request.request.confirmedPreview, request.request.maxFee, request.request.historyId));
        break;
      case 'chain.assetHistory':
        data = await getAssetHistory(request.request.accountId, request.request.direction, request.request.cursor);
        break;
      default:
        throw new Error('Unsupported chain request');
    }
    return { ok: true, data };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? nodeErrorText(error.message) : 'Chain request failed' };
  }
}

async function handleMultichain(request: MultichainRequest): Promise<MultichainResponse<unknown>> {
  try {
    switch (request.type) {
      case 'multichain.settings':
        return { ok: true, data: await getMultichainSettings() };
      case 'multichain.setBalancesOptIn':
        return { ok: true, data: await setBalancesOptIn(request.request.enabled, request.request.oneAtATime) };
      case 'multichain.addresses':
        return { ok: true, data: await getMultichainAddresses(request.request.id, request.request.password) };
      case 'multichain.balance':
        return { ok: true, data: await getNativeBalance(request.request.chain, request.request.address) };
      default:
        throw new Error('Unsupported multichain request');
    }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : 'Multichain request failed' };
  }
}

async function handleDapp(request: DappRequest, senderUrl?: string): Promise<DappResponse<unknown>> {
  try {
    return { ok: true, data: await handleDappRequest(request, senderUrl) };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? nodeErrorText(error.message) : 'Provider request failed' };
  }
}

async function handleDappUi(request: DappUiRequest): Promise<DappResponse<unknown>> {
  try {
    if (request.type === 'dapp.getSite') return { ok: true, data: await getConnectedSite() };
    if (request.type === 'dapp.disconnect') return { ok: true, data: await disconnectSite(request.request.origin) };
    if (request.type === 'dapp.getPending') return { ok: true, data: await getPendingDappRequest(request.request.id) };
    return { ok: true, data: await resolveDappRequest(request.request.id, request.request.approved, request.request.accountId, request.request.accountIds, request.request.password) };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? nodeErrorText(error.message) : 'Confirmation failed' };
  }
}

chrome.runtime.onMessage.addListener((request: AccountRequest | ChainRequest | DappUiRequest | MultichainRequest | { type: 'dapp.request'; request: DappRequest }, sender, sendResponse) => {
  const extensionOrigin = chrome.runtime.getURL('');
  const isPrivilegedUi = sender.id === chrome.runtime.id
    && sender.tab === undefined
    && typeof sender.url === 'string'
    && sender.url.startsWith(extensionOrigin);

  if (request.type === 'dapp.request') {
    if (sender.id !== chrome.runtime.id || !sender.tab || !sender.url) {
      sendResponse({ ok: false, error: 'Invalid dApp sender' });
      return false;
    }
    void handleDapp(request.request, sender.url).then(sendResponse);
    return true;
  }

  if (!isPrivilegedUi) {
    sendResponse({ ok: false, error: 'Privileged wallet UI required' });
    return false;
  }
  if (request.type.startsWith('dapp.')) {
    void handleDappUi(request as DappUiRequest).then(sendResponse);
  } else if (request.type.startsWith('multichain.')) {
    void handleMultichain(request as MultichainRequest).then(sendResponse);
  } else if (request.type.startsWith('chain.')) {
    void handleChain(request as ChainRequest).then(sendResponse);
  } else {
    void handle(request as AccountRequest).then(sendResponse);
  }
  return true;
});
