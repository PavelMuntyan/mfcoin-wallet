// Post-quantum key of the account, roadmap stage 11.4 (preview). Rendered only when the connected
// runtime has the pqcKeys pallet; on Main Net and Testnet 115 today it renders nothing.
import { FormEvent, useCallback, useEffect, useState } from 'react';
import type { PublicAccount } from '../shared/accounts';
import type { PqcActionResult, PqcBackupChallenge, PqcStatus } from '../shared/pqc';
import { sendPqcRequest } from './api';
import { formatMfc } from './format';

interface Props {
  account: PublicAccount;
}

const fingerprint = (hash: string) => `${hash.slice(0, 10)}…${hash.slice(-8)}`;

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

  const load = useCallback(async () => {
    try {
      setStatus(await sendPqcRequest<PqcStatus>({ type: 'pqc.status', request: { id: account.id } }));
    } catch {
      setStatus({ supported: false });
    }
  }, [account.id]);

  useEffect(() => {
    setStatus(undefined);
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
    try {
      const result = await action() as Partial<PqcActionResult>;
      setNotice(result?.status === 'pending' ? 'Sent, waiting for finalization. Refresh in a minute.' : done);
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
  useEffect(() => {
    // While a recovery request is open, follow the chain so the deadline and the finish button stay current.
    if (pendingBlock === null) return;
    const timer = setInterval(() => { void load(); }, 12_000);
    return () => clearInterval(timer);
  }, [pendingBlock, load]);

  if (!status?.supported) return null;
  const signing = !status.watchOnly;
  const hybrid = status.state === 'hybrid' ? status : undefined;
  const pending = hybrid?.pendingUnbind ?? null;

  const restoreForm = (
    <form className="form-stack" onSubmit={submitRestore}>
      <label>Post-quantum phrase (ML-DSA), 24 words<textarea value={restore} onChange={(event) => setRestore(event.target.value)} rows={3} autoComplete="off" spellCheck={false} required /></label>
      <button className="secondary-button" type="submit" disabled={busy}>Restore phrase</button>
    </form>
  );

  return (
    <details className="pqc-panel" open={Boolean(pending) || Boolean(backup)}>
      <summary>Post-quantum key <span className="pqc-badge">{hybrid ? 'Active' : 'Off'}</span> <span className="pqc-preview">preview</span></summary>
      <div className="pqc-body">
        {pending !== null && (
          <div className="pqc-warning" role="alert">
            <strong>Recovery request pending.</strong> The post-quantum key will be removed from block {pending} (now {status.bestNumber}).
            {' '}If you did not request this, someone has your account phrase: cancel it now and move your funds to a new account.
            {signing && status.matches && <button className="danger-button" type="button" disabled={busy} onClick={() => run(() => sendPqcRequest({ type: 'pqc.cancelUnbind', request: { id: account.id } }), 'Recovery request cancelled.')}>Cancel recovery request</button>}
            {signing && !status.matches && status.bestNumber >= pending && <button className="primary-button" type="button" disabled={busy} onClick={() => run(() => sendPqcRequest({ type: 'pqc.finishUnbind', request: { id: account.id } }), 'Recovery finished. The account is a regular Sr25519 account again.')}>Finish recovery</button>}
          </div>
        )}

        {hybrid ? (
          <div className="preview-card">
            <p>Key fingerprint <strong>{fingerprint(hybrid.publicKeyHash)}</strong></p>
            <p>Bound at block <strong>#{hybrid.boundAt}</strong></p>
            <p>Deposit held <strong>{formatMfc(hybrid.deposit)}</strong></p>
            {signing && <p>On this device <strong>{status.matches ? `yes, key #${status.local?.index}` : status.local ? 'wrong phrase' : 'no'}</strong></p>}
          </div>
        ) : (
          <p className="watch-note">This account signs with Sr25519 only. A post-quantum key adds a second, ML-DSA-65 signature to every transaction.</p>
        )}

        {status.watchOnly && <p className="watch-note">Watch-only: the state is read from the chain.</p>}

        {signing && !hybrid && !backup && (
          status.local ? (
            <button className="primary-button" type="button" disabled={busy || status.bindingClosed === true} onClick={() => run(() => sendPqcRequest({ type: 'pqc.bindStored', request: { id: account.id } }), 'Post-quantum key bound and checked on chain.')}>Bind the stored post-quantum key</button>
          ) : intro ? (
            <div className="pqc-intro">
              <p>Post-quantum protection needs a <strong>second phrase of 24 words</strong>, separate from the account phrase.</p>
              <ul>
                <li>Losing it does not lose the funds, but removing the key then takes a 30-day recovery wait.</li>
                <li>Someone who has both phrases controls the account. Store them in different places.</li>
                <li>A refundable deposit is held while the key is bound. Every transaction becomes about 3.5 KB and costs more.</li>
              </ul>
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

        {signing && hybrid && status.matches && !backup && (
          <div className="pqc-actions">
            <button className="secondary-button" type="button" disabled={busy} onClick={() => run(() => sendPqcRequest({ type: 'pqc.rotate', request: { id: account.id, mode: { kind: 'nextIndex' } } }), 'Rotated to the next key of the same phrase.')}>Rotate key (same phrase)</button>
            <button className="secondary-button" type="button" disabled={busy} onClick={() => startBackup('rotate')}>Phrase exposed? Rotate to a new phrase</button>
            <button className="danger-button" type="button" disabled={busy} onClick={() => run(() => sendPqcRequest({ type: 'pqc.unbind', request: { id: account.id } }), 'Post-quantum key removed; the deposit is returned.')}>Remove post-quantum key</button>
          </div>
        )}

        {signing && hybrid && !status.matches && (
          <>
            <p className="watch-note">Transactions from this account need its post-quantum phrase. Restore it to sign on this device.</p>
            {restoreForm}
            {pending === null && (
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
