import { useCallback, useEffect, useRef, useState } from 'react';
import { sendChainRequest, sendMultichainRequest } from './api';
import type { PublicAccount } from '../shared/accounts';
import type { BalanceView } from '../shared/chain';
import type { ChainAddress, ExternalChain, MultichainAddresses, MultichainSettings, NativeBalance } from '../shared/multichain';
import { WALLET_NETWORK } from '../shared/network';
import { balancesToFetch, LIST_FRESH_MS, needsPasswordToDerive, showsNetworkSwitcher, type BalanceState, type NetworkView } from './multichain-view';

export type AddressesState =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'needsPassword'; error?: string }
  | { status: 'ok'; list: ChainAddress[] }
  | { status: 'unsupported'; reason: 'notSeedAccount' | 'unsupportedSeed' }
  | { status: 'error'; error: string };

/** A balance opened on its own screen is asked again after this long (the engine reuses answers for 30 s). */
const OPEN_FRESH_MS = 30_000;

/**
 * State of the multi-chain view for the current account. Everything lives in memory only: balances are
 * dropped when the account changes or the wallet locks (the dashboard unmounts). No timers.
 */
export function useMultichain(account: PublicAccount | undefined, view: NetworkView, menuOpen: boolean) {
  const [settings, setSettings] = useState<MultichainSettings>();
  const [addresses, setAddresses] = useState<AddressesState>({ status: 'idle' });
  const [balances, setBalances] = useState<Partial<Record<ExternalChain, BalanceState>>>({});
  const [mfcBalance, setMfcBalance] = useState<string | null>();
  const [unlocking, setUnlocking] = useState(false);
  const generation = useRef(0);
  const balancesRef = useRef(balances);
  balancesRef.current = balances;
  const enabled = showsNetworkSwitcher(account);
  const accountKey = account?.id;

  const reloadSettings = useCallback(async () => {
    try {
      setSettings(await sendMultichainRequest<MultichainSettings>({ type: 'multichain.settings' }));
    } catch {
      setSettings(undefined);
    }
  }, []);

  const applyAddresses = (result: MultichainAddresses) => {
    setAddresses(result.supported ? { status: 'ok', list: result.addresses } : { status: 'unsupported', reason: result.reason });
  };

  // A new account: forget everything about the previous one. Cached public addresses load without a
  // password; the first derivation for an account asks for it (see unlockAddresses).
  useEffect(() => {
    const current = ++generation.current;
    setBalances({});
    setMfcBalance(undefined);
    if (!enabled || !accountKey) {
      setAddresses({ status: 'idle' });
      return;
    }
    setAddresses({ status: 'loading' });
    void reloadSettings();
    sendMultichainRequest<MultichainAddresses>({ type: 'multichain.addresses', request: { id: accountKey } })
      .then((result) => { if (current === generation.current) applyAddresses(result); })
      .catch((caught) => {
        if (current !== generation.current) return;
        const message = caught instanceof Error ? caught.message : 'Unable to calculate addresses';
        setAddresses(needsPasswordToDerive(message) ? { status: 'needsPassword' } : { status: 'error', error: message });
      });
  }, [accountKey, enabled, reloadSettings]);

  // Settings may change in Settings → Networks while the MFC screen is open.
  useEffect(() => { if (enabled && (menuOpen || view !== 'mfc')) void reloadSettings(); }, [enabled, menuOpen, view, reloadSettings]);

  /** The wallet password (or biometrics returning it) before the phrase is read. */
  const unlockAddresses = useCallback(async (password: string) => {
    if (!accountKey) return;
    const current = generation.current;
    setUnlocking(true);
    try {
      const result = await sendMultichainRequest<MultichainAddresses>({ type: 'multichain.addresses', request: { id: accountKey, password } });
      if (current === generation.current) applyAddresses(result);
    } catch (caught) {
      if (current !== generation.current) return;
      const message = caught instanceof Error ? caught.message : 'Unable to calculate addresses';
      setAddresses(needsPasswordToDerive(message) ? { status: 'needsPassword', error: message } : { status: 'error', error: message });
    } finally {
      setUnlocking(false);
    }
  }, [accountKey]);

  const list = addresses.status === 'ok' ? addresses.list : undefined;

  const fetchBalance = useCallback(async (chain: ExternalChain) => {
    const entry = list?.find((item) => item.chain === chain);
    if (!entry) return;
    const current = generation.current;
    // The old number goes away first: while asking, and after a failure, nothing is shown as current.
    setBalances((previous) => ({ ...previous, [chain]: { status: 'loading' } }));
    try {
      const balance = await sendMultichainRequest<NativeBalance>({ type: 'multichain.balance', request: { chain, address: entry.address } });
      if (current === generation.current) setBalances((previous) => ({ ...previous, [chain]: { status: 'ok', balance } }));
    } catch (caught) {
      if (current === generation.current) setBalances((previous) => ({ ...previous, [chain]: { status: 'error', error: caught instanceof Error ? caught.message : 'No answer' } }));
    }
  }, [list]);

  const mfcAccountId = account && account.network === WALLET_NETWORK ? account.accountId : undefined;
  const fetchMfc = useCallback(async () => {
    if (!mfcAccountId) return;
    const current = generation.current;
    try {
      const response = await sendChainRequest<BalanceView>({ type: 'chain.balance', request: { accountId: mfcAccountId } });
      if (current === generation.current) setMfcBalance(response.data.free);
    } catch {
      if (current === generation.current) setMfcBalance(null);
    }
  }, [mfcAccountId]);

  const fetchMany = useCallback((chains: ExternalChain[], maxAgeMs: number, retryErrors: boolean) => {
    const now = Date.now();
    for (const chain of chains) {
      const state = balancesRef.current[chain];
      if (state?.status === 'loading') continue;
      if (state?.status === 'ok' && now - state.balance.fetchedAt < maxAgeMs) continue;
      if (state?.status === 'error' && !retryErrors) continue;
      void fetchBalance(chain);
    }
  }, [fetchBalance]);

  useEffect(() => {
    if (!list) return;
    const chains = balancesToFetch(settings, view, { menuOpen });
    if (view !== 'mfc' && view !== 'all') fetchMany(chains, OPEN_FRESH_MS, true);
    else fetchMany(chains, LIST_FRESH_MS, false);
  }, [list, settings, view, menuOpen, fetchMany]);

  useEffect(() => {
    if (enabled && (menuOpen || view === 'all')) void fetchMfc();
  }, [enabled, menuOpen, view, fetchMfc]);

  const checkAll = useCallback(() => {
    void fetchMfc();
    fetchMany(balancesToFetch(settings, 'all', { checkAll: true }), 0, true);
  }, [settings, fetchMany, fetchMfc]);

  const saveSettings = useCallback(async (balancesOptIn: boolean, oneAtATime: boolean) => {
    const next = await sendMultichainRequest<MultichainSettings>({ type: 'multichain.setBalancesOptIn', request: { enabled: balancesOptIn, oneAtATime } });
    setSettings(next);
    if (!next.balancesOptIn) setBalances({});
    return next;
  }, []);

  return { enabled, mfcAddress: account?.address, settings, addresses, list, balances, mfcBalance, unlocking, unlockAddresses, fetchBalance, checkAll, saveSettings };
}

export type MultichainModel = ReturnType<typeof useMultichain>;
