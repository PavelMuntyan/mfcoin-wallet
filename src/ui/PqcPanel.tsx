// Post-quantum key of the account, roadmap stage 11.4 (preview). Rendered only when the connected
// runtime has the pqcKeys pallet (on Main Net and Testnet 115 today it renders nothing), when the wallet
// holds a key the chain no longer shows, or when the status cannot be read.
import { FormEvent, useCallback, useEffect, useState } from 'react';
import type { PublicAccount } from '../shared/accounts';
import { PQC_GAP_LIMIT, PQC_PRE_BIND_NOTICE, PQC_RECOVERY_ADVICE, type PqcActionResult, type PqcBackupChallenge, type PqcPreBindRights, type PqcStatus } from '../shared/pqc';
import { sendPqcRequest } from './api';
import { formatMfc } from './format';

interface Props {
  account: PublicAccount;
}

const fingerprint = (hash: string) => `${hash.slice(0, 10)}…${hash.slice(-8)}`;

interface Confirmation {
  text: string;
  label: string;
  danger?: boolean;
  /** Removes or weakens the protection: the wallet password is asked again and checked by the background (M07.3). */
  needsPassword?: boolean;
  action: (password: string) => Promise<unknown>;
  done: string;
}

export default function PqcPanel({ account }: Props) {
  const [status, setStatus] = useState<PqcStatus | undefined>();
  const [backup, setBackup] = useState<PqcBackupChallenge | undefined>();
  const [wordsHidden, setWordsHidden] = useState(false);
  const [confirmWords, setConfirmWords] = useState<string[]>([]);
  const [intro, setIntro] = useState(false);
  const [restore, setRestore] = useState('');
  const [confirmRecovery, setConfirmRecovery] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [loadError, setLoadError] = useState('');
  const [confirming, setConfirming] = useState<Confirmation | undefined>();
  const [password, setPassword] = useState('');
  const [rights, setRights] = useState<PqcPreBindRights | undefined>();
  const [rightsError, setRightsError] = useState('');

  // A failed status read never hides the panel: it may be the one showing a pending recovery request.
  const load = useCallback(async () => {
    try {
      setStatus(await sendPqcRequest<PqcStatus>({ type: 'pqc.status', request: { id: account.id } }));
      setLoadError('');
    } catch (caught) {
      setLoadError(caught instanceof Error ? caught.message : 'Post-quantum status is unavailable');
    }
  }, [account.id]);

  useEffect(() => {
    setStatus(undefined);
    setLoadError('');
    setConfirming(undefined);
    setPassword('');
    setRights(undefined);
    setRightsError('');
    setBackup(undefined);
    setIntro(false);
    setRestore('');
    setConfirmRecovery(false);
    setError('');
    setNotice('');
    void load();
  }, [load]);

  useEffect(() => () => { void sendPqcRequest({ type: 'pqc.discardBackup' }).catch(() => undefined); }, [account.id]);

  async function run(action: () => Promise<PqcActionResult | PqcStatus | unknown>, done: string) {
    setBusy(true);
    setError('');
    setNotice('');
    setConfirming(undefined);
    setPassword('');
    try {
      const result = await action() as Partial<PqcActionResult>;
      setNotice(result?.status === 'pending' ? 'Sent, waiting for finalization. The wallet follows the chain; refresh in a minute.' : done);
      setBackup(undefined);
      setConfirmWords([]);
      setRestore('');
      setConfirmRecovery(false);
      await load();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Post-quantum request failed');
    } finally {
      setBusy(false);
    }
  }

  async function startBackup(purpose: 'bind' | 'rotate') {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const challenge = await sendPqcRequest<PqcBackupChallenge>({ type: 'pqc.createBackup', request: { id: account.id, purpose } });
      setBackup(challenge);
      setWordsHidden(false);
      setConfirmWords(challenge.wordIndexes.map(() => ''));
      setIntro(false);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not create a post-quantum phrase');
    } finally {
      setBusy(false);
    }
  }

  function submitBackup(event: FormEvent) {
    event.preventDefault();
    if (!backup) return;
    const words = confirmWords.map((word) => word.trim().toLowerCase());
    if (backup.purpose === 'bind') {
      void run(() => sendPqcRequest({ type: 'pqc.bind', request: { id: account.id, creationId: backup.creationId, words } }), 'Post-quantum key bound and checked on chain.');
    } else {
      void run(() => sendPqcRequest({ type: 'pqc.rotate', request: { id: account.id, mode: { kind: 'newPhrase', creationId: backup.creationId, words } } }), 'Rotated to the key of the new phrase.');
    }
  }

  function submitRestore(event: FormEvent) {
    event.preventDefault();
    void run(() => sendPqcRequest({ type: 'pqc.import', request: { id: account.id, phrase: restore } }), 'Post-quantum phrase restored on this device.');
  }

  const pendingBlock = status?.supported && status.state === 'hybrid' ? status.pendingUnbind : null;
  const rotationSent = Boolean(status?.supported && status.state === 'hybrid' && status.rotationPending);
  useEffect(() => {
    // While a recovery request or a rotation is open, follow the chain so the deadline, the finish button
    // and the stored key stay current.
    if (pendingBlock === null && !rotationSent) return;
    const timer = setInterval(() => { void load(); }, 12_000);
    return () => clearInterval(timer);
  }, [pendingBlock, rotationSent, load]);

  // Rights created before binding stay classical (H05): look them up when the wallet offers binding.
  const offersBinding = Boolean(status?.supported && status.state === 'legacy' && !status.watchOnly && (intro || status.local));
  useEffect(() => {
    if (!offersBinding || rights) return;
    let cancelled = false;
    sendPqcRequest<PqcPreBindRights>({ type: 'pqc.preBindRights', request: { id: account.id } })
      .then((value) => { if (!cancelled) { setRights(value); setRightsError(''); } })
      .catch((caught: unknown) => { if (!cancelled) setRightsError(caught instanceof Error ? caught.message : 'Could not check'); });
    return () => { cancelled = true; };
  }, [offersBinding, rights, account.id]);

  const retry = <button className="secondary-button" type="button" onClick={() => { setLoadError(''); void load(); }}>Retry</button>;
  const confirmBox = confirming && (
    <div className="pqc-warning" role="alertdialog" aria-label="Confirm post-quantum action">
      <p>{confirming.text}</p>
      <form className="form-stack" onSubmit={(event) => {
        event.preventDefault();
        const { action, done } = confirming;
        const entered = password;
        void run(() => action(entered), done);
      }}>
        {confirming.needsPassword && <label>Wallet password<input type="password" value={password} onChange={(event) => setPassword(event.target.value)} autoComplete="current-password" required /></label>}
        <button className={confirming.danger ? 'danger-button' : 'primary-button'} type="submit" disabled={busy || (confirming.needsPassword && !password)}>{confirming.label}</button>
      </form>
      <button className="text-button" type="button" onClick={() => { setConfirming(undefined); setPassword(''); }}>Back</button>
    </div>
  );
  const preBindNotice = (
    <div className="pqc-warning" role="note" aria-label="Rights that binding does not protect">
      <p>{PQC_PRE_BIND_NOTICE}</p>
      {rights && (() => {
        const found: string[] = [];
        if (rights.proxies) found.push(`${rights.proxies} prox${rights.proxies === 1 ? 'y' : 'ies'} of this account`);
        for (const role of rights.assetRoles || []) found.push(`asset #${role.assetId}: ${role.roles.join(', ')}`);
        for (const approval of rights.approvals || []) found.push(`asset #${approval.assetId}: approval to ${fingerprint(approval.delegate)}`);
        for (const operation of rights.multisigApprovals || []) found.push(`pending multisig operation ${fingerprint(operation.callHash)} of ${fingerprint(operation.multisig)}, approved by this account (${operation.approvals} approval${operation.approvals === 1 ? '' : 's'} so far)`);
        const unchecked = [rights.proxies === null && 'proxies', rights.assetRoles === null && 'asset roles', rights.approvals === null && 'asset approvals', rights.multisigApprovals === null && 'multisig operations'].filter(Boolean);
        const partial = [
          rights.assetScan && !rights.assetScan.complete && `asset roles (first ${rights.assetScan.checked} assets checked)`,
          rights.approvalScan && !rights.approvalScan.complete && `asset approvals (first ${rights.approvalScan.checked} approvals checked)`,
          rights.multisigScan && !rights.multisigScan.complete && `multisig operations (first ${rights.multisigScan.checked} operations checked)`
        ].filter(Boolean);
        return (
          <>
            {found.length ? <><p><strong>Found on chain for this account:</strong></p><ul>{found.map((line) => <li key={line}>{line}</li>)}</ul></> : <p>No proxies, asset roles, asset approvals or pending multisig approvals of this account were found on chain.</p>}
            {(unchecked.length > 0 || partial.length > 0) && <p className="watch-note">{unchecked.length ? `Not checked on this network: ${unchecked.join(', ')}. ` : ''}{partial.length ? `Not fully checked: ${partial.join('; ')}; check the rest yourself.` : ''}</p>}
          </>
        );
      })()}
      {rightsError && <p className="watch-note">Rights on chain could not be checked: {rightsError}</p>}
    </div>
  );
  const downgradeWarning = (
    <div className="pqc-warning" role="alert">
      <strong>Post-quantum protection is not active on chain.</strong> This wallet holds the post-quantum key of this account, and the chain had it bound, but the chain shows no key now: the runtime was rolled back, or the key was unbound (possibly by a recovery request someone else made). Signing is blocked until you confirm.
      {confirming ? confirmBox : (
        <button className="danger-button" type="button" disabled={busy} onClick={() => setConfirming({
          text: 'Transactions from this account will be signed with the account phrase only. If you did not unbind the key yourself, assume someone has the account phrase and move the funds as described in the post-quantum notes.',
          label: 'Sign with the account phrase only',
          danger: true,
          needsPassword: true,
          action: (entered) => sendPqcRequest({ type: 'pqc.allowLegacyDowngrade', request: { id: account.id, password: entered } }),
          done: 'Confirmed. This account signs with Sr25519 only until a post-quantum key is bound again.'
        })}>Allow signing without post-quantum protection</button>
      )}
    </div>
  );

  if (!status) {
    if (!loadError) return null;
    return (
      <details className="pqc-panel" open>
        <summary>Post-quantum key <span className="pqc-badge">?</span> <span className="pqc-preview">preview</span></summary>
        <div className="pqc-body">
          <p className="form-error" role="alert">Post-quantum status could not be read: {loadError}</p>
          {retry}
        </div>
      </details>
    );
  }
  if (!status.supported) {
    if (!status.storedKeyInactive && !loadError) return null;
    return (
      <details className="pqc-panel" open>
        <summary>Post-quantum key <span className="pqc-badge">{status.storedKeyInactive ? 'Inactive' : '?'}</span> <span className="pqc-preview">preview</span></summary>
        <div className="pqc-body">
          {status.storedKeyInactive && downgradeWarning}
          {loadError && <p className="form-error" role="alert">Post-quantum status could not be refreshed: {loadError} {retry}</p>}
          {error && <p className="form-error" role="alert">{error}</p>}
          {notice && <p className="form-notice" role="status">{notice}</p>}
        </div>
      </details>
    );
  }
  const signing = !status.watchOnly;
  const hybrid = status.state === 'hybrid' ? status : undefined;
  const pending = hybrid?.pendingUnbind ?? null;
  const inactive = status.state === 'legacy' && status.storedKeyInactive;

  const restoreForm = (
    <form className="form-stack" onSubmit={submitRestore}>
      <label>Post-quantum phrase (ML-DSA), 24 words<textarea value={restore} onChange={(event) => setRestore(event.target.value)} rows={3} autoComplete="off" spellCheck={false} required /></label>
      <button className="secondary-button" type="submit" disabled={busy}>Restore phrase</button>
    </form>
  );

  return (
    <details className="pqc-panel" open={pending !== null || Boolean(backup) || inactive || Boolean(loadError)}>
      <summary>Post-quantum key <span className="pqc-badge">{hybrid ? 'Active' : inactive ? 'Inactive' : 'Off'}</span> <span className="pqc-preview">preview</span></summary>
      <div className="pqc-body">
        {loadError && <p className="form-error" role="alert">Post-quantum status could not be refreshed: {loadError} {retry}</p>}
        {pending !== null && (
          <div className="pqc-warning" role="alert">
            <strong>Recovery request pending.</strong> The post-quantum key will be removed from block {pending} (now {status.bestNumber}).
            {' '}{PQC_RECOVERY_ADVICE}
            {signing && status.matches && <button className="danger-button" type="button" disabled={busy} onClick={() => run(() => sendPqcRequest({ type: 'pqc.cancelUnbind', request: { id: account.id } }), 'Recovery request cancelled.')}>Cancel recovery request</button>}
            {signing && !status.matches && <span> To cancel, restore the post-quantum phrase on this device.</span>}
            {signing && !status.matches && status.bestNumber >= pending && <button className="primary-button" type="button" disabled={busy} onClick={() => setConfirming({
              text: 'Finishing removes the post-quantum key; the account then signs with the account phrase only. Do this only if you made the request yourself.',
              label: 'Finish recovery now',
              danger: true,
              needsPassword: true,
              action: (entered) => sendPqcRequest({ type: 'pqc.finishUnbind', request: { id: account.id, password: entered } }),
              done: 'Recovery finished. The account is a regular Sr25519 account again.'
            })}>Finish recovery</button>}
            {signing && !status.matches && confirmBox}
          </div>
        )}
        {inactive && downgradeWarning}

        {hybrid ? (
          <div className="preview-card">
            <p>Key fingerprint <strong>{fingerprint(hybrid.publicKeyHash)}</strong></p>
            <p>Bound at block <strong>#{hybrid.boundAt}</strong></p>
            <p>Deposit held <strong>{formatMfc(hybrid.deposit)}</strong></p>
            {signing && <p>On this device <strong>{status.matches ? `yes, key #${status.local?.index}` : status.local ? 'wrong phrase' : 'no'}</strong></p>}
            {hybrid.recoveryDisabled !== null && <p>Recovery without the post-quantum phrase <strong>{hybrid.recoveryDisabled ? 'off' : 'on (30-day wait)'}</strong></p>}
            {hybrid.nextUnbindRequest !== null && hybrid.nextUnbindRequest > status.bestNumber && <p>New recovery requests from block <strong>#{hybrid.nextUnbindRequest}</strong></p>}
            {hybrid.rotationPending && <p className="watch-note">A rotation was sent; the wallet switches to the new key as soon as the chain shows it.</p>}
          </div>
        ) : (
          <p className="watch-note">This account signs with Sr25519 only. A post-quantum key adds a second, ML-DSA-65 signature to every transaction.</p>
        )}

        {status.watchOnly && <p className="watch-note">Watch-only: the state is read from the chain.</p>}

        {signing && !hybrid && !backup && (
          status.local ? (
            <>
              {preBindNotice}
              <button className="primary-button" type="button" disabled={busy || status.bindingClosed === true} onClick={() => run(() => sendPqcRequest({ type: 'pqc.bindStored', request: { id: account.id } }), 'Post-quantum key bound and checked on chain.')}>Bind the stored post-quantum key</button>
            </>
          ) : intro ? (
            <div className="pqc-intro">
              <p>Post-quantum protection needs a <strong>second phrase of 24 words</strong>, separate from the account phrase.</p>
              <ul>
                <li>Losing it does not lose the funds, but removing the key then takes a 30-day recovery wait.</li>
                <li>Someone who has both phrases controls the account. Store them in different places.</li>
                <li>A refundable deposit is held while the key is bound. Every transaction becomes about 3.5 KB and costs more.</li>
              </ul>
              {preBindNotice}
              <button className="primary-button" type="button" disabled={busy || status.bindingClosed === true} onClick={() => startBackup('bind')}>Show the 24 words</button>
            </div>
          ) : (
            <button className="primary-button" type="button" disabled={busy || status.bindingClosed === true} onClick={() => setIntro(true)}>Enable post-quantum protection</button>
          )
        )}
        {signing && !hybrid && status.bindingClosed === true && <p className="watch-note">New bindings are closed on this network.</p>}

        {backup && (
          <section className="pqc-backup form-stack" aria-label="Post-quantum phrase backup">
            <p className="eyebrow">POST-QUANTUM PHRASE (ML-DSA) · WRITE IT DOWN OFFLINE</p>
            {!wordsHidden ? (
              <>
                <ol className="pqc-words" onCopy={(event) => event.preventDefault()}>
                  {backup.words.map((word, index) => <li key={index}><span>{index + 1}.</span>{word}</li>)}
                </ol>
                <p className="watch-note">Copying is disabled. This is not your account phrase.</p>
                <button className="primary-button" type="button" onClick={() => setWordsHidden(true)}>I wrote down all 24 words</button>
              </>
            ) : (
              <form className="form-stack" onSubmit={submitBackup}>
                {backup.wordIndexes.map((wordIndex, index) => (
                  <label key={wordIndex}>Word #{wordIndex + 1}<input value={confirmWords[index] || ''} onChange={(event) => {
                    const next = [...confirmWords];
                    next[index] = event.target.value;
                    setConfirmWords(next);
                  }} autoComplete="off" spellCheck={false} required /></label>
                ))}
                <button className="primary-button" type="submit" disabled={busy}>{busy ? 'Signing and waiting for finalization…' : backup.purpose === 'bind' ? 'Verify backup and bind key' : 'Verify backup and rotate'}</button>
              </form>
            )}
            <button className="text-button pqc-cancel" type="button" onClick={() => { setBackup(undefined); void sendPqcRequest({ type: 'pqc.discardBackup' }); }}>Cancel</button>
          </section>
        )}

        {signing && hybrid && status.matches && !backup && (confirming ? confirmBox : (
          <div className="pqc-actions">
            <button className="secondary-button" type="button" disabled={busy || hybrid.rotationPending || (status.local?.index ?? 0) >= PQC_GAP_LIMIT} title={(status.local?.index ?? 0) >= PQC_GAP_LIMIT ? 'Last key index of this phrase: rotate to a new phrase' : undefined} onClick={() => setConfirming({
              text: `The account switches to key #${(status.local?.index ?? 0) + 1} of the same phrase. The current key signs the rotation.`,
              label: 'Rotate key',
              needsPassword: true,
              action: (entered) => sendPqcRequest({ type: 'pqc.rotate', request: { id: account.id, mode: { kind: 'nextIndex' }, password: entered } }),
              done: 'Rotated to the next key of the same phrase.'
            })}>Rotate key (same phrase)</button>
            <button className="secondary-button" type="button" disabled={busy || hybrid.rotationPending} onClick={() => startBackup('rotate')}>Phrase exposed? Rotate to a new phrase</button>
            {hybrid.recoveryDisabled !== null && <button className="secondary-button" type="button" disabled={busy} onClick={() => setConfirming(hybrid.recoveryDisabled ? {
              text: 'Recovery lets the account phrase alone remove the post-quantum key after a 30-day wait, for the case the post-quantum phrase is lost.',
              label: 'Switch recovery on',
              needsPassword: true,
              action: (entered) => sendPqcRequest({ type: 'pqc.setRecoveryAllowed', request: { id: account.id, allowed: true, password: entered } }),
              done: 'Recovery switched on.'
            } : {
              text: 'Without recovery, a lost post-quantum phrase can never be replaced: the account stays post-quantum protected and only that phrase can sign. A pending recovery request is cancelled. Suited to cold storage.',
              label: 'Switch recovery off',
              danger: true,
              needsPassword: true,
              action: (entered) => sendPqcRequest({ type: 'pqc.setRecoveryAllowed', request: { id: account.id, allowed: false, password: entered } }),
              done: 'Recovery switched off.'
            })}>{hybrid.recoveryDisabled ? 'Switch recovery on' : 'Switch recovery off'}</button>}
            <button className="danger-button" type="button" disabled={busy} onClick={() => setConfirming({
              text: 'Removing the key makes this a regular Sr25519 account: the account phrase alone signs again. The deposit is returned.',
              label: 'Remove post-quantum key',
              danger: true,
              needsPassword: true,
              action: (entered) => sendPqcRequest({ type: 'pqc.unbind', request: { id: account.id, password: entered } }),
              done: 'Post-quantum key removed; the deposit is returned.'
            })}>Remove post-quantum key</button>
          </div>
        ))}

        {signing && hybrid && !status.matches && (
          <>
            <p className="watch-note">Transactions from this account need its post-quantum phrase. Restore it to sign on this device.</p>
            {restoreForm}
            {pending === null && hybrid.recoveryDisabled !== true && (
              confirmRecovery ? (
                <div className="pqc-warning">
                  Recovery removes the post-quantum key after a 30-day wait, signed with the account phrase only. Until then the account cannot send other transactions without the post-quantum key.
                  <button className="danger-button" type="button" disabled={busy} onClick={() => run(() => sendPqcRequest({ type: 'pqc.requestUnbind', request: { id: account.id } }), 'Recovery requested.')}>Start 30-day recovery</button>
                </div>
              ) : (
                <button className="text-button" type="button" onClick={() => setConfirmRecovery(true)}>Lost the post-quantum phrase?</button>
              )
            )}
          </>
        )}

        {signing && !hybrid && !status.local && !backup && (
          <details className="pqc-restore"><summary>Restore an existing post-quantum phrase</summary>{restoreForm}</details>
        )}

        {busy && <p className="transaction-progress" role="status"><span className="transaction-spinner" aria-hidden="true" />Working…</p>}
        {error && <p className="form-error" role="alert">{error}</p>}
        {notice && <p className="form-notice" role="status">{notice}</p>}
      </div>
    </details>
  );
}
