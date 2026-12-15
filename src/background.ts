import type { AccountRequest, AccountResponse, WalletState } from './shared/accounts';
import type { ChainRequest, ChainResponse } from './shared/chain';
import type { DappRequest, DappResponse, DappUiRequest } from './shared/dapp';
import { addWatchOnly, confirmBackup, createAccount, discardPendingCreation, exportSecret, getAccountById, getState, importPrivateKey, importSeed, removeAccount, selectAccount } from './background/accounts';
import { deleteHistoryForAccount, getBalance, getHistory, previewTransfer, transfer } from './background/chain';
import { deleteAssetHistoryForAccount, getAssetHistory, getAssets, previewAssetOperation, previewPendingMetadata, submitAssetOperation, submitPendingMetadata } from './background/assets';
import { createVault, lockVault, unlockVault } from './background/vault';
import { getPendingDappRequest, handleDappRequest, resolveDappRequest } from './background/dapp';
import type { PqcRequest, PqcResponse } from './shared/pqc';
import { installPqcWatch, reportPqcAlerts } from './background/pqc-watch';
import { allowPqcLegacyDowngrade, assertNotPqcPhrase, assertNotPqcPrivateKey, bindPqcKey, bindStoredPqcKey, cancelPqcUnbind, createPqcBackup, deletePqcSecret, discardPqcBackup, finishPqcUnbind, importPqcPhrase, pqcAlerts, pqcPreBindRights, pqcStatus, requestPqcUnbind, rotatePqcKey, setPqcRecoveryAllowed, unbindPqcKey } from './background/pqc';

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
        discardPqcBackup();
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
      case 'accounts.importSeed':
        await assertNotPqcPhrase(request.request.mnemonic);
        state = await importSeed(request.request.name, request.request.mnemonic);
        break;
      case 'accounts.importPrivateKey':
        await assertNotPqcPrivateKey(request.request.privateKey);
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
        await deletePqcSecret(request.request.id);
        await deleteHistoryForAccount(account.accountId);
        await deleteAssetHistoryForAccount(account.accountId);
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
      case 'chain.preview':
        data = await previewTransfer(request.request.sender, request.request.recipient, request.request.amount);
        break;
      case 'chain.transfer':
        data = await transfer(request.request.accountId, request.request.recipient, request.request.amount, request.request.maxFee);
        break;
      case 'chain.history':
        data = await getHistory(request.request.accountId, request.request.direction, request.request.cursor);
        break;
      case 'chain.assets':
        data = await getAssets(request.request.accountId);
        break;
      case 'chain.assetPreview':
        data = await previewAssetOperation(request.request.sender, request.request.input);
        break;
      case 'chain.assetSubmit':
        data = await submitAssetOperation(request.request.accountId, request.request.input, request.request.maxFee, request.request.confirmedPreview);
        break;
      case 'chain.assetMetadataPreview':
        data = await previewPendingMetadata(request.request.accountId, request.request.historyId);
        break;
      case 'chain.assetMetadataSubmit':
        data = await submitPendingMetadata(request.request.accountId, request.request.historyId, request.request.maxFee);
        break;
      case 'chain.assetHistory':
        data = await getAssetHistory(request.request.accountId, request.request.direction, request.request.cursor);
        break;
      default:
        throw new Error('Unsupported chain request');
    }
    return { ok: true, data };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : 'Chain request failed' };
  }
}

async function handlePqc(request: PqcRequest): Promise<PqcResponse<unknown>> {
  try {
    let data: unknown;
    switch (request.type) {
      case 'pqc.status': data = await pqcStatus(request.request.id); break;
      case 'pqc.createBackup': data = await createPqcBackup(request.request.id, request.request.purpose); break;
      case 'pqc.discardBackup': discardPqcBackup(); data = null; break;
      case 'pqc.bind': data = await bindPqcKey(request.request.id, request.request.creationId, request.request.words); break;
      case 'pqc.bindStored': data = await bindStoredPqcKey(request.request.id); break;
      case 'pqc.import': data = await importPqcPhrase(request.request.id, request.request.phrase); break;
      case 'pqc.rotate': data = await rotatePqcKey(request.request.id, request.request.mode, request.request.password); break;
      case 'pqc.unbind': data = await unbindPqcKey(request.request.id, request.request.password); break;
      case 'pqc.requestUnbind': data = await requestPqcUnbind(request.request.id); break;
      case 'pqc.cancelUnbind': data = await cancelPqcUnbind(request.request.id); break;
      case 'pqc.finishUnbind': data = await finishPqcUnbind(request.request.id, request.request.password); break;
      case 'pqc.setRecoveryAllowed': data = await setPqcRecoveryAllowed(request.request.id, request.request.allowed, request.request.password); break;
      case 'pqc.allowLegacyDowngrade': data = await allowPqcLegacyDowngrade(request.request.id, request.request.password); break;
      case 'pqc.alerts': {
        const alerts = await pqcAlerts();
        await reportPqcAlerts(alerts).catch(() => undefined);
        data = alerts;
        break;
      }
      case 'pqc.preBindRights': data = await pqcPreBindRights(request.request.id); break;
      default: throw new Error('Unsupported post-quantum request');
    }
    return { ok: true, data };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : 'Post-quantum request failed' };
  }
}

async function handleDapp(request: DappRequest, senderUrl?: string): Promise<DappResponse<unknown>> {
  try {
    return { ok: true, data: await handleDappRequest(request, senderUrl) };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : 'Provider request failed' };
  }
}

async function handleDappUi(request: DappUiRequest): Promise<DappResponse<unknown>> {
  try {
    if (request.type === 'dapp.getPending') return { ok: true, data: await getPendingDappRequest(request.request.id) };
    return { ok: true, data: await resolveDappRequest(request.request.id, request.request.approved, request.request.accountId) };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : 'Confirmation failed' };
  }
}

chrome.runtime.onMessage.addListener((request: AccountRequest | ChainRequest | DappUiRequest | PqcRequest | { type: 'dapp.request'; request: DappRequest }, sender, sendResponse) => {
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
  } else if (request.type.startsWith('pqc.')) {
    void handlePqc(request as PqcRequest).then(sendResponse);
  } else if (request.type.startsWith('chain.')) {
    void handleChain(request as ChainRequest).then(sendResponse);
  } else {
    void handle(request as AccountRequest).then(sendResponse);
  }
  return true;
});

installPqcWatch();
