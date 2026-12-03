import { FormEvent, useEffect, useRef, useState } from 'react';
import { sendChainRequest } from './api';
import { formatAsset, formatMfc, shortHash } from './format';
import type { PublicAccount } from '../shared/accounts';
import type { AssetBalances, AssetHistoryEntry, AssetHistoryPage, AssetOperation, AssetOperationInput, AssetPreview, AssetResult, HistoryDirection } from '../shared/chain';
import { ADDRESS_HRP, EXPLORER_WEB_URL, NETWORK_LABEL } from '../shared/network';
import { assetHistoryDirection } from '../background/asset-history';

const OPERATIONS: { id: AssetOperation; label: string }[] = [
  { id: 'create', label: 'Создать' },
  { id: 'transfer', label: 'Отправить' },
  { id: 'mint', label: 'Выпуск' },
  { id: 'burn', label: 'Сжигание' }
];

export default function AssetPanel({ account }: { account: PublicAccount }) {
  const [operation, setOperation] = useState<AssetOperation>('create');
  const [balances, setBalances] = useState<AssetBalances>({ assets: [], supported: true, truncated: false });
  const [historyPage, setHistoryPage] = useState<AssetHistoryPage>();
  const [assetId, setAssetId] = useState('');
  const [amount, setAmount] = useState('');
  const [recipient, setRecipient] = useState('');
  const [name, setName] = useState('');
  const [symbol, setSymbol] = useState('');
  const [decimals, setDecimals] = useState(12);
  const [preview, setPreview] = useState<AssetPreview>();
  const [metadataId, setMetadataId] = useState('');
  const [result, setResult] = useState<AssetResult>();
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [signing, setSigning] = useState(false);
  const [copiedHash, setCopiedHash] = useState('');
  const copyTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const requestGeneration = useRef(0);
  const history = historyPage?.assetEvents || [];
  const hasPending = history.some((entry) => entry.accountId === account.accountId && entry.status === 'pending');

  useEffect(() => {
    const generation = ++requestGeneration.current;
    setPreview(undefined);
    setMetadataId('');
    setResult(undefined);
    setError('');
    setNotice('');
    setHistoryPage(undefined);
    void refresh(generation);
    return () => { requestGeneration.current += 1; };
  }, [account.id]);

  useEffect(() => {
    if (!hasPending) return;
    const timer = setInterval(() => void refresh(), 15_000);
    return () => clearInterval(timer);
  }, [hasPending, account.id]);

  function input(): AssetOperationInput {
    return operation === 'create'
      ? { operation, name, symbol, decimals }
      : { operation, assetId, amount, recipient };
  }

  async function loadAssets(generation = requestGeneration.current) {
    const response = await sendChainRequest<AssetBalances>({ type: 'chain.assets', request: { accountId: account.accountId } });
    if (generation === requestGeneration.current) setBalances(response.data);
  }

  async function loadHistory(direction?: HistoryDirection, generation = requestGeneration.current) {
    const cursor = direction === 'before' ? historyPage?.nextCursor : historyPage?.previousCursor;
    const response = await sendChainRequest<AssetHistoryPage>({ type: 'chain.assetHistory', request: { accountId: account.accountId, direction, cursor: cursor || undefined } });
    if (generation === requestGeneration.current) setHistoryPage(response.data);
  }

  async function refresh(generation = requestGeneration.current) {
    try {
      await Promise.all([loadAssets(generation), loadHistory(undefined, generation)]);
      if (generation === requestGeneration.current) setError('');
    } catch (caught) {
      if (generation === requestGeneration.current) setError(caught instanceof Error ? caught.message : 'Не удалось загрузить community-активы');
    }
  }

  function historyAmount(entry: AssetHistoryEntry): string {
    const value = formatAsset(entry.amount || '0', entry.decimals ?? 0, entry.symbol || '');
    const direction = assetHistoryDirection(entry, account.accountId);
    return direction === 'in' ? `+${value}` : direction === 'out' ? `−${value}` : value;
  }

  async function copyHistoryLink(entry: AssetHistoryEntry) {
    const url = entry.hash ? `${EXPLORER_WEB_URL}/#/tx/${entry.hash}` : `${EXPLORER_WEB_URL}/#/asset/${entry.assetId}`;
    try {
      if (!navigator.clipboard?.writeText) throw new Error('Clipboard API недоступен');
      await navigator.clipboard.writeText(url);
    } catch {
      const field = document.createElement('textarea');
      field.value = url;
      field.style.position = 'fixed';
      field.style.opacity = '0';
      document.body.append(field);
      field.select();
      const copied = document.execCommand('copy');
      field.remove();
      if (!copied) {
        setError('Не удалось скопировать ссылку на Explorer');
        return;
      }
    }
    clearTimeout(copyTimer.current);
    setCopiedHash(entry.hash || entry.id || '');
    copyTimer.current = setTimeout(() => setCopiedHash(''), 1800);
  }

  function changeOperation(next: AssetOperation) {
    setOperation(next);
    setPreview(undefined);
    setMetadataId('');
    setResult(undefined);
    setError('');
    setNotice('');
  }

  async function calculate(event: FormEvent) {
    event.preventDefault();
    const generation = requestGeneration.current;
    setBusy(true);
    setError('');
    setNotice('');
    setResult(undefined);
    setMetadataId('');
    try {
      const response = await sendChainRequest<AssetPreview>({ type: 'chain.assetPreview', request: { sender: account.accountId, input: input() } });
      if (generation === requestGeneration.current) setPreview(response.data);
    } catch (caught) {
      if (generation === requestGeneration.current) {
        setPreview(undefined);
        setError(caught instanceof Error ? caught.message : 'Не удалось рассчитать операцию с активом');
      }
    } finally {
      if (generation === requestGeneration.current) setBusy(false);
    }
  }

  async function reviewMetadata(entry: AssetHistoryEntry) {
    if (!entry.id) return;
    const generation = requestGeneration.current;
    setBusy(true);
    setError('');
    setNotice('');
    setResult(undefined);
    try {
      const response = await sendChainRequest<AssetPreview>({ type: 'chain.assetMetadataPreview', request: { accountId: account.id, historyId: entry.id } });
      if (generation === requestGeneration.current) {
        setMetadataId(entry.id);
        setPreview(response.data);
      }
    } catch (caught) {
      if (generation === requestGeneration.current) setError(caught instanceof Error ? caught.message : 'Не удалось рассчитать метаданные');
    } finally {
      if (generation === requestGeneration.current) setBusy(false);
    }
  }

  async function submit() {
    if (!preview || hasPending) return;
    const generation = requestGeneration.current;
    setBusy(true);
    setSigning(true);
    setError('');
    setNotice('');
    try {
      const response = metadataId
        ? await sendChainRequest<AssetResult>({ type: 'chain.assetMetadataSubmit', request: { accountId: account.id, historyId: metadataId, maxFee: preview.fee } })
        : await sendChainRequest<AssetResult>({ type: 'chain.assetSubmit', request: { accountId: account.id, input: input(), maxFee: preview.fee, confirmedPreview: preview } });
      if (generation !== requestGeneration.current) return;
      setResult(response.data);
      setPreview(undefined);
      setMetadataId('');
      if (response.data.status === 'finalized') setNotice(metadataId ? 'Метаданные актива финализированы' : response.data.operation === 'create' ? 'Актив и метаданные финализированы двумя транзакциями' : 'Транзакция актива финализирована');
      else if (response.data.status === 'metadataRequired') setNotice('Актив создан. Проверьте и подпишите его метаданные, чтобы завершить.');
      else if (response.data.status === 'pending') setNotice('Отправлено. Ожидаем финализацию; не отправляйте повторно.');
      else setError('Транзакция актива не была успешно финализирована. Проверьте её историю перед повторной попыткой.');
      await refresh(generation);
    } catch (caught) {
      if (generation === requestGeneration.current) {
        setError(caught instanceof Error ? caught.message : 'Транзакция актива не удалась');
        await refresh(generation);
      }
    } finally {
      if (generation === requestGeneration.current) {
        setBusy(false);
        setSigning(false);
      }
    }
  }

  return (
    <details className="assets-panel">
      <summary>Community-активы</summary>
      <div className="assets-content">
        {!balances.supported ? (
          <p className="watch-note">Этот runtime пока не поддерживает community-активы.</p>
        ) : (
          <>
            {balances.truncated && <p className="watch-note">Загружены только первые 200 проиндексированных балансов активов.</p>}
            <div className="asset-balances">
              {balances.assets.length ? balances.assets.map((asset) => (
                <button key={asset.assetId} type="button" title={`Непроверенный community-актив. Владелец: ${asset.ownerAddress}`} onClick={() => { setAssetId(String(asset.assetId)); changeOperation('transfer'); }}>
                  <span><strong>{asset.symbol || `#${asset.assetId}`}</strong><small>{asset.name || `Актив ${asset.assetId}`} · ID {asset.assetId} · НЕ ПРОВЕРЕН</small></span>
                  <b>{formatAsset(asset.balance || '0', asset.decimals, asset.symbol)}</b>
                </button>
              )) : <p className="watch-note">Балансов community-активов на этом аккаунте нет.</p>}
            </div>
          </>
        )}

        {account.kind !== 'watchOnly' && balances.supported && (
          <div className="asset-operations">
            <div className="account-tabs" role="tablist" aria-label="Операции с активами">
              {OPERATIONS.map((item) => <button key={item.id} type="button" role="tab" aria-selected={operation === item.id} onClick={() => changeOperation(item.id)}>{item.label}</button>)}
            </div>
            {hasPending && <p className="watch-note">Есть незавершённая транзакция с активом. Дождитесь финального статуса перед подписью следующей.</p>}
            <form className="form-stack" onSubmit={calculate}>
              {operation === 'create' ? (
                <>
                  <p>Создание резервирует 100 MFC плюс депозиты за метаданные. Создание и метаданные проверяются и подписываются отдельно. Имена и символы не проходят проверку.</p>
                  <label>Название актива<input value={name} onChange={(event) => { setName(event.target.value); setPreview(undefined); }} maxLength={64} required /></label>
                  <label>Символ<input value={symbol} onChange={(event) => { setSymbol(event.target.value.toUpperCase()); setPreview(undefined); }} maxLength={16} required /></label>
                  <label>Десятичных знаков<input type="number" min={0} max={18} step={1} value={decimals} onChange={(event) => { setDecimals(Number(event.target.value)); setPreview(undefined); }} required /></label>
                </>
              ) : (
                <>
                  <label>ID актива<input value={assetId} onChange={(event) => { setAssetId(event.target.value); setPreview(undefined); }} inputMode="numeric" placeholder="1" required /></label>
                  <label>Сумма<input value={amount} onChange={(event) => { setAmount(event.target.value); setPreview(undefined); }} inputMode="decimal" placeholder="0.001" required /></label>
                  {operation === 'transfer' && <label>Адрес получателя<input value={recipient} onChange={(event) => { setRecipient(event.target.value); setPreview(undefined); }} placeholder={`${ADDRESS_HRP}1…`} autoComplete="off" required /></label>}
                  {operation === 'mint' && <p>Выпускать может только эмиттер. Новые единицы зачисляются выбранному аккаунту.</p>}
                </>
              )}
              <button className="primary-button" type="submit" disabled={busy || hasPending}>Проверить операцию</button>
            </form>
            {preview && (
              <div className="preview-card">
                <div className="confirmation-address"><span>{metadataId ? 'УСТАНОВКА МЕТАДАННЫХ' : preview.operation.toUpperCase()} · АКТИВ #{preview.assetId} · {NETWORK_LABEL.toUpperCase()} · НЕ ПРОВЕРЕН</span><code>{preview.name || 'Метаданные не заданы'} {preview.symbol ? `(${preview.symbol})` : ''}</code></div>
                {preview.recipient && <div className="confirmation-address"><span>Получатель</span><code>{preview.recipient}</code></div>}
                {preview.operation !== 'create' && <p>Сумма <strong>{formatAsset(preview.amount, preview.decimals, preview.symbol)}</strong></p>}
                <p>{metadataId ? 'Максимальный общий газ (создание + метаданные)' : 'Максимальный общий газ'} <strong>{formatMfc(preview.fee)}</strong></p>
                <p>{metadataId ? 'Газ + резерв метаданных' : 'Газ + возвратные резервы'} <strong>{formatMfc(preview.nativeTotal)}</strong></p>
                <p>Остаток нативного MFC <strong>{formatMfc(preview.remaining)}</strong></p>
                <button className="primary-button" type="button" disabled={busy || hasPending} onClick={submit}>{metadataId ? 'Подписать метаданные' : preview.operation === 'create' ? 'Подписать создание актива' : 'Подписать и отправить'}</button>
              </div>
            )}
            {signing && <div className="transaction-state" role="status"><span className="transaction-spinner" aria-hidden="true"></span><p>Подписываем и отправляем. Ожидание финализации…</p></div>}
            {result && <p className="form-notice">{result.status}: <code>{shortHash(result.hash)}</code></p>}
          </div>
        )}
        {account.kind === 'watchOnly' && <p className="watch-note">Watch-only аккаунты не могут создавать, выпускать или переводить активы.</p>}
        {error && <p className="form-error" role="alert">{error}</p>}
        {notice && <p className="form-notice" role="status">{notice}</p>}

        <section className="asset-history">
          <h3>История активов</h3>
          {historyPage?.source === 'local' && <p className="watch-note">Explorer недоступен. Показана только локальная история активов.</p>}
          {history.length ? history.slice(0, 5).map((entry) => (
            <article className="history-row" key={entry.id || entry.hash}>
              <span className="history-amount">{historyAmount(entry)}</span>
              <small>#{entry.assetId} · {entry.status}</small>
              <button className="history-copy" type="button" title="Скопировать ссылку на Explorer" aria-label="Скопировать ссылку на Explorer" onClick={() => void copyHistoryLink(entry)}>
                <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><rect x="9" y="9" width="11" height="11" rx="2"></rect><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path></svg>
                {copiedHash === (entry.hash || entry.id) && <span className="history-copy-feedback" role="status">Ссылка скопирована</span>}
              </button>
              {entry.status === 'metadataRequired' && <button className="secondary-button" type="button" disabled={busy} onClick={() => reviewMetadata(entry)}>Проверить метаданные</button>}
            </article>
          )) : <p className="watch-note">Операций с активами пока нет.</p>}
        </section>
      </div>
    </details>
  );
}
