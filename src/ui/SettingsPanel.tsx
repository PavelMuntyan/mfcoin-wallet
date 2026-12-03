import { FormEvent, useEffect, useState } from 'react';
import { sendWalletRequest } from './api';
import type { PublicAccount, SecretFormat, WalletState } from '../shared/accounts';
import { disableBiometric, getBiometricStatus, type BiometricStatus } from '../web/biometric';

interface Props {
  account: PublicAccount;
  onChange: (state: WalletState) => void;
  onDeleted: (state: WalletState) => void;
}

function CopyIcon() {
  return <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true"><rect x="5.5" y="5.5" width="8" height="8" rx="1.5" fill="none" stroke="currentColor" /><path d="M3.5 10.5h-1v-9h9v1" fill="none" stroke="currentColor" /></svg>;
}

export default function SettingsPanel({ account, onChange, onDeleted }: Props) {
  const [format, setFormat] = useState<SecretFormat>(account.kind === 'seed' ? 'seedPhrase' : 'privateKey');
  const [password, setPassword] = useState('');
  const [deletePassword, setDeletePassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [secret, setSecret] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [showDelete, setShowDelete] = useState(false);
  const [biometric, setBiometric] = useState<BiometricStatus>({ supported: false, available: false, enabled: false });

  useEffect(() => {
    setFormat(account.kind === 'seed' ? 'seedPhrase' : 'privateKey');
    setPassword('');
    setDeletePassword('');
    setConfirmation('');
    setSecret('');
    setShowDelete(false);
    setError('');
    setNotice('');
    void getBiometricStatus().then(setBiometric);
  }, [account.id, account.kind]);

  useEffect(() => {
    if (!secret) return;
    const timer = setTimeout(() => setSecret(''), 10_000);
    return () => clearTimeout(timer);
  }, [secret]);

  async function reveal(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError('');
    setNotice('');
    setSecret('');
    try {
      const response = await sendWalletRequest({ type: 'accounts.exportSecret', request: { id: account.id, password, format } });
      if (!response.secret) throw new Error('Не удалось экспортировать секрет');
      setSecret(response.secret);
      setPassword('');
      onChange(response.state);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Не удалось экспортировать секрет');
    } finally {
      setBusy(false);
    }
  }

  async function copySecret() {
    if (!secret) return;
    try {
      await navigator.clipboard.writeText(secret);
      setNotice('Секрет скопирован. История буфера обмена и другие приложения могут его увидеть. Очистите буфер после использования.');
    } catch {
      setError('Доступ к буферу обмена запрещён');
    }
  }

  function disableBiometrics() {
    setError('');
    setNotice('');
    try {
      disableBiometric();
      setBiometric({ ...biometric, enabled: false });
      setNotice('Биометрическая разблокировка отключена. Пароль кошелька по-прежнему требуется.');
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Не удалось отключить биометрическую разблокировку');
    }
  }

  async function remove(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const response = await sendWalletRequest({ type: 'accounts.remove', request: { id: account.id, password: deletePassword } });
      setDeletePassword('');
      setConfirmation('');
      setSecret('');
      onDeleted(response.state);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Не удалось удалить аккаунт');
    } finally {
      setBusy(false);
    }
  }

  return (
    <details className="settings-panel">
      <summary>Настройки</summary>
      <div className="settings-content">
        <section>
          <h3>Безопасность и резервные копии</h3>
          {biometric.supported && (
            <div className="biometric-setting">
              <div>
                <h4>Биометрическая разблокировка</h4>
                <p>{biometric.enabled ? 'Включено на этом устройстве. Зашифрованные данные защищены Android Keystore.' : biometric.available ? 'Чтобы включить биометрию, заблокируйте кошелёк и отметьте биометрическую опцию при входе с паролем.' : 'Совместимая биометрическая аутентификация сейчас не настроена.'}</p>
              </div>
              {biometric.enabled && <button className="secondary-button" type="button" onClick={disableBiometrics}>Отключить</button>}
            </div>
          )}
          {account.kind !== 'watchOnly' ? (
            <>
              <p>Экспортируйте только в приватном месте. Любой, кто увидит этот секрет, получит контроль над вашими средствами. Скриншоты, запись экрана, другие приложения и история буфера обмена могут его раскрыть.</p>
              <form className="form-stack" onSubmit={reveal}>
                {account.kind === 'seed' && (
                  <div className="export-format" role="group" aria-label="Формат экспорта">
                    <span className="field-label">Формат экспорта</span>
                    <div className="export-format-buttons">
                      <button type="button" aria-pressed={format === 'seedPhrase'} onClick={() => { setFormat('seedPhrase'); setSecret(''); }}>Сид-фраза</button>
                      <button type="button" aria-pressed={format === 'privateKey'} onClick={() => { setFormat('privateKey'); setSecret(''); }}>Приватный ключ · Sr25519</button>
                    </div>
                    {format === 'privateKey' && <small>32-байтный секретный сид Sr25519</small>}
                  </div>
                )}
                <label>Пароль кошелька<input type="password" value={password} onChange={(event) => setPassword(event.target.value)} autoComplete="current-password" required /></label>
                <button className="secondary-button" type="submit" disabled={busy}>Показать секрет на 10 секунд</button>
              </form>
              <div className="secret-export">
                <code>{secret || '•••••••••••••••••••••••••••••••••••'}</code>
                <div className="secret-actions">
                  {secret && <button className="text-button" type="button" onClick={() => setSecret('')}>Скрыть сейчас</button>}
                  <button className="text-button copy-secret-button" type="button" disabled={!secret} onClick={copySecret}><CopyIcon /> Копировать секрет</button>
                </div>
              </div>
            </>
          ) : (
            <p>Этот watch-only аккаунт содержит только публичный адрес. Приватного ключа для экспорта нет.</p>
          )}
        </section>

        <section className="delete-section">
          <h3>Удалить аккаунт</h3>
          {!showDelete ? (
            <button className="secondary-button" type="button" onClick={() => setShowDelete(true)}>Удалить с этого устройства</button>
          ) : (
            <form className="form-stack" onSubmit={remove}>
              <p>Это удалит аккаунт и его локальную историю. Без резервной копии сид-фразы или приватного ключа восстановить средства невозможно.</p>
              <label>Введите DELETE для подтверждения<input value={confirmation} onChange={(event) => setConfirmation(event.target.value)} autoComplete="off" required pattern="DELETE" /></label>
              <label>Пароль кошелька<input type="password" value={deletePassword} onChange={(event) => setDeletePassword(event.target.value)} autoComplete="current-password" required /></label>
              <div className="delete-actions">
                <button className="secondary-button" type="button" onClick={() => { setShowDelete(false); setConfirmation(''); setDeletePassword(''); }}>Отмена</button>
                <button className="danger-button" type="submit" disabled={busy || confirmation !== 'DELETE'}>Удалить аккаунт</button>
              </div>
            </form>
          )}
        </section>
        {error && <p className="form-error" role="alert">{error}</p>}
        {notice && <p className="form-notice" role="status">{notice}</p>}
      </div>
    </details>
  );
}
