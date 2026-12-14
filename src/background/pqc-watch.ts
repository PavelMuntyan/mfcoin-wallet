// Background check for post-quantum recovery requests (finding H04, residual a). The dashboard banner only
// runs while the wallet is open; this runs from the extension's service worker on a chrome.alarms timer, sets
// the action badge and shows a system notification once per (account, request block).
//
// It needs no unlocked vault: the account list (names, AccountIds) is stored unencrypted, and the pending
// requests are public chain state. In the web/Android build there is no chrome.alarms, chrome.action or
// chrome.notifications; every step is skipped there and the in-app banner remains the only alert.
import type { PqcAlerts } from '../shared/pqc';
import { networkStorageKey } from '../shared/network';
import { pqcAlerts } from './pqc';

export const PQC_WATCH_ALARM = 'mfcoin.pqc.recoveryWatch';
export const PQC_WATCH_PERIOD_MINUTES = 30;
const NOTIFIED_KEY = networkStorageKey('mfcoin.pqc.notifiedRecovery.v1');
const NOTIFICATION_PREFIX = 'mfcoin.pqc.recovery:';

type AlarmsApi = typeof chrome.alarms;
type NotificationsApi = typeof chrome.notifications;
type ActionApi = typeof chrome.action;

const alarms = (): AlarmsApi | undefined => (globalThis.chrome as { alarms?: AlarmsApi } | undefined)?.alarms;
const notifications = (): NotificationsApi | undefined => (globalThis.chrome as { notifications?: NotificationsApi } | undefined)?.notifications;
const action = (): ActionApi | undefined => (globalThis.chrome as { action?: ActionApi } | undefined)?.action;

function storageGet<T>(key: string): Promise<T | undefined> {
  return new Promise((resolve, reject) => {
    chrome.storage.local.get(key, (values: Record<string, unknown>) => {
      const error = chrome.runtime.lastError;
      error ? reject(new Error(error.message)) : resolve(values[key] as T | undefined);
    });
  });
}

function storageSet(values: Record<string, unknown>): Promise<void> {
  return new Promise((resolve, reject) => {
    chrome.storage.local.set(values, () => {
      const error = chrome.runtime.lastError;
      error ? reject(new Error(error.message)) : resolve();
    });
  });
}

/**
 * Badge and notifications for a fresh alert list. A notification is shown at most once per (AccountId, block of
 * the request); entries for requests no longer pending are forgotten, so a new request notifies again.
 */
export async function reportPqcAlerts(alerts: PqcAlerts): Promise<void> {
  const badge = action();
  if (badge) {
    await badge.setBadgeText({ text: alerts.alerts.length ? '!' : '' });
    if (alerts.alerts.length) await badge.setBadgeBackgroundColor({ color: '#d32f2f' });
    await badge.setTitle({ title: alerts.alerts.length ? 'MFCoin Wallet: post-quantum recovery request pending' : 'MFCoin Wallet' });
  }
  const notify = notifications();
  if (!notify) return;
  const seen = new Set((await storageGet<string[]>(NOTIFIED_KEY)) || []);
  const current: string[] = [];
  for (const alert of alerts.alerts) {
    const key = `${alert.accountId}:${alert.pendingUnbind}`;
    current.push(key);
    if (seen.has(key)) continue;
    await notify.create(`${NOTIFICATION_PREFIX}${key}`, {
      type: 'basic',
      iconUrl: 'images/mfcoin-128.png',
      title: 'Post-quantum recovery request pending',
      message: `${alert.name}: the post-quantum key will be removed from block ${alert.pendingUnbind}. If you did not request this, open the wallet and cancel it.`,
      priority: 2,
      requireInteraction: true
    });
  }
  await storageSet({ [NOTIFIED_KEY]: current });
}

/** One background check: a fresh query (not the dashboard's 10-second cache), then badge and notifications. */
export async function runPqcWatch(): Promise<PqcAlerts | undefined> {
  let alerts: PqcAlerts;
  try {
    alerts = await pqcAlerts(true);
  } catch (error) {
    // A failed check must not look like "nothing pending": a grey "?" unless a red alert is already shown.
    const badge = action();
    if (badge && (await badge.getBadgeText({})) !== '!') {
      await badge.setBadgeText({ text: '?' });
      await badge.setBadgeBackgroundColor({ color: '#757575' });
      await badge.setTitle({ title: 'MFCoin Wallet: post-quantum recovery requests could not be checked' });
    }
    throw error;
  }
  await reportPqcAlerts(alerts);
  return alerts;
}

/** Registers the alarm (without resetting a running one) and its listener. No-op without chrome.alarms. */
export function installPqcWatch(): void {
  const timer = alarms();
  if (!timer) return;
  timer.onAlarm.addListener((alarm) => {
    if (alarm.name === PQC_WATCH_ALARM) void runPqcWatch().catch(() => undefined);
  });
  // Also check when the browser starts, without waiting for the next alarm.
  (globalThis.chrome as { runtime?: typeof chrome.runtime } | undefined)?.runtime?.onStartup?.addListener(() => {
    void runPqcWatch().catch(() => undefined);
  });
  void Promise.resolve(timer.get(PQC_WATCH_ALARM)).then((existing) => {
    if (!existing) return timer.create(PQC_WATCH_ALARM, { delayInMinutes: 1, periodInMinutes: PQC_WATCH_PERIOD_MINUTES });
    return undefined;
  }).catch(() => undefined);
  const notify = notifications();
  notify?.onClicked.addListener((id) => {
    if (!id.startsWith(NOTIFICATION_PREFIX)) return;
    // The wallet UI works only as the extension popup (a tab is refused as not privileged), so open the popup.
    void Promise.resolve(action()?.openPopup?.()).catch(() => undefined);
    void notify.clear(id);
  });
}
