# MFCoin Wallet

> **⚠️ НЕОФИЦИАЛЬНАЯ РУССКАЯ ЛОКАЛИЗАЦИЯ**
> Это форк [PavelMuntyan/mfcoin-wallet](https://github.com/PavelMuntyan/mfcoin-wallet) (версия 0.7.15)
> с полным русским переводом интерфейса и сообщений. Оригинальный кошелёк — English-only by design.
> Переведены только пользовательские строки: криптография, подпись транзакций, хранение ключей
> и логика верификации не изменялись. Тесты в `tests/` могут ссылаться на английские строки оригинала.
> Сборка Main Net: `MFCOIN_NETWORK=mainnet MFCOIN_RPC_URL=wss://mf.life/mainnet-ws
> MFCOIN_EXPLORER_URL=https://mf.life/api/mainnet-explorer
> MFCOIN_EXPLORER_WEB_URL=https://mf.life/mainnet-explorer
> MFCOIN_GENESIS_HASH=0x1a468127d7396489006914e0b82cbf7638f0447b044b41e0b64a456e1be2be7e npm run build`

A lightweight, English-only, non-custodial browser wallet for the MFCoin community. The trusted core supports MFChain and a narrowly restricted MF Tokens provider, not unrelated chains or arbitrary dApps.

## Security boundaries

- Only Sr25519 accounts and canonical `tmfcx`/`mfcx` addresses.
- PBKDF2-SHA256 with 600,000 iterations and AES-GCM-256 with account-bound additional authenticated data.
- Secrets remain encrypted in extension storage. A 15-minute inactivity timer clears the vault key from the service worker.
- New accounts are saved only after three randomly selected backup words are confirmed.
- Secret export and account deletion require the wallet password. Revealed secrets disappear after 10 seconds.
- Watch-only accounts cannot sign or export a private key, including direct background calls.
- Public-key verification before signing, pinned genesis checks on every new chain operation, and recipient-network validation.
- Two content scripts run only on `https://mf.life`. Account sharing requires explicit approval, and every asset operation requires separate wallet confirmation in the existing side panel. No arbitrary signing, seed phrase, private key or automatic transaction is exposed.
- Optional biometric unlock on supported devices: Android Keystore on Android and WebAuthn PRF on desktop. Password and derived keys are not persisted, and password unlock remains available.
- No `tabs` permission, telemetry or remote configuration.

## Implemented

- Create an Sr25519 account with mandatory backup confirmation.
- Import seed phrases and 32-byte private keys; add and switch watch-only accounts.
- Native MFC spendable balance and canonical Receive QR codes.
- Runtime gas preview with full recipient/network confirmation and a fee cap rechecked immediately before signing.
- Mortal transfers with a 64-block lifetime, `pending`, `finalized`, `failed` and `dropped` states.
- Pending history is stored before broadcast and reconciled only through the mortal expiry block after timeout or service-worker restart. Native and asset operations share an account lock and cross-history pending checks.
- Explorer-backed incoming and outgoing history with rewards, fees, 30-event pages and links to finalized blocks and transactions. Responses are schema-validated; Explorer outages fall back to a clearly marked local-only view.
- Native community-asset balances and 30-event account history. Assets are always marked unverified and identified by ID. Create and metadata are reviewed and signed separately, with an explicit retry after failed or expired metadata.
- Asset operations revalidate the account, network, public key, genesis, issuer or balance and a user-approved fee cap in the background. Pending operations are bounded by their mortal expiry and never rebroadcast automatically.
- The MF Tokens provider supports create, metadata, mint, transfer, burn, permanent mint locking and runtime 118 project metadata. Creation preserves its history ID through create → metadata → initial mint to prevent duplicate assets.
- Settings with password-gated seed/private-key export, timed reveal, clipboard copy and account deletion.
- One-click copying of the public 32-byte AccountId (Hex) for mining, alongside the canonical receive address and without exposing account secrets.
- MF Life visual language, dark theme by default and a light-theme toggle.
- Browser side panel support on Chrome 116+: clicking the extension icon opens the right-hand panel, while the existing popup remains available through the extension menu.

## Deliberately deferred

- Arbitrary dApp connections and arbitrary external signing.
- EVM, TON, Cardano, Bitcoin and unrelated chains.
- Swaps until a reviewed protocol or pallet exists.
- Hardware wallets, proxies and advanced multisig workflows.

## Secret-export limitation

The extension cannot prevent screenshots, screen recordings, photographs, clipboard managers or other applications from reading an exported secret. Timed reveal reduces exposure but does not guarantee secrecy. Copy only in a private place and clear the clipboard after use.

## Development

Requires Node.js 20.20 or newer.

```sh
npm ci
npm run typecheck
npm test
```
