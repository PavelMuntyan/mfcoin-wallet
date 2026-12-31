# MFCoin Wallet

A lightweight, English-only, non-custodial browser wallet for the MFCoin community. The trusted core signs only for MFChain and for a narrowly restricted MF Tokens provider, not for other chains or arbitrary dApps. Other networks are view only.

## Security boundaries

- Only Sr25519 accounts and canonical `tmfcx`/`mfcx` addresses.
- PBKDF2-SHA256 with 600,000 iterations and AES-GCM-256 with account-bound additional authenticated data.
- Secrets remain encrypted in extension storage. A 15-minute inactivity timer clears the vault key from the service worker.
- New accounts are saved only after three randomly selected backup words are confirmed.
- Secret export and account deletion require the wallet password. Revealed secrets disappear after 10 seconds.
- Watch-only accounts cannot sign or export a private key, including direct background calls.
- Public-key verification before signing, pinned genesis checks on every new chain operation, and recipient-network validation.
- Two content scripts run only on `https://mf.life/account/` and `https://mf.life/tokens/`; the background refuses requests from any other page of the site. This reduces exposure and is not a security boundary between pages of one origin; the wallet's own confirmation is. Account sharing requires explicit approval, and every asset operation requires separate wallet confirmation in the existing side panel. No arbitrary signing, seed phrase, private key or automatic transaction is exposed.
- Optional biometric unlock on supported devices: Android Keystore on Android and WebAuthn PRF on desktop. Password and derived keys are not persisted, and password unlock remains available.
- No `tabs` permission, telemetry or remote configuration.

## Implemented

- Create an Sr25519 account with mandatory backup confirmation.
- Import seed phrases and 32-byte private keys; add and switch watch-only accounts.
- Native MFC spendable balance and canonical Receive QR codes.
- Runtime gas preview with full recipient/network confirmation and a fee cap rechecked immediately before signing.
- One review, one signature: the background uses a reviewed payment, batch or token operation once, only for the account and network it was made for.
- Mortal transfers with a 64-block lifetime, `pending`, `finalized`, `failed` and `dropped` states.
- Burn MFC: a payment to the zero address opens a burn review of its own. It is signed only after the exact word BURN and the password or biometrics; the background refuses the zero address for MFC in any other request, and neither a site nor Send to many can burn MFC.
- Send to many: one all-or-nothing transaction (`utility.batchAll`) pays up to 100 recipients in MFC or one community asset, entered row by row or pasted as CSV (`address,amount[,asset]`). Every recipient is checked before signing, repeated addresses are flagged, and the total fee is capped at 1 MFC.
- Several RPC endpoints per build (`MFCOIN_RPC_URL` takes a comma-separated list) with automatic fallback when one stops answering; an endpoint that reports another genesis is never used.
- Pending history is stored before broadcast and reconciled only through the mortal expiry block after timeout or service-worker restart. Native and asset operations share an account lock and cross-history pending checks.
- A transaction is `finalized` or `failed` only on its own success or failure event. If the events of its final block cannot be read (for example when a runtime upgrade is in the same block), it stays `pending` and the block is read again over a new connection until they can. `failed` lets the account sign again, so it also needs a second endpoint that has the same transaction in the same block; until then the transaction stays `pending`.
- A node that refuses a transaction does not settle it: the account stays held (`checking`) until every block of the transaction's own era is final and has been read twice, the second time through another endpoint than the one that refused and, with three endpoints, than the one just read. The era starts at a block header whose hash the wallet computes itself. Only then is it "not included" and can be sent again. If no other endpoint answers, the check goes on. A build with one endpoint reads the blocks again over a new connection to the same one, so list at least two endpoints in a release build.
- Explorer-backed incoming and outgoing history with rewards, fees, 30-event pages and links to finalized blocks and transactions. Responses are schema-validated; Explorer outages fall back to a clearly marked local-only view.
- Native community-asset balances and 30-event account history. Assets are always marked unverified and identified by ID. Create and metadata are reviewed and signed separately, with an explicit retry after failed or expired metadata.
- Asset operations revalidate the account, network, public key, genesis, issuer or balance and a user-approved fee cap in the background. Pending operations are bounded by their mortal expiry and never rebroadcast automatically.
- The MF Tokens provider supports create (with metadata in the same approval), mint, transfer, burn, freeze, unfreeze, turning additional mint off and clearing the token details. The last two are not permanent: the asset owner keeps the right to appoint an issuer and to set the details again. Token logo, website and X fields are not available on Main Net (runtime 125 has no asset-metadata pallet for them). Creation keeps its history ID so a retry cannot create a duplicate asset.
- Digital Assets records requested by mf.life pages: see [Digital Assets provider methods](#digital-assets-provider-methods).
- Other networks, view only: addresses of the account's own seed phrase and native balances on 17 networks (Bitcoin, Litecoin, Dogecoin, six EVM chains, Solana, Cosmos, Tron, TON, NEAR, Aptos, Sui, Polkadot). Addresses are derived on the device. Balances are off until the user allows them, because third-party public services then see the IP address and the addresses asked. `npm run test:multichain-live` checks these services.
- A view-only list of the Digital Assets recorded by the address (Main Net). Previews come from `ipfs.mf.life`, and only while the section is open.
- Settings with password-gated seed/private-key export, timed reveal, clipboard copy and account deletion.
- One-click copying of the public 32-byte AccountId (Hex) for mining, alongside the canonical receive address and without exposing account secrets.
- MF Life visual language, dark theme by default and a light-theme toggle.
- Browser side panel support on Chrome 116+: clicking the extension icon opens the right-hand panel, while the existing popup remains available through the extension menu.

## Deliberately deferred

- Arbitrary dApp connections and arbitrary external signing.
- Sending on other networks (Bitcoin, EVM chains, TON and others). Their addresses and native balances are view only.
- Swaps until a reviewed protocol or pallet exists.
- Hardware wallets, proxies and advanced multisig workflows.

## Digital Assets provider methods

Main Net build only. A page detects support with `mfc_getNetwork`: `methods` must include `mfc_previewDigitalAssets` and `mfc_submitDigitalAssets`. Versions before these methods do not answer a method they do not know (the promise stays pending), so ask `mfc_getNetwork` first; from this version on such a call is rejected with `Unsupported provider method`.

Both methods take the same input and need a site connected with `mfc_requestAccounts`:

```js
{ address: 'mfcx1…', assets: [{ metadataCid: 'bafkrei…', contentSha256: '<64 lowercase hex>', name: 'Shown to the user' }] }
```

- `address` is the account connected to the site. `assets` has 1 to 20 items; the same CID and hash may not be listed twice; unknown fields are refused.
- `metadataCid` is a canonical CIDv1 (base32, raw codec, sha2-256). `name` has 1 to 200 characters, is shown as given by the site without control and direction-changing characters, and is never written on chain.
- `mfc_previewDigitalAssets` opens no window and returns `{ fee, remaining, count }`; `fee` and `remaining` are strings in base units (12 decimals).
- `mfc_submitDigitalAssets` asks for one approval with the password or biometrics and returns `{ status, extrinsicHash, blockHash, blockNumber, fee, error? }` with `status` `finalized`, `pending` (not final within the waiting time: look the hash up before trying again), `failed` or `dropped`.

The wallet writes `MFCONT1:REC:<metadataCid>:<contentSha256>` itself: `system.remarkWithEvent` for one asset, `utility.batchAll` of them for several. Nothing else can be signed through these methods.

`MFC_LIVE=1 npm run test:digital-assets-live` checks both transactions against the Main Net metadata and prints the current fees; it signs and sends nothing.

## Secret-export limitation

The extension cannot prevent screenshots, screen recordings, photographs, clipboard managers or other applications from reading an exported secret. Timed reveal reduces exposure but does not guarantee secrecy. Copy only in a private place and clear the clipboard after use.

## Development

Requires Node.js 20.20 or newer.

```sh
npm ci
npm run typecheck
npm test
```
