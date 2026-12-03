import { useEffect, useState } from 'react';
import type { PendingDappRequest } from '../shared/dapp';
import type { WalletState } from '../shared/accounts';
import { sendDappRequest } from './dapp-api';
import { formatAsset, formatMfcExact } from './format';

interface Props {
  id: string;
  state: WalletState;
}

export default function DappRequestPanel({ id, state }: Props) {
  const [pending, setPending] = useState<PendingDappRequest>();
  const [accountId, setAccountId] = useState(state.currentAccountId || state.accounts[0]?.id || '');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [phase, setPhase] = useState<'review' | 'signing' | 'complete'>('review');
  const [resultStatus, setResultStatus] = useState('');
  const [confirmReady, setConfirmReady] = useState(false);

  useEffect(() => {
    setConfirmReady(false);
    const timer = setTimeout(() => setConfirmReady(true), 750);
    void sendDappRequest<PendingDappRequest>('dapp.getPending', { id })
      .then(setPending)
      .catch(caught => setError(caught instanceof Error ? caught.message : 'Не удалось загрузить подтверждение'));
    return () => clearTimeout(timer);
  }, [id]);

  function backToWallet() {
    window.location.hash = '';
    window.location.reload();
  }

  async function resolve(approved: boolean) {
    setBusy(true);
    setError('');
    if (approved) setPhase('signing');
    try {
      const result = await sendDappRequest<{ status?: string }>('dapp.resolve', { id, approved, accountId });
      if (!approved) {
        backToWallet();
        return;
      }
      setResultStatus(result.status || 'finalized');
      setPhase('complete');
    } catch (caught) {
      setPhase('review');
      setError(caught instanceof Error ? caught.message : 'Не удалось выполнить запрос');
      setBusy(false);
    }
  }

  if (phase === 'signing') return (
    <section className="onboarding dapp-confirmation transaction-state" aria-busy="true">
      <p className="eyebrow">ТРАНЗАКЦИЯ В ОБРАБОТКЕ</p>
      <span className="transaction-spinner" aria-hidden="true"></span>
      <h1>Подписываем и отправляем.</h1>
      <p className="intro" role="status">Не закрывайте эту панель. Транзакция подписывается, отправляется в сеть и ожидает финализации. MF Tokens продолжит работу после её завершения.</p>
    </section>
  );

  if (phase === 'complete' && pending) return (
    <section className="onboarding dapp-confirmation transaction-state">
      <p className="eyebrow">ТРАНЗАКЦИЯ ЗАВЕРШЕНА</p>
      <span className="transaction-success" aria-hidden="true">✓</span>
      <h1>{resultStatus === 'metadataRequired' ? 'Актив создан.' : 'Транзакция финализирована.'}</h1>
      <p className="intro" role="status">
        {pending.metadataId
          ? 'Метаданные финализированы. Вернитесь в MF Tokens, чтобы продолжить первичный выпуск.'
          : pending.input?.operation === 'create'
            ? 'Актив создан. Вернитесь в MF Tokens, чтобы подписать его метаданные.'
            : pending.input?.operation === 'mint'
              ? 'Первичный выпуск финализирован. Вернитесь в MF Tokens, чтобы увидеть ваш токен.'
              : 'Операция финализирована. Вернитесь в MF Tokens, чтобы проверить ваши активы.'}
      </p>
      <button className="primary-button" type="button" onClick={backToWallet}>Вернуться в кошелёк</button>
    </section>
  );

  if (error && !pending) return <section className="onboarding"><p className="eyebrow">ЗАПРОС DAPP</p><h1>Запрос недоступен.</h1><p className="form-error" role="alert">{error}</p><button className="secondary-button" type="button" onClick={backToWallet}>Вернуться в кошелёк</button></section>;
  if (!pending) return <p className="intro">Загрузка подтверждения…</p>;
  const preview = pending.preview;

  return (
    <section className="onboarding dapp-confirmation">
      <p className="eyebrow">{pending.kind === 'connect' ? 'ЗАПРОС НА ПОДКЛЮЧЕНИЕ' : 'ПОДПИСАНИЕ ОПЕРАЦИИ С ТОКЕНОМ'}</p>
      <h1>{pending.kind === 'connect' ? 'Подключение к MF Tokens.' : 'Проверка операции с токеном.'}</h1>
      <div className="confirmation-address"><span>Сайт</span><code>{pending.origin}</code></div>
      {pending.kind === 'connect' ? (
        <>
          <p className="intro">Сайту передаётся только выбранный публичный адрес. Сид-фраза, приватный ключ, пароль и право автоматической подписи не передаются.</p>
          <label>Аккаунт
            <select value={accountId} onChange={event => setAccountId(event.target.value)}>
              {state.accounts.filter(account => account.kind !== 'watchOnly').map(account => <option key={account.id} value={account.id}>{account.name} · {account.address}</option>)}
            </select>
          </label>
        </>
      ) : (
        <>
          <p className="intro">Проверьте сеть, актив, сумму и комиссию. Кошелёк покажет прогресс транзакции до финализации.</p>
          <div className="confirmation-address"><span>Аккаунт</span><code>{pending.account.address}</code></div>
          {preview && (
            <div className="preview-card">
              <p>Операция <strong>{preview.operation.toUpperCase()} · АКТИВ #{preview.assetId}</strong></p>
              {preview.name && <p>Имя <strong>{preview.name} {preview.symbol ? `(${preview.symbol})` : ''}</strong></p>}
              {preview.logoMime && <p>Логотип <strong>{preview.logoMime} · {Math.floor((preview.logoData || '').length * 3 / 4)} байт</strong></p>}
              {preview.website && <p>Сайт <strong>{preview.website}</strong></p>}
              {preview.xHandle && <p>X <strong>{preview.xHandle}</strong></p>}
              {preview.operation === 'lockMint' && <p>Дополнительный выпуск <strong>Отключён навсегда — эмиттер обнулён</strong></p>}
              {preview.recipient && <div className="confirmation-address"><span>Получатель</span><code>{preview.recipient}</code></div>}
              {preview.operation !== 'create' && preview.operation !== 'destroy' && <p>Сумма <strong>{formatAsset(preview.amount, preview.decimals, preview.symbol)}</strong></p>}
              <p>Максимальный общий газ <strong>{formatMfcExact(preview.fee)}</strong></p>
              <p>Газ + возвратные резервы <strong>{formatMfcExact(preview.nativeTotal)}</strong></p>
              <p>Остаток нативного баланса <strong>{formatMfcExact(preview.remaining)}</strong></p>
            </div>
          )}
        </>
      )}
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="delete-actions">
        <button className="secondary-button" type="button" disabled={busy} onClick={() => resolve(false)}>Отклонить</button>
        <button className="primary-button" type="button" disabled={!confirmReady || busy || (pending.kind === 'connect' && !accountId)} onClick={() => resolve(true)}>{pending.kind === 'connect' ? 'Подтвердить подключение' : 'Подписать и отправить'}</button>
      </div>
    </section>
  );
}
