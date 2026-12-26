# Android wallet

The Android application wraps the same wallet logic as the browser extension. `src/web/chrome-shim.ts` adapts extension storage and runtime messaging to the web build; secrets remain encrypted by the existing wallet vault. The native wrapper requests `INTERNET` and `USE_BIOMETRIC`, disables backups and WebView debugging, and opens external links in the browser.

Biometric unlock is optional and requires Class 3 fingerprint or face authentication. After a successful password login, the user can opt in on the unlock screen. Android Keystore encrypts the wallet password with an AES-GCM key that requires fresh biometric authentication for every decryption. The encrypted credential stays in private app storage, is excluded from backups and can be disabled in Settings. Changing the enrolled biometrics invalidates the key; the original wallet password always remains available.

The current APK is a **test build signed with the local Android debug key**. It is suitable for installation and testing, not for Play Store publication. A production release requires a separately protected signing key and a release signing configuration.

## Build

Requirements: Node.js 20.20+, JDK 17, Android SDK 35 and Gradle 8.9. The repository-local setup used for the first build keeps these tools in `.android-tools/`, `.android-sdk/` and `.gradle-android/`; those directories are ignored by Git.

```sh
npm ci
NODE_ENV=production npm run build
cd android
JAVA_HOME=/path/to/jdk-17 ANDROID_HOME=/path/to/android-sdk \
  ./gradlew --no-daemon assembleDebug lint
```

The APK is generated as `android/app/build/outputs/apk/debug/app-debug.apk`. Install it with `adb install -r` or copy it to an Android device. Android 8.0 (API 26) or newer is required.

## Network and signing

The default build connects only to Testnet 2 at `wss://mf.life/ws` and its pinned genesis `0xfb9eb1e0…470382a`; the wallet shows the network as "Testnet 2" (a test build pinned to another genesis is shown as "Testnet 115" or just "Testnet"). The Main Net package must be built explicitly with the production endpoints and genesis:

```sh
MFCOIN_NETWORK=mainnet \
MFCOIN_RPC_URL=wss://mf.life/mainnet-ws \
MFCOIN_EXPLORER_URL=https://mf.life/api/mainnet-explorer \
MFCOIN_EXPLORER_WEB_URL=https://mf.life/mainnet-explorer/ \
MFCOIN_GENESIS_HASH=0x1a468127d7396489006914e0b82cbf7638f0447b044b41e0b64a456e1be2be7e \
NODE_ENV=production npm run build
```

Then run the Gradle build shown above. The legacy Main Net debug package was distributed as `mfcoin-wallet-android-mainnet-0.7.14-test.apk` with a separate SHA-256 file. It remains a debug-signed test build, not a Play Store release. Device-level biometric enrollment, unlock, fallback, invalidation, account, receive, transfer and persistence checks are still required before treating the Android package as a production release.

## Testnet 2 debug APK

For device tests with transactions, build a debug APK for Testnet 2. It is signed with the local Android debug key, is never published, and gets its own app ID `life.mf.wallet.mainnet.testnet2` and the name "MFCoin Wallet Testnet 2", so it installs next to the Main Net app:

```sh
JAVA_HOME=/path/to/jdk-17 ANDROID_HOME=/path/to/android-sdk npm run android:testnet2
```

This runs `npm run build:testnet2` (network `testnet`, RPC `wss://mf.life/ws`, genesis `0xfb9eb1e056d815df2090d33f049d1e823430eb7d700cc12eb6949acac470382a`, Explorer API `https://mf.life/api/explorer`, Explorer `https://mf.life/testnet-explorer/`) and then `./gradlew assembleDebug`. The APK is `android/app/build/outputs/apk/debug/app-debug.apk` (version name `<version>-testnet2`). Addresses start with `tmfcx1`; the Treasury account is not pinned in test builds. To exercise RPC failover, run the two steps by hand with a list such as `MFCOIN_RPC_URL='wss://mf.life/mainnet-ws,wss://mf.life/no-such-ws,wss://mf.life/ws'`: the Main Net endpoint reports another genesis and must be skipped.

## Signed release candidates

The `release` build type never falls back to the Android debug key. It requires all of these environment variables:

```sh
MFC_ANDROID_KEYSTORE=/protected/path/mfcoin-wallet-release.jks
MFC_ANDROID_STORE_PASSWORD=...
MFC_ANDROID_KEY_ALIAS=mfcoin-wallet
MFC_ANDROID_KEY_PASSWORD=...
```

PKCS12 uses one password for the store and private key, so `MFC_ANDROID_STORE_PASSWORD` and `MFC_ANDROID_KEY_PASSWORD` must match. `preReleaseBuild` fails when any signing input is absent. Keystores and passwords are excluded from Git and must be supplied through the protected production environment.

The manual GitHub workflow **Build signed Android release candidate** builds `life.mf.wallet.mainnet.candidate` with version suffix `-rc`, verifies APK Signature v2 and publishes the APK only as a private workflow artifact. The `.candidate` application ID can coexist with the debug wallet during device testing. Final production distribution uses the new permanent `life.mf.wallet.mainnet` application ID without that suffix and is not approved until device checks and a separate publication decision are complete.

The production package can be installed alongside the legacy debug-signed `life.mf.wallet` package. Users must restore their seed phrase in the new app, verify every address and make a small test transfer before deleting the old app. Do not move seed phrases through a website or shared storage. The isolated `https://appassets.androidplatform.net` origin replaces the legacy `file://` origin, so no automatic localStorage migration is assumed.
