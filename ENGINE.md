# Multi-chain view engine (phase 1: view only)

The seed phrase of an MFC **seed** account also gives addresses on 18 other networks. The wallet shows
those addresses and their native balances. It does not sign, send or import anything on those networks.
This is the base for swaps later.

Code: `src/background/multichain/` (`derive.ts`, `balances.ts`, `endpoints.json`, `index.ts`) and
`src/shared/multichain.ts` (types).

## API for the UI

The UI sends messages to the background, the same way as `chain.*`. Only the privileged wallet UI may send
them (the same sender check as the other wallet messages).

| Message | Returns | Notes |
|---|---|---|
| `{ type: 'multichain.settings' }` | `MultichainSettings` `{ balancesOptIn, oneAtATime, prompted }` | Balances off, one network at a time on, question not asked yet by default. |
| `{ type: 'multichain.setBalancesOptIn', request: { enabled, oneAtATime? } }` | `MultichainSettings` | Set only after the user answered the privacy question (or in Settings → Networks). Any answer sets `prompted`. |
| `{ type: 'multichain.addresses', request: { id, password? } }` | `MultichainAddresses` | `id` is the wallet account id (`PublicAccount.id`). The first derivation for an account needs the wallet password (or biometrics returning it), as a signature does (D-09); later calls are served from the cache of public addresses without it. |
| `{ type: 'multichain.balance', request: { chain, address } }` | `NativeBalance` | Call it only while the screen is open, once per address shown. |

The background functions are `getMultichainAddresses(id)`, `getNativeBalance(chain, address)`,
`getMultichainSettings()`, `setBalancesOptIn(enabled)` and `forgetMultichainAddresses(id)` (called on
account removal).

- `MultichainAddresses` is `{ supported: true, addresses: ChainAddress[] }` or `{ supported: false, reason }`.
  The reason is `notSeedAccount` for private-key and watch-only accounts. It is `unsupportedSeed` when the
  stored secret is not a plain English BIP-39 phrase, or when the phrase's sr25519 key is not this MFC account.
  An account imported with a `//…` derivation suffix gets `unsupportedSeed` and is **excluded**. The wallet
  does not accept such phrases today (`mnemonicValidate` refuses them), so this only guards against that.
- `ChainAddress` has these fields: `chain`, `address` (what to show and to query), `path`, `curve`, the
  optional `alternates[]` («also check» addresses: `label`, `path`, `address`) and the optional `forms`
  (TON `raw`/`bounceable`, Hedera DER `alias`).
- `NativeBalance` has these fields: `amount` is the exact integer in base units as a decimal string, plus
  `decimals` and `symbol`. The optional `pending` is the UTXO unconfirmed delta, which may be negative.
  `accountIds` lists the Hedera accounts the mirror reports for the key (an answer with another key is refused). The
  mirror can still be wrong, so the UI shows the ID as not verified and never offers it for receiving. `details` holds Polkadot `reserved`/`frozen` and
  NEAR `locked`. `source` is the endpoint origin that answered. Format the amount with BigInt arithmetic,
  never with floats.
- Errors come back as `{ ok: false, error }`:
  - `Balances on other networks are turned off`: no opt-in.
  - `Unknown address`: not an address this wallet derived.
  - `Wallet is locked`.
  - `<Chain>: no endpoint answered`.

To derive the addresses, the vault must be unlocked and the password confirmed once per account. After that, the public addresses
come from the cache, which is versioned by `DERIVATION_VERSION`.

## Derivation paths

The empty BIP-39 passphrase is used, as in the MFC wallet. secp256k1 keys use BIP-32. ed25519 keys use
SLIP-0010, which allows hardened steps only.

| Chain | Path | Address | Matches | Vector in tests |
|---|---|---|---|---|
| Bitcoin | `m/84'/0'/0'/0/0` | P2WPKH `bc1q…` | Trust, Electrum segwit, Ledger native segwit, BlueWallet | BIP-84 (abandon…about), wallet-core |
| Bitcoin, also check | `m/44'/0'/0'/0/0` | P2PKH `1…` | legacy wallets | wallet-core StoredKeyTests |
| Litecoin | `m/84'/2'/0'/0/0` | `ltc1q…` | Trust, Ledger native segwit | wallet-core |
| Dogecoin | `m/44'/3'/0'/0/0` | `D…` | Trust, Ledger, Dogecoin Core HD | wallet-core |
| EVM ×6 | `m/44'/60'/0'/0/0` | EIP-55, same on all six | MetaMask, Trust, Rabby | Hardhat «test…junk», wallet-core |
| Solana | `m/44'/501'/0'/0'` | base58 | Phantom, Solflare, Backpack | wallet-core (Derivation `solana`) |
| Solana, also check | `m/44'/501'/0'` | base58 | Trust Wallet, Ledger Live | wallet-core |
| Cosmos Hub | `m/44'/118'/0'/0/0` | `cosmos1…` | Keplr, Leap, Trust | wallet-core |
| Tron | `m/44'/195'/0'/0/0` | `T…` | TronLink, Trust | wallet-core |
| TON | `m/44'/607'/0'` + wallet v4R2, subwallet 698983191 | `UQ…` (non-bounceable) | Trust Wallet, Ledger | wallet-core (two phrases + raw key) |
| NEAR | `m/44'/397'/0'` | implicit account (hex of the key) | NEAR wallets, Trust | wallet-core |
| Aptos | `m/44'/637'/0'/0'/0'` | `sha3(pk‖0x00)` | Petra, Trust | wallet-core |
| Sui | `m/44'/784'/0'/0'/0'` | `blake2b(0x00‖pk)` | Sui Wallet/Slush, Suiet, Trust | wallet-core |
| Hedera | `m/44'/3030'/0'/0'/0'` | ed25519 public key; the account ID comes from the mirror node | Hedera SDK `toStandardEd25519PrivateKey`, HashPack | hiero-sdk-js Mnemonic tests |
| Polkadot | sr25519, no path (the MFC key itself) | SS58 prefix 0 | Polkadot.js, Talisman, SubWallet, Nova | subkey README |

The sources and their commits are cited at the top of `tests/multichain-derive.test.mjs`.

## Endpoints (`src/background/multichain/endpoints.json`)

All of these endpoints are key-free and use https. They are tried in order and the first valid answer
wins. The timeout is 8 s. Calls to the same host are spaced at 250 ms, toncenter at 1.1 s and
BlockCypher at 400 ms. An answer is reused for 30 s. Where the protocol allows, each answer is checked for
the right network: EVM `eth_chainId`, Solana and Polkadot genesis hash, Sui chain identifier, Cosmos denom.

| Chain | Primary | Fallback |
|---|---|---|
| Bitcoin | mempool.space/api | blockstream.info/api |
| Litecoin | litecoinspace.org/api | api.blockcypher.com/v1/ltc/main |
| Dogecoin | api.blockcypher.com/v1/doge/main | api.bitcore.io/api/DOGE/mainnet |
| Ethereum | ethereum-rpc.publicnode.com | eth.drpc.org, 1rpc.io/eth |
| BNB Chain | bsc-rpc.publicnode.com | bsc-dataseed.bnbchain.org |
| Polygon | polygon-bor-rpc.publicnode.com | polygon.drpc.org |
| Arbitrum One | arbitrum-one-rpc.publicnode.com | arb1.arbitrum.io/rpc |
| Base | base-rpc.publicnode.com | mainnet.base.org |
| Avalanche C | avalanche-c-chain-rpc.publicnode.com | api.avax.network/ext/bc/C/rpc |
| Solana | solana-rpc.publicnode.com | — (api.mainnet-beta.solana.com answers 403 to browser origins) |
| Cosmos Hub | cosmos-rest.publicnode.com | rest.cosmos.directory/cosmoshub |
| Tron | api.trongrid.io | tron-rpc.publicnode.com |
| TON | toncenter.com/api/v2 | tonapi.io/v2 |
| NEAR | free.rpc.fastnear.com | rpc.mainnet.near.org |
| Aptos | fullnode.mainnet.aptoslabs.com/v1 | aptos-rest.publicnode.com/v1 |
| Sui | graphql.mainnet.sui.io/graphql | — (JSON-RPC on public nodes is retired) |
| Hedera | mainnet-public.mirrornode.hedera.com | mainnet.mirrornode.hedera.com |
| Polkadot | polkadot-asset-hub-rpc.polkadot.io | asset-hub-polkadot-rpc.n.dwellir.com |

Polkadot balances moved to Asset Hub (the issuance there is about 1.72 B DOT, and about 0.24 M DOT on the
relay chain), so the engine reads `System.Account` on Asset Hub. `amount` is `free`.

**Manifest/CSP:** `scripts/build.mjs` adds every origin from `endpoints.json` to `connect-src` in the
extension manifest and in the web/Android `index.html`. There are **no new `host_permissions`** and no new
permissions. Every endpoint answers CORS for an extension origin, which `npm run test:multichain-live`
checks. There is no `eval` and no remote code. The new libraries are pure JS and are bundled.

Live check (opt-in, public test-vector addresses only): `MFC_LIVE=1 npm run test:multichain-live`.

## Privacy

- The phrase is read from the vault inside the background only, after unlock, the same way signing reads
  it. It is used for derivation and then dropped. Seeds, HD nodes and ed25519 private keys are overwritten
  after use. Strings, including the phrase itself, cannot be wiped in JS.
- Nothing secret is stored or returned. Only public addresses are cached, under
  `mfcoin.multichain.addresses.v1`. Nothing is logged: fetch errors are swallowed on purpose, because they
  would name the address.
- No network traffic happens without the opt-in. Even then, traffic happens only when the UI asks for a
  balance and only for addresses the wallet derived itself. There are no timers, alarms or background
  refresh.
- Requests carry no cookies (`credentials: 'omit'`), no referrer and no redirects.
- With the opt-in on, each endpoint operator sees the IP address and the queried address. Two operators
  (publicnode, BlockCypher) serve several chains, so they can link the addresses of one person across
  chains. The opt-in text in the UI should say this.

## Not supported (phase 1)

- Signing or sending on any other chain. Tokens (ERC-20, SPL, TRC-20, jettons, Cosmos IBC denoms). Staking
  balances. NEAR named accounts. Aptos accounts whose key was rotated. Hedera ECDSA accounts.
- Address index 0 of account 0 only. For BTC, LTC and DOGE the balance is the balance of that one address.
  Wallets that use change addresses and gap-limit scanning (Electrum, BlueWallet, Ledger) may hold more
  under other addresses.
- Other phrases or keys for other chains cannot be imported. Private-key and watch-only MFC accounts get
  no multi-chain addresses. There is no BIP-39 passphrase («25th word»).
- Other derivation schemes. Tonkeeper's own 24-word TON mnemonic, Ledger Live EVM `m/44'/60'/x'/0/0`,
  Ledger Polkadot ed25519, and Trust Wallet's Hedera `m/44'/3030'/0'/0'/0` (non-hardened last step) and
  Polkadot `m/44'/354'/…` ed25519 are all not shown.
- Testnets of other chains. A Testnet 2 build of the wallet still shows the main networks of other chains.

## UI (0.7.33)

`src/ui/multichain-view.ts` holds the rules as pure functions (tested in `tests/multichain-ui.test.mjs`),
`src/ui/useMultichain.ts` the in-memory state, `src/ui/Networks.tsx` the network bar, the pop-over list, one
screen per network, «All networks», the privacy question and Settings → Networks.

- The network bar is shown only for seed accounts (`showsNetworkSwitcher`); any other account always shows MFC.
- No balance request before the opt-in (`balancesToFetch`). With «one network at a time» (default) only the
  opened network is asked; «All networks» asks all only on «Check all».
- A balance is shown only when the last request for it succeeded. While asking and after a failure the
  number is gone and the error names the network. The list drops answers older than 60 s.
- Balances live in memory only and are dropped on account change and lock. There are no timers.
- The switcher lists the MFC network of this build only (Main Net build or Testnet 2 build).
